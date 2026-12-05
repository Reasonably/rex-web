//! The data folder: layout, path guards, inbox scans, trash, and startup cleanup.

use std::{
    fs,
    io,
    os::unix::fs::MetadataExt,
    path::{Path, PathBuf},
    sync::atomic::{AtomicU64, Ordering},
    time::Duration,
};

use unicode_normalization::UnicodeNormalization;

use super::{
    http::{FileSource, HttpError, invalid},
    kinds::{is_html, mime_for},
    log,
    text::{js_cmp, now_ms},
};

#[derive(Clone, Debug)]
pub struct DataPaths {
    pub data_dir: PathBuf,
    pub db_file: PathBuf,
    pub artifacts_dir: PathBuf,
    pub inbox_dir: PathBuf,
    pub trash_dir: PathBuf,
}

impl DataPaths {
    pub fn new(data_dir: &Path) -> Self {
        DataPaths {
            data_dir: data_dir.to_path_buf(),
            db_file: data_dir.join("db.sqlite"),
            artifacts_dir: data_dir.join("artifacts"),
            inbox_dir: data_dir.join("inbox"),
            trash_dir: data_dir.join("trash"),
        }
    }

    pub fn artifact_dir(&self, project: &str, slug: &str) -> PathBuf {
        self.artifacts_dir.join(project).join(slug)
    }

    pub fn version_dir(&self, project: &str, slug: &str, version: i64) -> PathBuf {
        self.artifact_dir(project, slug).join(format!("v{version}"))
    }
}

const SKIPPED_NAMES: &[&str] = &[".DS_Store", ".git"];
const INBOX_MAX_AGE_MS: f64 = 24.0 * 60.0 * 60.0 * 1000.0;

fn is_directory(path: &Path) -> bool {
    fs::metadata(path).is_ok_and(|m| m.is_dir())
}

fn make_dir(path: &Path) -> io::Result<()> {
    if !is_directory(path) {
        fs::create_dir(path)?;
    }
    Ok(())
}

/// Creates the data folder and its subfolders. It never creates the parent of
/// the data folder: a missing parent means the volume is not mounted.
pub fn ensure_data_dirs(paths: &DataPaths) -> Result<(), String> {
    let parent = paths.data_dir.parent().unwrap_or(Path::new("/"));
    if !is_directory(parent) {
        return Err(format!("데이터 폴더의 상위 폴더가 없어요: {}", parent.display()));
    }
    for dir in [&paths.data_dir, &paths.artifacts_dir, &paths.inbox_dir, &paths.trash_dir] {
        make_dir(dir).map_err(|e| format!("{}: {e}", dir.display()))?;
    }
    let c_path = std::ffi::CString::new(paths.data_dir.as_os_str().as_encoded_bytes())
        .map_err(|_| format!("{}: bad path", paths.data_dir.display()))?;
    // SAFETY: access() only reads the NUL-terminated path.
    if unsafe { libc::access(c_path.as_ptr(), libc::R_OK | libc::W_OK) } != 0 {
        return Err(format!("{}: {}", paths.data_dir.display(), io::Error::last_os_error()));
    }
    Ok(())
}

/// Waits for the data folder volume. Fails after `wait_ms`.
pub async fn wait_for_data_dirs(data_dir: &Path, wait_ms: u64) -> Result<DataPaths, String> {
    let paths = DataPaths::new(data_dir);
    let deadline = now_ms() + wait_ms as i64;
    let mut announced = false;
    loop {
        match ensure_data_dirs(&paths) {
            Ok(()) => return Ok(paths),
            Err(message) => {
                let remaining = deadline - now_ms();
                if remaining <= 0 {
                    return Err(format!("데이터 폴더를 준비하지 못했어요. {message}"));
                }
                if !announced {
                    announced = true;
                    log(&format!("startup waiting for data folder {}: {message}", paths.data_dir.display()));
                }
                tokio::time::sleep(Duration::from_millis(remaining.min(1000) as u64)).await;
            }
        }
    }
}

/// True for a relative POSIX path without empty, "." or ".." segments.
pub fn is_safe_rel_path(path: &str) -> bool {
    if path.is_empty() || path.contains('\0') || path.starts_with('/') {
        return false;
    }
    path.split('/').all(|s| !s.is_empty() && s != "." && s != "..")
}

fn mtime_ms(meta: &fs::Metadata) -> f64 {
    meta.mtime() as f64 * 1000.0 + (meta.mtime_nsec() as f64 / 1_000_000.0)
}

/// Resolves a relative path to a regular file inside root. None for unsafe
/// paths, symbolic links, folders, and missing files.
pub fn resolve_file_inside(root: &Path, rel_path: &str) -> Option<FileSource> {
    if !is_safe_rel_path(rel_path) {
        return None;
    }
    let root_real = fs::canonicalize(root).ok()?;
    let mut current = root_real.clone();
    let segments: Vec<&str> = rel_path.split('/').collect();
    for (i, segment) in segments.iter().enumerate() {
        current.push(segment);
        let meta = fs::symlink_metadata(&current).ok()?;
        if meta.file_type().is_symlink() {
            return None;
        }
        let last = i == segments.len() - 1;
        if last {
            if !meta.is_file() {
                return None;
            }
            let real = fs::canonicalize(&current).ok()?;
            if !real.starts_with(&root_real) || real == root_real {
                return None;
            }
            return Some(FileSource { path: current, size: meta.len(), mtime_ms: mtime_ms(&meta) });
        } else if !meta.is_dir() {
            return None;
        }
    }
    None
}

#[derive(Clone, Debug, PartialEq)]
pub struct ScannedFile {
    pub path: String,
    pub size: u64,
    pub mime: String,
}

pub enum ScanError {
    Invalid(HttpError),
    Io(io::Error),
}

/// Lists the regular files of a folder that waits for registration. Symbolic
/// links and special files are an Invalid error.
pub fn scan_folder(root: &Path) -> Result<Vec<ScannedFile>, ScanError> {
    let mut files = Vec::new();
    let mut pending = vec![String::new()];
    while let Some(rel) = pending.pop() {
        let dir = if rel.is_empty() { root.to_path_buf() } else { root.join(&rel) };
        for entry in fs::read_dir(&dir).map_err(ScanError::Io)? {
            let entry = entry.map_err(ScanError::Io)?;
            let name = entry.file_name().to_string_lossy().into_owned();
            if SKIPPED_NAMES.contains(&name.as_str()) {
                continue;
            }
            let path = if rel.is_empty() { name.clone() } else { format!("{rel}/{name}") };
            let kind = entry.file_type().map_err(ScanError::Io)?;
            if kind.is_symlink() {
                return Err(ScanError::Invalid(invalid(format!("심볼릭 링크는 올릴 수 없어요: {path}"))));
            }
            if kind.is_dir() {
                pending.push(path);
            } else if kind.is_file() {
                if !is_safe_rel_path(&path) || entry.file_name().to_str().is_none() {
                    return Err(ScanError::Invalid(invalid(format!("쓸 수 없는 파일 경로예요: {path}"))));
                }
                let size = fs::symlink_metadata(root.join(&path)).map_err(ScanError::Io)?.len();
                let mime = mime_for(&path).to_string();
                files.push(ScannedFile { path, size, mime });
            } else {
                return Err(ScanError::Invalid(invalid(format!("일반 파일만 올릴 수 있어요: {path}"))));
            }
        }
    }
    files.sort_by(by_depth_then_name);
    Ok(files)
}

/// Name order: files near the top of the folder first, then by path.
fn by_depth_then_name(a: &ScannedFile, b: &ScannedFile) -> std::cmp::Ordering {
    let depth = a.path.split('/').count().cmp(&b.path.split('/').count());
    depth.then_with(|| js_cmp(&a.path, &b.path))
}

const FORM_SCAN_MAX_BYTES: u64 = 5 * 1024 * 1024;
const FORM_MARK: &[u8] = b"data-artifact-form";

/// True when an HTML file of the folder holds the attribute data-artifact-form.
pub fn has_form_markup(root: &Path, files: &[ScannedFile]) -> bool {
    files.iter().any(|file| {
        if !is_html(&file.path) || file.size > FORM_SCAN_MAX_BYTES {
            return false;
        }
        fs::read(root.join(&file.path)).is_ok_and(|bytes| bytes.windows(FORM_MARK.len()).any(|w| w == FORM_MARK))
    })
}

pub fn nfc(s: &str) -> String {
    s.nfc().collect()
}

/// Picks the entry file. See CONTRACT.md section 3. `files` must be in name order and not empty.
pub fn pick_entry(files: &[ScannedFile], requested: Option<&str>) -> Result<String, HttpError> {
    if let Some(requested) = requested {
        let mut wanted = requested;
        while let Some(rest) = wanted.strip_prefix("./") {
            wanted = rest;
        }
        if !is_safe_rel_path(wanted) {
            return Err(invalid(format!("entry 경로를 쓸 수 없어요: {requested}")));
        }
        let wanted_nfc = nfc(wanted);
        let found = files
            .iter()
            .find(|f| f.path == wanted)
            .or_else(|| files.iter().find(|f| nfc(&f.path) == wanted_nfc));
        return match found {
            Some(f) => Ok(f.path.clone()),
            None => Err(invalid(format!("entry 파일이 폴더에 없어요: {requested}"))),
        };
    }
    if files.len() == 1 {
        return Ok(files[0].path.clone());
    }
    let by_lower_name = |name: &str| files.iter().find(|f| f.path.to_lowercase() == name);
    if let Some(f) = by_lower_name("index.html").or_else(|| by_lower_name("readme.md")) {
        return Ok(f.path.clone());
    }
    let markdown = files.iter().find(|f| {
        let lower = f.path.to_lowercase();
        lower.ends_with(".md") || lower.ends_with(".markdown")
    });
    Ok(markdown.unwrap_or(&files[0]).path.clone())
}

static TRASH_COUNTER: AtomicU64 = AtomicU64::new(0);

/// Moves a folder into trash/ with one rename. Returns the new path, or None
/// when the folder does not exist.
pub fn move_to_trash(paths: &DataPaths, folder: &Path, label: &str) -> io::Result<Option<PathBuf>> {
    if !folder.exists() {
        return Ok(None);
    }
    let n = TRASH_COUNTER.fetch_add(1, Ordering::SeqCst) + 1;
    let target = paths.trash_dir.join(format!("{}-{}-{}-{}", now_ms(), std::process::id(), n, label));
    fs::rename(folder, &target)?;
    Ok(Some(target))
}

/// Removes a folder from trash/ in the background.
pub fn remove_later(folder: PathBuf) {
    tokio::spawn(async move {
        if let Err(e) = tokio::fs::remove_dir_all(&folder).await
            && e.kind() != io::ErrorKind::NotFound
        {
            log(&format!("error trash remove {}: {e}", folder.display()));
        }
    });
}

/// Removes a folder when it is empty. Ignores every error.
pub fn remove_if_empty(folder: &Path) {
    let _ = fs::remove_dir(folder);
}

fn remove_any(path: &Path) -> io::Result<()> {
    match fs::symlink_metadata(path) {
        Ok(m) if m.is_dir() => fs::remove_dir_all(path),
        Ok(_) => fs::remove_file(path),
        Err(e) if e.kind() == io::ErrorKind::NotFound => Ok(()),
        Err(e) => Err(e),
    }
}

/// Startup cleanup: old inbox folders and everything in trash/.
pub fn clean_at_startup(paths: &DataPaths) -> io::Result<()> {
    let now = now_ms() as f64;
    for entry in fs::read_dir(&paths.inbox_dir)? {
        let entry = entry?;
        let name = entry.file_name().to_string_lossy().into_owned();
        let path = entry.path();
        let result = fs::symlink_metadata(&path).and_then(|meta| {
            if now - mtime_ms(&meta) > INBOX_MAX_AGE_MS {
                remove_any(&path)?;
                log(&format!("inbox removed old folder {name}"));
            }
            Ok(())
        });
        if let Err(e) = result {
            log(&format!("error inbox cleanup {name}: {e}"));
        }
    }
    for entry in fs::read_dir(&paths.trash_dir)? {
        let entry = entry?;
        if let Err(e) = remove_any(&entry.path()) {
            log(&format!("error trash cleanup {}: {e}", entry.file_name().to_string_lossy()));
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp_dir(name: &str) -> PathBuf {
        let base = std::env::var("CARGO_TARGET_TMPDIR")
            .map(PathBuf::from)
            .unwrap_or_else(|_| PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("target/test-tmp"));
        let dir = base.join(format!("{name}-{}-{}", std::process::id(), now_ms()));
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn safe_rel_paths() {
        for ok in ["a", "a/b.txt", ".env", "a..b", "...", "a b/c"] {
            assert!(is_safe_rel_path(ok), "{ok}");
        }
        for bad in ["", "/a", "a/", "a//b", "..", "../a", "a/../b", "./a", "a/.", "a\0b"] {
            assert!(!is_safe_rel_path(bad), "{bad:?}");
        }
    }

    #[test]
    fn resolves_only_files_inside() {
        let root = temp_dir("resolve");
        fs::create_dir_all(root.join("in/sub")).unwrap();
        fs::write(root.join("in/sub/a.txt"), "abc").unwrap();
        fs::write(root.join("out.txt"), "out").unwrap();
        std::os::unix::fs::symlink(root.join("out.txt"), root.join("in/link.txt")).unwrap();
        std::os::unix::fs::symlink(&root, root.join("in/dirlink")).unwrap();
        assert_eq!(resolve_file_inside(&root.join("in"), "sub/a.txt").map(|f| f.size), Some(3));
        for bad in [
            "../out.txt",
            "sub",
            "sub/",
            "sub/missing.txt",
            "/etc/passwd",
            "sub/../../out.txt",
            "link.txt",
            "dirlink/out.txt",
        ] {
            assert!(resolve_file_inside(&root.join("in"), bad).is_none(), "{bad}");
        }
        assert!(resolve_file_inside(&root.join("missing"), "a.txt").is_none());
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn picks_entries() {
        let files = |paths: &[&str]| -> Vec<ScannedFile> {
            paths.iter().map(|p| ScannedFile { path: p.to_string(), size: 1, mime: "x".into() }).collect()
        };
        assert_eq!(pick_entry(&files(&["z.bin"]), None).unwrap(), "z.bin");
        assert_eq!(pick_entry(&files(&["a.txt", "index.html", "README.md"]), None).unwrap(), "index.html");
        assert_eq!(pick_entry(&files(&["a.txt", "README.md", "a.md"]), None).unwrap(), "README.md");
        assert_eq!(pick_entry(&files(&["a.txt", "b.markdown", "docs/a.md"]), None).unwrap(), "b.markdown");
        assert_eq!(pick_entry(&files(&["a.txt", "b.txt", "sub/index.html"]), None).unwrap(), "a.txt");
        assert_eq!(pick_entry(&files(&["a.txt", "b.txt"]), Some("./b.txt")).unwrap(), "b.txt");
        assert!(pick_entry(&files(&["a.txt", "b.txt"]), Some("c.txt")).is_err());
        assert!(pick_entry(&files(&["a.txt", "b.txt"]), Some("../a.txt")).is_err());
        let nfd: String = "사진.png".nfd().collect();
        assert_eq!(pick_entry(&files(&["a.txt", "사진.png"]), Some(&nfd)).unwrap(), "사진.png");
    }

    #[test]
    fn scans_folders() {
        let root = temp_dir("scan");
        fs::create_dir_all(root.join("img")).unwrap();
        fs::create_dir_all(root.join(".git")).unwrap();
        fs::write(root.join("b.md"), "b").unwrap();
        fs::write(root.join("a.md"), "aa").unwrap();
        fs::write(root.join("img/x.png"), "x").unwrap();
        fs::write(root.join(".DS_Store"), "x").unwrap();
        fs::write(root.join(".git/HEAD"), "x").unwrap();
        let files = scan_folder(&root).ok().unwrap();
        let paths: Vec<&str> = files.iter().map(|f| f.path.as_str()).collect();
        assert_eq!(paths, ["a.md", "b.md", "img/x.png"]);
        assert_eq!(files[0].size, 2);
        std::os::unix::fs::symlink(root.join("a.md"), root.join("img/link.md")).unwrap();
        match scan_folder(&root) {
            Err(ScanError::Invalid(e)) => assert!(e.message.contains("img/link.md")),
            _ => panic!("a link must be refused"),
        }
        fs::remove_dir_all(root).unwrap();
    }
}
