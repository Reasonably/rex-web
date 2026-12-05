//! Reads package facts from an APK with `aapt2 dump badging`. Best effort.

use std::{path::{Path, PathBuf}, process::Stdio, sync::OnceLock, time::Duration};

use regex::Regex;
use serde_json::{Map, Value};

const TIMEOUT: Duration = Duration::from_secs(10);

/// parseInt(n, 10) || 0 for each part of a version name.
fn version_parts(v: &str) -> Vec<i64> {
    v.split(['.', '-'])
        .map(|part| {
            let digits: String = part.trim_start().chars().take_while(|c| c.is_ascii_digit()).collect();
            digits.parse().unwrap_or(0)
        })
        .collect()
}

fn compare_versions(a: &str, b: &str) -> std::cmp::Ordering {
    let (pa, pb) = (version_parts(a), version_parts(b));
    for i in 0..pa.len().max(pb.len()) {
        let diff = pa.get(i).unwrap_or(&0).cmp(pb.get(i).unwrap_or(&0));
        if diff.is_ne() {
            return diff;
        }
    }
    std::cmp::Ordering::Equal
}

/// Newest aapt2 in the Android SDK build-tools folders.
pub fn find_aapt2() -> Option<PathBuf> {
    let mut roots: Vec<PathBuf> = Vec::new();
    if let Ok(home) = std::env::var("ANDROID_HOME")
        && !home.is_empty()
    {
        roots.push(home.into());
    }
    if let Ok(home) = std::env::var("HOME") {
        roots.push(Path::new(&home).join("Library/Android/sdk"));
    }
    for root in roots {
        let build_tools = root.join("build-tools");
        let Ok(entries) = std::fs::read_dir(&build_tools) else { continue };
        let mut versions: Vec<String> = entries.filter_map(|e| e.ok()).map(|e| e.file_name().to_string_lossy().into_owned()).collect();
        versions.sort_by(|a, b| compare_versions(a, b));
        versions.reverse();
        for version in versions {
            let candidate = build_tools.join(version).join("aapt2");
            if candidate.exists() {
                return Some(candidate);
            }
        }
    }
    None
}

fn re(cell: &'static OnceLock<Regex>, pattern: &str) -> &'static Regex {
    cell.get_or_init(|| Regex::new(pattern).unwrap())
}

/// Parses the output of `aapt2 dump badging`. None when it holds no known field.
pub fn parse_badging(output: &str) -> Option<Value> {
    static PACKAGE: OnceLock<Regex> = OnceLock::new();
    static NAME: OnceLock<Regex> = OnceLock::new();
    static VERSION_NAME: OnceLock<Regex> = OnceLock::new();
    static VERSION_CODE: OnceLock<Regex> = OnceLock::new();
    static MIN_SDK: OnceLock<Regex> = OnceLock::new();
    static TARGET_SDK: OnceLock<Regex> = OnceLock::new();
    static LABEL: OnceLock<Regex> = OnceLock::new();
    static APP_LABEL: OnceLock<Regex> = OnceLock::new();

    let mut info = Map::new();
    let capture = |cell: &'static OnceLock<Regex>, pattern: &str, text: &str| -> Option<String> {
        re(cell, pattern).captures(text).and_then(|c| c.get(1)).map(|m| m.as_str().to_string()).filter(|s| !s.is_empty())
    };
    if let Some(pkg) = re(&PACKAGE, r"(?m)^package:(.*)$").captures(output).and_then(|c| c.get(1)).map(|m| m.as_str())
        && !pkg.is_empty()
    {
        for (key, cell, pattern) in [
            ("packageName", &NAME, r"(?-u:\b)name='([^']*)'"),
            ("versionName", &VERSION_NAME, r"(?-u:\b)versionName='([^']*)'"),
            ("versionCode", &VERSION_CODE, r"(?-u:\b)versionCode='([^']*)'"),
        ] {
            if let Some(v) = capture(cell, pattern, pkg) {
                info.insert(key.into(), Value::String(v));
            }
        }
    }
    let min_sdk = capture(&MIN_SDK, r"(?m)^(?:sdkVersion|minSdkVersion):'([^']*)'", output);
    let target_sdk = capture(&TARGET_SDK, r"(?m)^targetSdkVersion:'([^']*)'", output);
    // The JavaScript version falls back to the second pattern only when the first one does not match.
    let label = match re(&LABEL, r"(?m)^application-label:'(.*)'\s*$").captures(output) {
        Some(c) => c.get(1).map(|m| m.as_str().to_string()).filter(|s| !s.is_empty()),
        None => capture(&APP_LABEL, r"(?m)^application: label='([^']*)'", output),
    };
    for (key, value) in [("minSdk", min_sdk), ("targetSdk", target_sdk), ("label", label)] {
        if let Some(v) = value {
            info.insert(key.into(), Value::String(v));
        }
    }
    (!info.is_empty()).then_some(Value::Object(info))
}

/// Never fails. None when aapt2 is missing, fails, or takes too long.
pub async fn read_apk_info(file: &Path, aapt2: Option<PathBuf>) -> Option<Value> {
    let aapt2 = aapt2?;
    let mut child = tokio::process::Command::new(aapt2)
        .arg("dump")
        .arg("badging")
        .arg(file)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .kill_on_drop(true)
        .spawn()
        .ok()?;
    let mut stdout = child.stdout.take()?;
    let run = async {
        use tokio::io::AsyncReadExt;
        let mut out = Vec::new();
        stdout.read_to_end(&mut out).await.ok()?;
        let status = child.wait().await.ok()?;
        status.success().then(|| String::from_utf8_lossy(&out).into_owned())
    };
    let output = tokio::time::timeout(TIMEOUT, run).await.ok()??;
    parse_badging(&output)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_badging() {
        let output = [
            "package: name='com.morirang.hwpviewer' versionCode='31' versionName='0.3.1' platformBuildVersionName='15' compileSdkVersion='35'",
            "sdkVersion:'26'",
            "targetSdkVersion:'35'",
            "uses-permission: name='android.permission.INTERNET'",
            "application-label:'HWP 뷰어'",
            "application-label-ko:'한글 뷰어'",
            "application: label='HWP 뷰어' icon='res/mipmap/ic.png'",
        ]
        .join("\n");
        assert_eq!(
            parse_badging(&output).unwrap().to_string(),
            r#"{"packageName":"com.morirang.hwpviewer","versionName":"0.3.1","versionCode":"31","minSdk":"26","targetSdk":"35","label":"HWP 뷰어"}"#
        );
        assert!(parse_badging("").is_none());
        assert!(parse_badging("ERROR: something").is_none());
    }

    #[test]
    fn versions_sort_by_number() {
        let mut v = vec!["9.0.0".to_string(), "35.0.0".into(), "34.0.0-rc1".into(), "35.0.1".into()];
        v.sort_by(|a, b| compare_versions(a, b));
        assert_eq!(v, ["9.0.0", "34.0.0-rc1", "35.0.0", "35.0.1"]);
    }

    #[tokio::test]
    async fn read_apk_info_never_fails() {
        let dir = std::path::PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("target/test-tmp");
        std::fs::create_dir_all(&dir).unwrap();
        let fake = dir.join(format!("fake-{}.apk", std::process::id()));
        std::fs::write(&fake, "not an apk").unwrap();
        assert!(read_apk_info(&fake, find_aapt2()).await.is_none());
        assert!(read_apk_info(&fake, None).await.is_none());
        assert!(read_apk_info(&fake, Some("/no/such/aapt2".into())).await.is_none());
        assert!(read_apk_info(&dir.join("missing.apk"), find_aapt2()).await.is_none());
        let _ = std::fs::remove_file(fake);
    }
}
