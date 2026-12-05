//! App origin pages: /a/:id redirects and the built web app.

use axum::{body::Body, http::Method, response::Response};

use super::{
    Artifacts, Req, db,
    http::{HttpResult, file_etag, file_response, response, set_headers, text_response},
    kinds::{content_type_for, mime_for},
    log,
    storage::resolve_file_inside,
    text::{decode_segment, encode_path, query_param},
};

/// Serves web/dist/index.html. The web app does the routing.
async fn web_app(a: &Artifacts, req: &Req) -> Response {
    let Some(index) = resolve_file_inside(&a.config.web_dist, "index.html") else {
        return text_response(503, "웹 앱을 아직 빌드하지 않았어요. 저장소 루트에서 bun run build를 실행해요.", &[]);
    };
    // Only the comment panel may sit in a frame, and only on a published page.
    // Any other route in a frame would let the page reach the whole app through links inside the web app.
    let embed = req.path == "/embed/comments";
    let frame_ancestors =
        if embed { format!("'self' {}", req.info.origins.content_origin) } else { "'self'".to_string() };
    file_response(
        &req.method,
        &req.headers,
        &index,
        &content_type_for("text/html"),
        &file_etag(&index, ""),
        &[
            ("Cache-Control", "no-cache".into()),
            ("X-Content-Type-Options", "nosniff".into()),
            ("Content-Security-Policy", format!("frame-ancestors {frame_ancestors}")),
        ],
    )
    .await
}

/// Kind html goes to the content origin. Everything else opens in the web app.
async fn open_artifact(a: &Artifacts, req: &Req, id: &str, version_param: Option<&str>) -> HttpResult {
    let artifact = db::get_artifact(&a.store.conn(), id)?;
    let Some(artifact) = artifact else { return Ok(web_app(a, req).await) };
    if query_param(req.query.as_deref(), "info").as_deref() == Some("1") {
        return Ok(web_app(a, req).await);
    }
    let number = match version_param {
        None => artifact.latest_version,
        Some(v) if !v.is_empty() && v.len() <= 9 && v.bytes().all(|b| b.is_ascii_digit()) => v.parse().unwrap_or(0),
        Some(_) => return Ok(web_app(a, req).await),
    };
    let version = db::get_version(&a.store.conn(), id, number)?;
    let Some(version) = version.filter(|v| v.kind == "html") else { return Ok(web_app(a, req).await) };

    if req.method == Method::GET && number > 0 {
        let was_unseen = artifact.unseen;
        a.store.mark_seen(id, number)?;
        if was_unseen && number == artifact.latest_version {
            log(&format!("artifact seen id={id} v{number}"));
        }
    }
    let location = format!("{}/c/{}/{}/{}", req.info.origins.content_origin, id, number, encode_path(&version.entry));
    let mut resp = response(302, Body::empty());
    set_headers(&mut resp, &[("Location", location), ("Cache-Control", "no-store".into())]);
    Ok(resp)
}

pub async fn handle(a: &Artifacts, req: &Req) -> HttpResult {
    let method = &req.method;
    let read = method == Method::GET || method == Method::HEAD;
    let segments: Vec<&str> = req.path.split('/').skip(1).collect();
    if read && segments.first() == Some(&"a") {
        match segments.as_slice() {
            ["a", id] if !id.is_empty() => return open_artifact(a, req, &super::http_param(id), None).await,
            ["a", id, "v", n] if !id.is_empty() && !n.is_empty() => {
                return open_artifact(a, req, &super::http_param(id), Some(&super::http_param(n))).await;
            }
            _ => {}
        }
    }
    if !read {
        return Ok(text_response(405, "이 주소는 읽기만 할 수 있어요.", &[("Allow", "GET, HEAD".into())]));
    }
    let rel_path = segments.iter().map(|s| decode_segment(s)).collect::<Vec<_>>().join("/");
    let file = if rel_path.is_empty() { None } else { resolve_file_inside(&a.config.web_dist, &rel_path) };
    if let Some(file) = file {
        // Vite puts a content hash in the names under assets/.
        let immutable = rel_path.starts_with("assets/");
        return Ok(file_response(
            method,
            &req.headers,
            &file,
            &content_type_for(mime_for(&rel_path)),
            &file_etag(&file, ""),
            &[
                (
                    "Cache-Control",
                    if immutable { "public, max-age=31536000, immutable" } else { "no-cache" }.into(),
                ),
                ("X-Content-Type-Options", "nosniff".into()),
            ],
        )
        .await);
    }
    // A missing build file must not come back as HTML with status 200.
    if rel_path.starts_with("assets/") {
        return Ok(text_response(404, "파일을 찾지 못했어요.", &[]));
    }
    Ok(web_app(a, req).await)
}
