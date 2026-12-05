//! Small helpers that copy JavaScript behavior, so that the gateway gives the
//! same answers as the Bun server it replaces: string length in UTF-16 units,
//! `String.prototype.trim`, key order of `JSON.stringify`, ISO dates,
//! `encodeURIComponent`, and `decodeURIComponent`.

use std::cmp::Ordering;

use serde_json::{Map, Value};

/// `string.length` in JavaScript: the number of UTF-16 code units.
pub fn js_len(s: &str) -> usize {
    s.encode_utf16().count()
}

fn is_js_space(c: char) -> bool {
    // JavaScript counts U+FEFF as white space and U+0085 not.
    (c.is_whitespace() && c != '\u{85}') || c == '\u{feff}'
}

/// `string.trim()` in JavaScript.
pub fn js_trim(s: &str) -> &str {
    s.trim_matches(is_js_space)
}

/// String comparison of JavaScript (`a < b`): by UTF-16 code units.
pub fn js_cmp(a: &str, b: &str) -> Ordering {
    a.encode_utf16().cmp(b.encode_utf16())
}

/// True when JavaScript treats the key as an array index. Objects list such
/// keys first, in number order.
fn array_index(key: &str) -> Option<u32> {
    if key == "0" {
        return Some(0);
    }
    if key.is_empty() || key.len() > 10 || key.starts_with('0') || !key.bytes().all(|b| b.is_ascii_digit()) {
        return None;
    }
    let n: u64 = key.parse().ok()?;
    (n < u32::MAX as u64).then_some(n as u32)
}

/// A number as `JSON.stringify` writes it: whole numbers without ".0".
pub fn js_number(f: f64) -> Value {
    if f.fract() == 0.0 && f.abs() < 9_007_199_254_740_992.0 {
        Value::from(f as i64)
    } else {
        serde_json::Number::from_f64(f).map(Value::Number).unwrap_or(Value::Null)
    }
}

/// Gives a parsed JSON value the shape that `JSON.parse` and then
/// `JSON.stringify` would give it: array-index keys first, whole numbers
/// without a fraction.
pub fn js_value(value: Value) -> Value {
    match value {
        Value::Object(map) => js_object(map),
        Value::Array(items) => Value::Array(items.into_iter().map(js_value).collect()),
        Value::Number(n) if n.is_f64() => js_number(n.as_f64().unwrap_or(0.0)),
        other => other,
    }
}

fn js_object(map: Map<String, Value>) -> Value {
    let mut indexed: Vec<(u32, String, Value)> = Vec::new();
    let mut rest: Vec<(String, Value)> = Vec::new();
    for (key, value) in map {
        let value = js_value(value);
        match array_index(&key) {
            Some(n) => indexed.push((n, key, value)),
            None => rest.push((key, value)),
        }
    }
    indexed.sort_by_key(|entry| entry.0);
    let mut out = Map::new();
    for (_, key, value) in indexed {
        out.insert(key, value);
    }
    for (key, value) in rest {
        out.insert(key, value);
    }
    Value::Object(out)
}

/// Milliseconds since the Unix epoch.
pub fn now_ms() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

/// `new Date().toISOString()`.
pub fn iso_now() -> String {
    iso_from_ms(now_ms())
}

pub fn iso_from_ms(ms: i64) -> String {
    let secs = ms.div_euclid(1000);
    let milli = ms.rem_euclid(1000);
    let days = secs.div_euclid(86_400);
    let sod = secs.rem_euclid(86_400);
    let (y, m, d) = civil_from_days(days);
    format!(
        "{:04}-{:02}-{:02}T{:02}:{:02}:{:02}.{:03}Z",
        y,
        m,
        d,
        sod / 3600,
        (sod / 60) % 60,
        sod % 60,
        milli
    )
}

/// Days since 1970-01-01 to a civil date (Howard Hinnant's algorithm).
fn civil_from_days(z: i64) -> (i64, u32, u32) {
    let z = z + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z.rem_euclid(146_097);
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let y = yoe + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    (if m <= 2 { y + 1 } else { y }, m as u32, d as u32)
}

const HEX: &[u8; 16] = b"0123456789ABCDEF";

fn encode_with(s: &str, keep: impl Fn(u8) -> bool) -> String {
    let mut out = String::with_capacity(s.len());
    for &b in s.as_bytes() {
        if keep(b) {
            out.push(b as char);
        } else {
            out.push('%');
            out.push(HEX[(b >> 4) as usize] as char);
            out.push(HEX[(b & 15) as usize] as char);
        }
    }
    out
}

/// `encodeURIComponent`.
pub fn encode_uri_component(s: &str) -> String {
    encode_with(s, |b| b.is_ascii_alphanumeric() || b"-_.!~*'()".contains(&b))
}

/// Percent-encodes a POSIX path for a URL. Keeps the slashes.
pub fn encode_path(path: &str) -> String {
    path.split('/').map(encode_uri_component).collect::<Vec<_>>().join("/")
}

/// Content-Disposition for a download. Carries an ASCII fallback and the UTF-8 name.
pub fn attachment(file_name: &str) -> String {
    let fallback: String = file_name
        .encode_utf16()
        .map(|u| {
            if (0x20..=0x7e).contains(&u) {
                let c = u as u8 as char;
                if c == '"' || c == '\\' { '_' } else { c }
            } else {
                '_'
            }
        })
        .collect();
    let encoded = encode_with(file_name, |b| b.is_ascii_alphanumeric() || b"-_.!~".contains(&b));
    format!("attachment; filename=\"{fallback}\"; filename*=UTF-8''{encoded}")
}

fn hex_value(b: u8) -> Option<u8> {
    match b {
        b'0'..=b'9' => Some(b - b'0'),
        b'a'..=b'f' => Some(b - b'a' + 10),
        b'A'..=b'F' => Some(b - b'A' + 10),
        _ => None,
    }
}

fn is_escape(bytes: &[u8], i: usize) -> bool {
    i + 2 < bytes.len() &&bytes[i] == b'%' && hex_value(bytes[i + 1]).is_some() && hex_value(bytes[i + 2]).is_some()
}

/// `decodeURIComponent`: None where JavaScript would throw.
pub fn decode_uri_component(s: &str) -> Option<String> {
    let bytes = s.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' {
            if !is_escape(bytes, i) {
                return None;
            }
            out.push(hex_value(bytes[i + 1])? * 16 + hex_value(bytes[i + 2])?);
            i += 3;
        } else {
            out.push(bytes[i]);
            i += 1;
        }
    }
    String::from_utf8(out).ok()
}

/// One path segment as `decodeSegments` in the Bun server decodes it: a "%"
/// that starts no escape stays a "%", and a segment that still cannot be
/// decoded stays as written.
pub fn decode_segment(segment: &str) -> String {
    let bytes = segment.as_bytes();
    let mut fixed = String::with_capacity(segment.len());
    for (i, c) in segment.char_indices() {
        if c == '%' && !is_escape(bytes, i) {
            fixed.push_str("%25");
        } else {
            fixed.push(c);
        }
    }
    decode_uri_component(&fixed).unwrap_or_else(|| segment.to_string())
}

/// Hono's `tryDecode`: decodes the whole text, or else each run of escapes
/// that decodes on its own.
pub fn try_decode(s: &str) -> String {
    if !s.contains('%') {
        return s.to_string();
    }
    if let Some(all) = decode_uri_component(s) {
        return all;
    }
    let bytes = s.as_bytes();
    let mut out = String::with_capacity(s.len());
    let mut i = 0;
    let mut plain_start = 0;
    while i < bytes.len() {
        if is_escape(bytes, i) {
            let start = i;
            while is_escape(bytes, i) {
                i += 3;
            }
            out.push_str(&s[plain_start..start]);
            let run = &s[start..i];
            out.push_str(&decode_uri_component(run).unwrap_or_else(|| run.to_string()));
            plain_start = i;
        } else {
            i += 1;
        }
    }
    out.push_str(&s[plain_start..]);
    out
}

/// One query value as Hono's `c.req.query(key)` gives it: the first match,
/// "+" as a space, then percent decoding. A key without "=" gives "".
pub fn query_param(query: Option<&str>, key: &str) -> Option<String> {
    let query = query?;
    for pair in query.split('&') {
        let (k, v) = match pair.find('=') {
            Some(at) => (&pair[..at], &pair[at + 1..]),
            None => (pair, ""),
        };
        if decode_query_part(k) == key {
            return Some(decode_query_part(v));
        }
    }
    None
}

fn decode_query_part(s: &str) -> String {
    if !s.contains(['%', '+']) {
        return s.to_string();
    }
    try_decode(&s.replace('+', " "))
}

/// Escapes text for an HTML attribute value.
pub fn escape_attribute(value: &str) -> String {
    value
        .replace('&', "&amp;")
        .replace('"', "&quot;")
        .replace('\'', "&#39;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
}

/// The path of a request URL as `new URL(req.url).pathname` gives it in Bun:
/// backslashes become slashes, and "." and ".." segments (also as "%2e") are
/// resolved. Percent escapes stay as they are.
pub fn normalize_path(raw: &str) -> String {
    let replaced = raw.replace('\\', "/");
    let parts: Vec<&str> = replaced.split('/').collect();
    let mut out: Vec<&str> = Vec::new();
    let count = parts.len();
    for (i, part) in parts.iter().enumerate().skip(1) {
        let last = i == count - 1;
        let lower = part.to_ascii_lowercase();
        let double = matches!(lower.as_str(), ".." | ".%2e" | "%2e." | "%2e%2e");
        let single = matches!(lower.as_str(), "." | "%2e");
        if double {
            out.pop();
            if last {
                out.push("");
            }
        } else if single {
            if last {
                out.push("");
            }
        } else {
            out.push(part);
        }
    }
    format!("/{}", out.join("/"))
}

/// One log line: line breaks inside the text become " | ".
pub fn one_line(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    let mut chars = text.chars().peekable();
    let mut pending_space = String::new();
    while let Some(c) = chars.next() {
        if c == '\r' || c == '\n' {
            // Drop the white space before the break, and the breaks and white space after it.
            pending_space.clear();
            while let Some(&n) = chars.peek() {
                if n.is_whitespace() && n != '\u{85}' {
                    chars.next();
                } else {
                    break;
                }
            }
            out.push_str(" | ");
        } else if is_js_space(c) {
            pending_space.push(c);
        } else {
            out.push_str(&pending_space);
            pending_space.clear();
            out.push(c);
        }
    }
    out.push_str(&pending_space);
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn dates() {
        assert_eq!(iso_from_ms(0), "1970-01-01T00:00:00.000Z");
        assert_eq!(iso_from_ms(1_767_225_600_123), "2026-01-01T00:00:00.123Z");
        assert_eq!(iso_from_ms(951_782_400_000), "2000-02-29T00:00:00.000Z");
    }

    #[test]
    fn uri_component() {
        assert_eq!(encode_uri_component("사진 1.png"), "%EC%82%AC%EC%A7%84%201.png");
        assert_eq!(encode_uri_component("a!~*'()b"), "a!~*'()b");
        assert_eq!(encode_path("pages/시작 화면.html"), "pages/%EC%8B%9C%EC%9E%91%20%ED%99%94%EB%A9%B4.html");
        assert_eq!(
            attachment("사진 1.png"),
            "attachment; filename=\"__ 1.png\"; filename*=UTF-8''%EC%82%AC%EC%A7%84%201.png"
        );
        assert_eq!(attachment("a'(b).txt"), "attachment; filename=\"a'(b).txt\"; filename*=UTF-8''a%27%28b%29.txt");
        assert_eq!(attachment("😀\".txt"), "attachment; filename=\"___.txt\"; filename*=UTF-8''%F0%9F%98%80%22.txt");
    }

    #[test]
    fn segments() {
        assert_eq!(decode_segment("50%25%20off.png"), "50% off.png");
        assert_eq!(decode_segment("50%%20off.png"), "50% off.png");
        assert_eq!(decode_segment("50%2%20off.png"), "50%2 off.png");
        assert_eq!(decode_segment("%zz"), "%zz");
        assert_eq!(decode_segment("%E0%A4%A"), "%E0%A4%A");
        assert_eq!(decode_segment("%ff"), "%ff");
        assert_eq!(decode_segment("..%2fx"), "../x");
    }

    #[test]
    fn query() {
        assert_eq!(query_param(Some("a=1&download=1"), "download").as_deref(), Some("1"));
        assert_eq!(query_param(Some("q=a+b%20c&q=2"), "q").as_deref(), Some("a b c"));
        assert_eq!(query_param(Some("raw"), "raw").as_deref(), Some(""));
        assert_eq!(query_param(Some("q=100%"), "q").as_deref(), Some("100%"));
        assert_eq!(query_param(Some("q=%ED%95%9C%zz"), "q").as_deref(), Some("한%zz"));
        assert_eq!(query_param(None, "q"), None);
    }

    #[test]
    fn paths() {
        assert_eq!(normalize_path("/c/x/1/../secret.txt"), "/c/x/secret.txt");
        assert_eq!(normalize_path("/c/x/1/pages/.."), "/c/x/1/");
        assert_eq!(normalize_path("/c/x/1/pages/%2E"), "/c/x/1/pages/");
        assert_eq!(normalize_path("/c/x/1/pages\\index.html"), "/c/x/1/pages/index.html");
        assert_eq!(normalize_path("/c/x/1/..%2fsecret"), "/c/x/1/..%2fsecret");
        assert_eq!(normalize_path("/../.."), "/");
        assert_eq!(normalize_path("/"), "/");
        assert_eq!(normalize_path("/c//x"), "/c//x");
    }

    #[test]
    fn json_order() {
        let v: Value = serde_json::from_str(r#"{"b":1,"10":2,"a":1.0,"2":-0.0,"01":3}"#).unwrap();
        assert_eq!(js_value(v).to_string(), r#"{"2":0,"10":2,"b":1,"a":1,"01":3}"#);
    }

    #[test]
    fn trim_and_lines() {
        assert_eq!(js_trim("\u{feff} a \n"), "a");
        assert_eq!(js_len("😀a"), 3);
        assert_eq!(one_line("a  \n\n  b\r\nc"), "a | b | c");
    }
}
