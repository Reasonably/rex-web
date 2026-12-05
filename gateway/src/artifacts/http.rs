//! Request rules and response helpers shared by both artifact origins.

use std::{io::SeekFrom, path::PathBuf, sync::OnceLock};

use axum::{
    body::Body,
    http::{HeaderMap, HeaderName, HeaderValue, Method, StatusCode, header},
    response::Response,
};
use tokio::io::{AsyncReadExt, AsyncSeekExt};

use super::config::{Config, Origins};

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum Listener {
    App,
    Content,
}

#[derive(Clone, Debug)]
pub struct RequestInfo {
    /// False when the Host header is not on the allowlist.
    pub allowed: bool,
    /// True when the request came directly from this Mac.
    pub local: bool,
    /// Origins to use in URLs for this request.
    pub origins: Origins,
}

/// True when Tailscale Serve (or another proxy) forwarded the request.
pub fn is_forwarded(headers: &HeaderMap) -> bool {
    headers.contains_key("x-forwarded-for") || headers.contains_key("tailscale-user-login")
}

/// Applies the Host rules of CONTRACT.md section 2 to one request.
pub fn inspect_request(headers: &HeaderMap, config: &Config, listener: Listener) -> RequestInfo {
    let host = headers
        .get(header::HOST)
        .map(|v| String::from_utf8_lossy(v.as_bytes()).trim().to_lowercase())
        .unwrap_or_default();
    let (local_port, public_port) = match listener {
        Listener::App => (config.app_port, config.public_app_port),
        Listener::Content => (config.content_port, config.public_content_port),
    };
    let public_host = config.public_host.to_lowercase();

    let local_name = if host == format!("127.0.0.1:{local_port}") {
        Some("127.0.0.1")
    } else if host == format!("localhost:{local_port}") {
        Some("localhost")
    } else {
        None
    };
    // A browser leaves the port out of Host when it is the default HTTPS port.
    let is_public_host = host == format!("{public_host}:{public_port}") || (public_port == 443 && host == public_host);
    let local = local_name.is_some() && !is_forwarded(headers);
    RequestInfo {
        allowed: local_name.is_some() || is_public_host,
        local,
        origins: if local { config.local_origins(local_name.unwrap_or("127.0.0.1")) } else { config.public_origins() },
    }
}

/// The access rule the Bun server did not have: a request that came through
/// Tailscale Serve must carry a login from REXWEB_ALLOW_LOGINS. Plain local
/// requests (the `artifact` CLI) stay allowed.
pub fn login_allowed(headers: &HeaderMap, allow_logins: &[String]) -> bool {
    if !is_forwarded(headers) {
        return true;
    }
    headers
        .get("tailscale-user-login")
        .and_then(|v| v.to_str().ok())
        .is_some_and(|login| allow_logins.iter().any(|a| a == login))
}

// ---------- Errors ----------

/// Error that becomes an ApiError response.
#[derive(Debug)]
pub struct HttpError {
    pub status: u16,
    pub code: String,
    pub message: String,
    /// Set for unexpected faults: the log gets this text, the client a fixed message.
    pub fault: Option<String>,
}

impl HttpError {
    pub fn new(status: u16, code: &str, message: impl Into<String>) -> Self {
        HttpError { status, code: code.into(), message: message.into(), fault: None }
    }

    /// A fault the code did not expect, such as a database error.
    pub fn fault(detail: impl std::fmt::Display) -> Self {
        HttpError {
            status: 500,
            code: "internal".into(),
            message: "서버에서 오류가 났어요.".into(),
            fault: Some(detail.to_string()),
        }
    }
}

pub fn invalid(message: impl Into<String>) -> HttpError {
    HttpError::new(400, "invalid_request", message)
}

pub fn not_found(message: impl Into<String>) -> HttpError {
    HttpError::new(404, "not_found", message)
}

impl From<rusqlite::Error> for HttpError {
    fn from(e: rusqlite::Error) -> Self {
        HttpError::fault(e)
    }
}

impl From<std::io::Error> for HttpError {
    fn from(e: std::io::Error) -> Self {
        HttpError::fault(e)
    }
}

pub type HttpResult = Result<Response, HttpError>;

/// Writes the log line for a failed request and builds its response.
pub fn fail(method: &Method, path: &str, err: HttpError) -> Response {
    let read = method == Method::GET || method == Method::HEAD;
    if let Some(detail) = &err.fault {
        super::log(&format!("error {method} {path}: {detail}"));
    } else if err.status >= 500 {
        super::log(&format!("error {method} {path}: {}", err.message));
    } else if err.code.starts_with("forbidden_") || !read {
        // Failed reads are routine. Refused hosts, logins, and changes get a line.
        super::log(&format!("reject {method} {path} {} {}: {}", err.status, err.code, err.message));
    }
    error_response(err.status, &err.code, &err.message)
}

pub fn error_response(status: u16, code: &str, message: &str) -> Response {
    let body = serde_json::json!({ "error": { "code": code, "message": message } }).to_string();
    let mut resp = response(status, Body::from(body));
    let h = resp.headers_mut();
    h.insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
    h.insert(header::X_CONTENT_TYPE_OPTIONS, HeaderValue::from_static("nosniff"));
    h.insert(header::CONTENT_TYPE, HeaderValue::from_static("application/json;charset=utf-8"));
    resp
}

/// Hono's `c.json()`.
pub fn json_response(value: &impl serde::Serialize) -> Response {
    let body = serde_json::to_string(value).unwrap_or_else(|_| "null".into());
    let mut resp = response(200, Body::from(body));
    resp.headers_mut().insert(header::CONTENT_TYPE, HeaderValue::from_static("application/json"));
    resp
}

pub fn response(status: u16, body: Body) -> Response {
    let mut resp = Response::new(body);
    *resp.status_mut() = StatusCode::from_u16(status).unwrap_or(StatusCode::INTERNAL_SERVER_ERROR);
    resp
}

pub type Headers = Vec<(&'static str, String)>;

pub fn set_headers(resp: &mut Response, headers: &[(&'static str, String)]) {
    for (name, value) in headers {
        set_header(resp.headers_mut(), name, value);
    }
}

pub fn set_header(map: &mut HeaderMap, name: &str, value: &str) {
    if let (Ok(n), Ok(v)) = (HeaderName::from_bytes(name.as_bytes()), HeaderValue::from_str(value)) {
        map.insert(n, v);
    }
}

pub fn text_response(status: u16, message: &str, headers: &[(&'static str, String)]) -> Response {
    let mut resp = response(status, Body::from(format!("{message}\n")));
    set_headers(&mut resp, headers);
    let h = resp.headers_mut();
    h.insert(header::CONTENT_TYPE, HeaderValue::from_static("text/plain; charset=utf-8"));
    h.insert(header::X_CONTENT_TYPE_OPTIONS, HeaderValue::from_static("nosniff"));
    resp
}

// ---------- File responses ----------

#[derive(Clone, Debug)]
pub struct FileSource {
    pub path: PathBuf,
    pub size: u64,
    pub mtime_ms: f64,
}

pub fn file_etag(file: &FileSource, prefix: &str) -> String {
    format!("\"{prefix}{:x}-{:x}\"", file.size, file.mtime_ms.floor() as i64)
}

pub fn bytes_etag(bytes: &[u8]) -> String {
    // FNV-1a. Any stable hash works: only this server compares the value.
    let mut hash: u64 = 0xcbf2_9ce4_8422_2325;
    for &b in bytes {
        hash ^= b as u64;
        hash = hash.wrapping_mul(0x100_0000_01b3);
    }
    format!("\"h{hash:x}\"")
}

fn etag_matches(header: Option<&HeaderValue>, etag: &str) -> bool {
    let Some(text) = header.and_then(|v| v.to_str().ok()) else {
        return false;
    };
    if text.trim() == "*" {
        return true;
    }
    text.split(',').any(|tag| {
        let tag = tag.trim();
        tag.strip_prefix("W/").unwrap_or(tag) == etag
    })
}

#[derive(Debug, PartialEq)]
pub enum RangeResult {
    /// Ignore the header and send the whole file.
    Whole,
    /// Answer 416.
    Unsatisfiable,
    Part { start: u64, end: u64 },
}

fn digits(text: &str) -> u64 {
    text.parse::<u64>().unwrap_or(u64::MAX)
}

/// Parses a single byte range.
pub fn parse_range(header: Option<&str>, size: u64) -> RangeResult {
    let Some(header) = header else { return RangeResult::Whole };
    let Some(spec) = header.trim().strip_prefix("bytes=") else { return RangeResult::Whole };
    let Some((first, last)) = spec.split_once('-') else { return RangeResult::Whole };
    let all_digits = |s: &str| s.bytes().all(|b| b.is_ascii_digit());
    if !all_digits(first) || !all_digits(last) || (first.is_empty() && last.is_empty()) {
        return RangeResult::Whole;
    }
    if first.is_empty() {
        let suffix = digits(last);
        if suffix == 0 || size == 0 {
            return RangeResult::Unsatisfiable;
        }
        return RangeResult::Part { start: size.saturating_sub(suffix), end: size - 1 };
    }
    let start = digits(first);
    if start >= size {
        return RangeResult::Unsatisfiable;
    }
    let end = if last.is_empty() { size - 1 } else { digits(last).min(size - 1) };
    if end < start {
        return RangeResult::Whole;
    }
    RangeResult::Part { start, end }
}

fn not_modified(etag: &str, headers: &[(&'static str, String)]) -> Response {
    let mut resp = response(304, Body::empty());
    set_header(resp.headers_mut(), "ETag", etag);
    for (name, value) in headers {
        let lower = name.to_ascii_lowercase();
        if lower.starts_with("cache-control") || lower.starts_with("access-control-") || lower.starts_with("vary") {
            set_header(resp.headers_mut(), name, value);
        }
    }
    resp
}

/// The headers of a file response in the order the Bun server set them.
fn base_headers(content_type: &str, etag: &str, extra: &[(&'static str, String)], ranges: bool) -> Headers {
    let mut base: Headers = Vec::new();
    if ranges {
        base.push(("Content-Disposition", "inline".into()));
    }
    for (name, value) in extra {
        base.retain(|(n, _)| !n.eq_ignore_ascii_case(name));
        base.push((name, value.clone()));
    }
    for (name, value) in [("Content-Type", content_type.to_string()), ("ETag", etag.to_string())] {
        base.retain(|(n, _)| !n.eq_ignore_ascii_case(name));
        base.push((name, value));
    }
    if ranges {
        base.push(("Accept-Ranges", "bytes".into()));
    }
    base
}

/// Serves a file from disk with ETag, If-None-Match, HEAD, and a single Range.
pub async fn file_response(
    method: &Method,
    req: &HeaderMap,
    file: &FileSource,
    content_type: &str,
    etag: &str,
    extra: &[(&'static str, String)],
) -> Response {
    let base = base_headers(content_type, etag, extra, true);
    if etag_matches(req.get(header::IF_NONE_MATCH), etag) {
        return not_modified(etag, &base);
    }
    let head = method == Method::HEAD;
    let if_range = req.get(header::IF_RANGE).map(|v| String::from_utf8_lossy(v.as_bytes()).trim().to_string());
    let range_header = match if_range {
        Some(v) if v != etag => None,
        _ => req.get(header::RANGE).map(|v| String::from_utf8_lossy(v.as_bytes()).into_owned()),
    };
    let size = file.size;
    let (status, start, length, mut headers) = match parse_range(range_header.as_deref(), size) {
        RangeResult::Unsatisfiable => {
            let mut resp = response(416, Body::empty());
            set_headers(&mut resp, &base);
            set_header(resp.headers_mut(), "Content-Range", &format!("bytes */{size}"));
            return resp;
        }
        RangeResult::Part { start, end } => {
            let length = end - start + 1;
            let mut headers = base.clone();
            headers.push(("Content-Range", format!("bytes {start}-{end}/{size}")));
            (206, start, length, headers)
        }
        RangeResult::Whole => (200, 0, size, base.clone()),
    };
    headers.push(("Content-Length", length.to_string()));
    let body = if head { Body::empty() } else { file_body(&file.path, start, length).await };
    let mut resp = response(status, body);
    set_headers(&mut resp, &headers);
    resp
}

async fn file_body(path: &std::path::Path, start: u64, length: u64) -> Body {
    match tokio::fs::File::open(path).await {
        Ok(mut f) => {
            if start > 0 && f.seek(SeekFrom::Start(start)).await.is_err() {
                return Body::empty();
            }
            Body::from_stream(tokio_util::io::ReaderStream::with_capacity(f.take(length), 64 * 1024))
        }
        Err(_) => Body::empty(),
    }
}

/// Serves bytes held in memory. Always the whole body, status 200.
pub fn bytes_response(
    method: &Method,
    req: &HeaderMap,
    bytes: Vec<u8>,
    content_type: &str,
    etag: &str,
    extra: &[(&'static str, String)],
) -> Response {
    let base = base_headers(content_type, etag, extra, false);
    if etag_matches(req.get(header::IF_NONE_MATCH), etag) {
        return not_modified(etag, &base);
    }
    let length = bytes.len();
    let body = if method == Method::HEAD { Body::empty() } else { Body::from(bytes) };
    let mut resp = response(200, body);
    set_headers(&mut resp, &base);
    set_header(resp.headers_mut(), "Content-Length", &length.to_string());
    resp
}

/// The pattern of a loopback dev server origin.
pub fn is_loopback_origin(origin: &str) -> bool {
    static RE: OnceLock<regex::Regex> = OnceLock::new();
    RE.get_or_init(|| regex::Regex::new(r"^http://(127\.0\.0\.1|localhost):\d+$").unwrap()).is_match(origin)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn config() -> Config {
        Config {
            data_dir: "/tmp/x".into(),
            app_port: 18800,
            content_port: 18801,
            public_host: "MacMini.example.ts.net".into(),
            public_app_port: 8443,
            public_content_port: 8444,
            web_dist: "/tmp/w".into(),
            toolbar_file: "/tmp/t.js".into(),
            data_wait_ms: 0,
            allow_logins: vec!["me@example.com".into()],
        }
    }

    fn headers(pairs: &[(&'static str, &str)]) -> HeaderMap {
        let mut map = HeaderMap::new();
        for (k, v) in pairs {
            map.insert(*k, HeaderValue::from_str(v).unwrap());
        }
        map
    }

    #[test]
    fn host_rules() {
        let c = config();
        let local = inspect_request(&headers(&[("host", "127.0.0.1:18800")]), &c, Listener::App);
        assert!(local.allowed && local.local);
        assert_eq!(local.origins.app_origin, "http://127.0.0.1:18800");
        let named = inspect_request(&headers(&[("host", "LOCALHOST:18801")]), &c, Listener::Content);
        assert!(named.allowed && named.local);
        assert_eq!(named.origins.content_origin, "http://localhost:18801");
        let public = inspect_request(&headers(&[("host", "macmini.example.ts.net:8443")]), &c, Listener::App);
        assert!(public.allowed && !public.local);
        assert_eq!(public.origins.app_origin, "https://MacMini.example.ts.net:8443");
        let forwarded =
            inspect_request(&headers(&[("host", "127.0.0.1:18800"), ("x-forwarded-for", "1.2.3.4")]), &c, Listener::App);
        assert!(forwarded.allowed && !forwarded.local);
        for bad in ["evil.example", "127.0.0.1:18801", "macmini.example.ts.net", "macmini.example.ts.net:8444", "[::1]:18800", ""] {
            assert!(!inspect_request(&headers(&[("host", bad)]), &c, Listener::App).allowed, "{bad}");
        }
    }

    #[test]
    fn login_rule() {
        let allow = vec!["me@example.com".to_string()];
        assert!(login_allowed(&headers(&[("host", "127.0.0.1:1")]), &allow));
        assert!(login_allowed(&headers(&[("tailscale-user-login", "me@example.com")]), &allow));
        assert!(login_allowed(
            &headers(&[("x-forwarded-for", "100.64.0.1"), ("tailscale-user-login", "me@example.com")]),
            &allow
        ));
        assert!(!login_allowed(&headers(&[("tailscale-user-login", "other@example.com")]), &allow));
        assert!(!login_allowed(&headers(&[("x-forwarded-for", "100.64.0.1")]), &allow));
        assert!(!login_allowed(&headers(&[("tailscale-user-login", "me@example.com")]), &[]));
    }

    #[test]
    fn ranges() {
        use RangeResult::*;
        assert_eq!(parse_range(Some("bytes=0-0"), 10), Part { start: 0, end: 0 });
        assert_eq!(parse_range(Some("bytes=2-"), 10), Part { start: 2, end: 9 });
        assert_eq!(parse_range(Some("bytes=-3"), 10), Part { start: 7, end: 9 });
        assert_eq!(parse_range(Some("bytes=-30"), 10), Part { start: 0, end: 9 });
        assert_eq!(parse_range(Some("bytes=10-"), 10), Unsatisfiable);
        assert_eq!(parse_range(Some("bytes=-0"), 10), Unsatisfiable);
        assert_eq!(parse_range(Some("bytes=0-"), 0), Unsatisfiable);
        assert_eq!(parse_range(Some("bytes=-"), 10), Whole);
        assert_eq!(parse_range(Some("bytes=a-b"), 10), Whole);
        assert_eq!(parse_range(Some("bytes=0-1,5-6"), 10), Whole);
        assert_eq!(parse_range(Some("bytes=5-2"), 10), Whole);
        assert_eq!(parse_range(Some("items=0-1"), 10), Whole);
        assert_eq!(parse_range(None, 10), Whole);
    }

    #[test]
    fn etags() {
        let etag = "\"abc\"";
        let v = |s: &str| HeaderValue::from_str(s).unwrap();
        assert!(etag_matches(Some(&v("\"abc\"")), etag));
        assert!(etag_matches(Some(&v("W/\"abc\"")), etag));
        assert!(etag_matches(Some(&v("\"x\", \"abc\"")), etag));
        assert!(etag_matches(Some(&v("*")), etag));
        assert!(!etag_matches(Some(&v("\"nope\"")), etag));
        assert!(!etag_matches(None, etag));
    }
}
