//! The content origin: published files, the toolbar script, and the toolbar tag.

use axum::{
    body::Body,
    http::{HeaderValue, Method, header},
    response::Response,
};

use super::{
    Artifacts, Req,
    db,
    http::{Headers, HttpResult, bytes_etag, bytes_response, file_etag, file_response, is_loopback_origin, response, set_headers, text_response},
    kinds::{content_type_for, extension_of, is_html, mime_for},
    storage::{is_safe_rel_path, resolve_file_inside},
    text::{attachment, decode_segment, encode_path, encode_uri_component, escape_attribute},
};

const EXPOSE: &str = "Accept-Ranges, Content-Length, Content-Range, ETag";

// Access-Control-Allow-Origin is set per request in `handle`.
fn base_headers() -> Headers {
    vec![
        ("Access-Control-Expose-Headers", EXPOSE.into()),
        ("Cache-Control", "no-cache".into()),
        ("X-Content-Type-Options", "nosniff".into()),
    ]
}

pub struct ToolbarData<'a> {
    pub app_origin: &'a str,
    pub artifact_id: &'a str,
    pub version: i64,
    pub latest_version: i64,
    pub path: &'a str,
    pub title: &'a str,
}

/// The script tag of CONTRACT.md section 6.
pub fn toolbar_tag(data: &ToolbarData) -> String {
    let attributes = [
        ("data-app-origin", data.app_origin.to_string()),
        ("data-artifact-id", data.artifact_id.to_string()),
        ("data-version", data.version.to_string()),
        ("data-latest-version", data.latest_version.to_string()),
        ("data-path", data.path.to_string()),
        ("data-title", data.title.to_string()),
    ];
    let text: Vec<String> = attributes.iter().map(|(name, value)| format!("{name}=\"{}\"", escape_attribute(value))).collect();
    format!("<script src=\"/__toolbar.js\" defer {}></script>", text.join(" "))
}

/// Start of the last `</body\s*>` (any case), searched on bytes so that a page
/// in another encoding stays as it was.
fn last_body_close(html: &[u8]) -> Option<usize> {
    let mut found = None;
    let mut i = 0;
    while i + 6 <= html.len() {
        if html[i] == b'<' && html[i + 1] == b'/' && html[i + 2..i + 6].eq_ignore_ascii_case(b"body") {
            let mut j = i + 6;
            // JavaScript's \s on a latin1 string: ASCII white space, NBSP (0xA0), and NEL is not included.
            while j < html.len() && matches!(html[j], b' ' | b'\t' | b'\n' | b'\r' | 0x0b | 0x0c | 0xa0) {
                j += 1;
            }
            if j < html.len() && html[j] == b'>' {
                found = Some(i);
                i = j + 1;
                continue;
            }
        }
        i += 1;
    }
    found
}

/// Adds the tag just before the last </body>, or at the end.
pub fn inject_toolbar(html: &[u8], tag: &str) -> Vec<u8> {
    let at = last_body_close(html);
    let insert = match at {
        Some(_) => format!("{tag}\n"),
        None => format!("\n{tag}\n"),
    };
    let cut = at.unwrap_or(html.len());
    let mut out = Vec::with_capacity(html.len() + insert.len());
    out.extend_from_slice(&html[..cut]);
    out.extend_from_slice(insert.as_bytes());
    out.extend_from_slice(&html[cut..]);
    out
}

pub async fn handle(a: &Artifacts, req: Req) -> Response {
    let mut resp = route(a, &req).await;
    // Only the web app may read published files from another origin. A local
    // request may also come from a dev server on a loopback port.
    let origin = req.headers.get(header::ORIGIN).and_then(|v| v.to_str().ok()).map(str::to_string);
    let allow = match origin {
        Some(o) if req.info.local && is_loopback_origin(&o) => o,
        _ => req.info.origins.app_origin.clone(),
    };
    let h = resp.headers_mut();
    if let Ok(v) = HeaderValue::from_str(&allow) {
        h.insert(header::ACCESS_CONTROL_ALLOW_ORIGIN, v);
    }
    h.append(header::VARY, HeaderValue::from_static("Origin"));
    resp
}

fn missing() -> Response {
    text_response(404, "파일을 찾지 못했어요.", &base_headers())
}

async fn route(a: &Artifacts, req: &Req) -> Response {
    let method = &req.method;
    // Preflight for Range and conditional requests from the web app.
    if method == Method::OPTIONS {
        let mut resp = response(204, Body::empty());
        set_headers(
            &mut resp,
            &[
                ("Access-Control-Expose-Headers", EXPOSE.into()),
                ("Access-Control-Allow-Methods", "GET, HEAD, OPTIONS".into()),
                ("Access-Control-Allow-Headers", "Range, If-None-Match, If-Range".into()),
                ("Access-Control-Max-Age", "600".into()),
            ],
        );
        return resp;
    }
    let read = method == Method::GET || method == Method::HEAD;
    if read {
        let segments: Vec<&str> = req.path.split('/').skip(1).collect();
        if req.path == "/__toolbar.js" {
            return toolbar(a, req).await;
        }
        if segments.len() >= 3 && segments[0] == "c" && !segments[1].is_empty() && !segments[2].is_empty() {
            return match published(a, req, &segments).await {
                Ok(r) => r,
                Err(e) => super::http::fail(method, &req.path, e),
            };
        }
        return missing();
    }
    let mut headers = base_headers();
    headers.push(("Allow", "GET, HEAD, OPTIONS".into()));
    text_response(405, "이 주소는 읽기만 할 수 있어요.", &headers)
}

async fn toolbar(a: &Artifacts, req: &Req) -> Response {
    let file = std::fs::metadata(&a.config.toolbar_file).ok().filter(|m| m.is_file()).map(|m| {
        use std::os::unix::fs::MetadataExt;
        super::http::FileSource {
            path: a.config.toolbar_file.clone(),
            size: m.len(),
            mtime_ms: m.mtime() as f64 * 1000.0 + m.mtime_nsec() as f64 / 1e6,
        }
    });
    let Some(file) = file else {
        return text_response(404, "도구 막대 스크립트가 아직 없어요.", &base_headers());
    };
    file_response(&req.method, &req.headers, &file, &content_type_for("text/javascript"), &file_etag(&file, "t"), &base_headers())
        .await
}

/// GET /c/:id/:n and /c/:id/:n/*.
async fn published(a: &Artifacts, req: &Req, segments: &[&str]) -> HttpResult {
    let id = super::http_param(segments[1]);
    let version_param = super::http_param(segments[2]);

    let found = {
        let conn = a.store.conn();
        match db::get_artifact(&conn, &id)? {
            None => None,
            Some(artifact) => {
                let number = if version_param == "latest" {
                    Some(artifact.latest_version)
                } else if !version_param.is_empty() && version_param.len() <= 9 && version_param.bytes().all(|b| b.is_ascii_digit()) {
                    version_param.parse::<i64>().ok()
                } else {
                    None
                };
                match number {
                    None => None,
                    Some(n) => db::get_version(&conn, &id, n)?.map(|v| (artifact, n, v)),
                }
            }
        }
    };
    let Some((artifact, number, version)) = found else { return Ok(missing()) };

    let file_segments: Vec<String> = segments[3..].iter().map(|s| decode_segment(s)).collect();
    let search = match req.query.as_deref() {
        Some(q) if !q.is_empty() => format!("?{q}"),
        _ => String::new(),
    };
    let base = format!("/c/{}/{}", encode_uri_component(&id), version_param);
    let redirect = |path: &str| -> Response {
        let mut resp = response(302, Body::empty());
        let mut headers = base_headers();
        headers.push(("Location", format!("{base}/{path}{search}")));
        set_headers(&mut resp, &headers);
        resp
    };

    // An empty path or a path that ends with "/" has no file name.
    if file_segments.is_empty() || file_segments.last().is_some_and(|s| s.is_empty()) {
        let folder = if file_segments.is_empty() { String::new() } else { file_segments[..file_segments.len() - 1].join("/") };
        if !folder.is_empty() {
            if !is_safe_rel_path(&folder) {
                return Ok(missing());
            }
            let index = db::find_file(&a.store.conn(), &id, number, &format!("{folder}/index.html"))?;
            if let Some(index) = index {
                return Ok(redirect(&encode_path(&index.path)));
            }
        }
        return Ok(redirect(&encode_path(&version.entry)));
    }

    let requested = file_segments.join("/");
    if !is_safe_rel_path(&requested) {
        return Ok(missing());
    }
    let entry = {
        let conn = a.store.conn();
        match db::find_file(&conn, &id, number, &requested)? {
            Some(e) => e,
            None => {
                let prefix = format!("{requested}/");
                let is_folder = db::list_files(&conn, &id, number)?.iter().any(|f| f.path.starts_with(&prefix));
                drop(conn);
                return Ok(if is_folder { redirect(&format!("{}/", encode_path(&requested))) } else { missing() });
            }
        }
    };
    let dir = a.paths.version_dir(&artifact.project, &artifact.slug, number);
    let Some(file) = resolve_file_inside(&dir, &entry.path) else { return Ok(missing()) };

    let mut headers = base_headers();
    let file_name = &entry.path[entry.path.rfind('/').map_or(0, |i| i + 1)..];
    let query = req.query.as_deref();
    let download = super::text::query_param(query, "download").as_deref() == Some("1");
    if download || extension_of(&entry.path) == "apk" {
        headers.push(("Content-Disposition", attachment(file_name)));
    }
    let content_type = content_type_for(mime_for(&entry.path));

    // A download is the file as published, without the toolbar tag.
    if is_html(&entry.path) && super::text::query_param(query, "raw").as_deref() != Some("1") && !download {
        let tag = toolbar_tag(&ToolbarData {
            app_origin: &req.info.origins.app_origin,
            artifact_id: &artifact.id,
            version: number,
            latest_version: artifact.latest_version,
            path: &entry.path,
            title: &artifact.title,
        });
        let html = tokio::fs::read(&file.path).await?;
        let bytes = inject_toolbar(&html, &tag);
        let etag = bytes_etag(&bytes);
        return Ok(bytes_response(&req.method, &req.headers, bytes, &content_type, &etag, &headers));
    }
    let etag = file_etag(&file, &format!("v{number}-"));
    Ok(file_response(&req.method, &req.headers, &file, &content_type, &etag, &headers).await)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn injects_before_the_last_body_close() {
        let tag = toolbar_tag(&ToolbarData {
            app_origin: "http://a",
            artifact_id: "abcdefgh",
            version: 1,
            latest_version: 2,
            path: "a b.html",
            title: "시안 \"A\" <b>&</b> '따옴표'",
        });
        assert_eq!(
            tag,
            "<script src=\"/__toolbar.js\" defer data-app-origin=\"http://a\" data-artifact-id=\"abcdefgh\" data-version=\"1\" \
             data-latest-version=\"2\" data-path=\"a b.html\" \
             data-title=\"시안 &quot;A&quot; &lt;b&gt;&amp;&lt;/b&gt; &#39;따옴표&#39;\"></script>"
        );
        let mut input = vec![0xc7, 0xd1, 0xb1, 0xdb];
        input.extend_from_slice(b"</body><script>\"</body>\"</script></BODY ></html>");
        let out = inject_toolbar(&input, &tag);
        assert_eq!(&out[..4], &[0xc7, 0xd1, 0xb1, 0xdb]);
        assert_eq!(out[4..], format!("</body><script>\"</body>\"</script>{tag}\n</BODY ></html>").into_bytes()[..]);
        assert_eq!(inject_toolbar(b"<p>x</p>", "T"), b"<p>x</p>\nT\n");
        assert_eq!(inject_toolbar(b"</body", "T"), b"</body\nT\n");
    }
}
