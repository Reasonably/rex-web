//! File extensions to MIME types and artifact kinds.

pub const KINDS: &[&str] = &["markdown", "html", "image", "pdf", "apk", "other"];

fn mime_of(ext: &str) -> Option<&'static str> {
    Some(match ext {
        "html" | "htm" => "text/html",
        "md" | "markdown" => "text/markdown",
        "txt" | "log" => "text/plain",
        "css" => "text/css",
        "js" | "mjs" => "text/javascript",
        "json" | "map" => "application/json",
        "webmanifest" => "application/manifest+json",
        "xml" => "application/xml",
        "csv" => "text/csv",
        "yaml" | "yml" => "text/yaml",
        "svg" => "image/svg+xml",
        "png" => "image/png",
        "jpg" | "jpeg" => "image/jpeg",
        "gif" => "image/gif",
        "webp" => "image/webp",
        "avif" => "image/avif",
        "ico" => "image/x-icon",
        "bmp" => "image/bmp",
        "pdf" => "application/pdf",
        "apk" => "application/vnd.android.package-archive",
        "mp4" | "m4v" => "video/mp4",
        "webm" => "video/webm",
        "mov" => "video/quicktime",
        "mp3" => "audio/mpeg",
        "m4a" => "audio/mp4",
        "wav" => "audio/wav",
        "ogg" => "audio/ogg",
        "wasm" => "application/wasm",
        "woff" => "font/woff",
        "woff2" => "font/woff2",
        "ttf" => "font/ttf",
        "otf" => "font/otf",
        "eot" => "application/vnd.ms-fontobject",
        "zip" => "application/zip",
        "gz" => "application/gzip",
        // Source files open as plain text in the browser.
        "ts" | "tsx" | "jsx" | "py" | "kt" | "java" | "swift" | "sh" | "toml" | "ini" | "sql" | "diff" | "patch" => {
            "text/plain"
        }
        _ => return None,
    })
}

fn kind_of(ext: &str) -> Option<&'static str> {
    Some(match ext {
        "md" | "markdown" => "markdown",
        "html" | "htm" => "html",
        "png" | "jpg" | "jpeg" | "gif" | "webp" | "svg" | "avif" => "image",
        "pdf" => "pdf",
        "apk" => "apk",
        _ => return None,
    })
}

/// Lowercase extension without the dot. Empty when the file name has none.
pub fn extension_of(path: &str) -> String {
    let name = &path[path.rfind('/').map_or(0, |i| i + 1)..];
    match name.rfind('.') {
        Some(dot) if dot > 0 => name[dot + 1..].to_lowercase(),
        _ => String::new(),
    }
}

pub fn mime_for(path: &str) -> &'static str {
    mime_of(&extension_of(path)).unwrap_or("application/octet-stream")
}

pub fn kind_for(path: &str) -> &'static str {
    kind_of(&extension_of(path)).unwrap_or("other")
}

pub fn is_html(path: &str) -> bool {
    matches!(extension_of(path).as_str(), "html" | "htm")
}

/// Content-Type header value. Text types get charset=utf-8.
pub fn content_type_for(mime: &str) -> String {
    let text = mime.starts_with("text/")
        || matches!(mime, "application/json" | "application/manifest+json" | "application/xml" | "image/svg+xml");
    if text { format!("{mime}; charset=utf-8") } else { mime.to_string() }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn kinds_and_mime_types() {
        let kinds = [
            ("a.md", "markdown"),
            ("a.MARKDOWN", "markdown"),
            ("a.html", "html"),
            ("a.HTM", "html"),
            ("a.png", "image"),
            ("a.jpg", "image"),
            ("a.jpeg", "image"),
            ("a.gif", "image"),
            ("a.webp", "image"),
            ("a.svg", "image"),
            ("a.avif", "image"),
            ("a.pdf", "pdf"),
            ("a.apk", "apk"),
            ("a.zip", "other"),
            ("dir.md/noext", "other"),
            (".md", "other"),
        ];
        for (path, kind) in kinds {
            assert_eq!(kind_for(path), kind, "{path}");
        }
        assert_eq!(mime_for("x/A.PNG"), "image/png");
        assert_eq!(mime_for("a.unknown"), "application/octet-stream");
        assert_eq!(content_type_for("text/css"), "text/css; charset=utf-8");
        assert_eq!(content_type_for("image/png"), "image/png");
    }
}
