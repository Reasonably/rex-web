//! The HTTP API of the app origin (CONTRACT.md section 4).

use std::{collections::HashMap, fs, path::Path};

use axum::{
    http::{HeaderValue, Method, header},
    response::Response,
};
use rusqlite::Connection;
use serde::Serialize;
use serde_json::{Map, Value, json};

use super::{
    Artifacts, Req, apk,
    config::Origins,
    db::{self, ArtifactFilter, ArtifactRecord, EventFilter, EventRow, FileEntry, NewComment, NewVersion, SubmissionFilter, Thread, ThreadFilter, VersionInfo},
    http::{HttpError, HttpResult, invalid, json_response, not_found, response},
    kinds::{KINDS, kind_for},
    log,
    storage::{ScanError, has_form_markup, is_safe_rel_path, move_to_trash, pick_entry, remove_if_empty, remove_later, scan_folder},
    text::{iso_now, js_len, js_number, js_trim, js_value, query_param},
};

const CLIENTS: &[&str] = &["web", "panel", "cli"];
const EVENT_TYPES: &[&str] = &["comment", "resolved", "reopened", "submission"];

const MAX_TITLE: usize = 300;
const MAX_TEXT: usize = 5000;
const MAX_BODY: usize = 20_000;
const MAX_NAME: usize = 100;
const MAX_PATH: usize = 4096;
const MAX_ANSWER_KEYS: usize = 200;
const MAX_ANSWER_NAME: usize = 200;
const MAX_ANSWER_ITEMS: usize = 200;
const MAX_ANSWER_TEXT: usize = 20_000;
const MAX_ANSWERS_BYTES: usize = 200_000;
const MAX_EVENT_WAIT_SECONDS: u64 = 60;
const DEFAULT_EVENT_LIMIT: u64 = 100;
const MAX_EVENT_LIMIT: u64 = 500;
const MAX_SAFE_INTEGER: u64 = 9_007_199_254_740_991;

type Json = Map<String, Value>;

// ---------- Field checks ----------

fn read_json(body: &[u8]) -> Result<Json, HttpError> {
    let text = String::from_utf8_lossy(body);
    let value: Value = serde_json::from_str(&text).map_err(|_| invalid("요청 본문이 JSON이 아니에요."))?;
    match value {
        Value::Object(map) => Ok(map),
        _ => Err(invalid("요청 본문은 JSON 객체여야 해요.")),
    }
}

/// Present and not null.
fn given<'a>(body: &'a Json, key: &str) -> Option<&'a Value> {
    body.get(key).filter(|v| !v.is_null())
}

/// Optional string field. Missing and null both give None.
fn optional_string(body: &Json, key: &str, max: usize) -> Result<Option<String>, HttpError> {
    match given(body, key) {
        None => Ok(None),
        Some(Value::String(s)) => {
            if js_len(s) > max {
                return Err(invalid(format!("{key} 값이 너무 길어요. {max}자까지 쓸 수 있어요.")));
            }
            Ok(Some(s.clone()))
        }
        Some(_) => Err(invalid(format!("{key} 값은 문자열이어야 해요."))),
    }
}

/// Optional string, trimmed, with blank text as None.
fn trimmed(body: &Json, key: &str, max: usize) -> Result<Option<String>, HttpError> {
    Ok(optional_string(body, key, max)?.map(|s| js_trim(&s).to_string()).filter(|s| !s.is_empty()))
}

/// Required string field. Rejects blank text. Returns the trimmed text.
fn required_string(body: &Json, key: &str, max: usize) -> Result<String, HttpError> {
    trimmed(body, key, max)?.ok_or_else(|| invalid(format!("{key} 값이 필요해요.")))
}

fn matches_name(value: &str, first: fn(u8) -> bool) -> bool {
    let bytes = value.as_bytes();
    !bytes.is_empty()
        && bytes.len() <= 64
        && first(bytes[0])
        && bytes[1..].iter().all(|&b| first(b) || matches!(b, b'.' | b'_' | b'-'))
}

/// SLUG_PATTERN: /^[a-z0-9][a-z0-9._-]{0,63}$/
fn is_slug(value: &str) -> bool {
    matches_name(value, |b| b.is_ascii_lowercase() || b.is_ascii_digit())
}

/// FORM_NAME_PATTERN: /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/
fn is_form_name(value: &str) -> bool {
    matches_name(value, |b| b.is_ascii_alphanumeric())
}

fn slug_field(body: &Json, key: &str) -> Result<String, HttpError> {
    match body.get(key) {
        Some(Value::String(s)) if is_slug(s) => Ok(s.clone()),
        _ => Err(invalid(format!(
            "{key} 이름을 쓸 수 없어요. 영문 소문자, 숫자, 점, 밑줄, 하이픈만 쓰고 64자를 넘지 않게 해요."
        ))),
    }
}

fn one_of(value: Option<String>, allowed: &[&str], name: &str, fallback: &str) -> Result<String, HttpError> {
    match value {
        None => Ok(fallback.to_string()),
        Some(v) if v.is_empty() => Ok(fallback.to_string()),
        Some(v) if allowed.contains(&v.as_str()) => Ok(v),
        Some(_) => Err(invalid(format!("{name} 값을 쓸 수 없어요. 쓸 수 있는 값: {}", allowed.join(", ")))),
    }
}

/// A whole JSON number (JavaScript `Number.isInteger`).
fn integer(value: &Value) -> Option<f64> {
    value.as_f64().filter(|f| f.fract() == 0.0)
}

fn parse_source(value: Option<&Value>) -> Result<Value, HttpError> {
    let input = match value {
        None | Some(Value::Null) => return Ok(Value::Object(Map::new())),
        Some(Value::Object(map)) => map,
        Some(_) => return Err(invalid("source 값은 객체여야 해요.")),
    };
    let mut source = Map::new();
    for key in ["cwd", "gitBranch", "gitCommit", "originalPath"] {
        if let Some(text) = optional_string(input, key, MAX_PATH)?
            && !text.is_empty()
        {
            source.insert(key.into(), Value::String(text));
        }
    }
    Ok(Value::Object(source))
}

fn finite_number(input: &Json, key: &str) -> Result<f64, HttpError> {
    input.get(key).and_then(Value::as_f64).ok_or_else(|| invalid(format!("anchor.{key} 값은 숫자여야 해요.")))
}

fn positive_int(input: &Json, key: &str) -> Result<f64, HttpError> {
    let value = finite_number(input, key)?;
    if value.fract() != 0.0 || value < 1.0 {
        return Err(invalid(format!("anchor.{key} 값은 1 이상의 정수여야 해요.")));
    }
    Ok(value)
}

fn anchor_string(input: &Json, key: &str, allow_empty: bool) -> Result<String, HttpError> {
    match input.get(key) {
        Some(Value::String(s)) if js_len(s) <= MAX_PATH && (allow_empty || !s.is_empty()) => Ok(s.clone()),
        _ => Err(invalid(format!("anchor.{key} 값을 쓸 수 없어요."))),
    }
}

/// Validates an anchor and drops unknown fields.
fn parse_anchor(value: Option<&Value>) -> Result<Option<Value>, HttpError> {
    let input = match value {
        None | Some(Value::Null) => return Ok(None),
        Some(Value::Object(map)) => map,
        Some(_) => return Err(invalid("anchor 값은 객체여야 해요.")),
    };
    let path = anchor_string(input, "path", false)?;
    let n = js_number;
    let anchor = match input.get("type").and_then(Value::as_str) {
        Some("markdown") => {
            let line_start = positive_int(input, "lineStart")?;
            let line_end = positive_int(input, "lineEnd")?;
            if line_end < line_start {
                return Err(invalid("anchor.lineEnd 값은 lineStart보다 작을 수 없어요."));
            }
            let quote = anchor_string(input, "quote", true)?;
            json!({ "type": "markdown", "path": path, "lineStart": n(line_start), "lineEnd": n(line_end), "quote": quote })
        }
        Some("html") => {
            let selector = anchor_string(input, "selector", false)?;
            let rel_x = finite_number(input, "relX")?;
            let rel_y = finite_number(input, "relY")?;
            let text = anchor_string(input, "text", true)?;
            let element = anchor_string(input, "element", true)?;
            let viewport_width = finite_number(input, "viewportWidth")?;
            json!({
                "type": "html", "path": path, "selector": selector, "relX": n(rel_x), "relY": n(rel_y),
                "text": text, "element": element, "viewportWidth": n(viewport_width)
            })
        }
        Some("image") => {
            let x = finite_number(input, "x")?;
            let y = finite_number(input, "y")?;
            json!({ "type": "image", "path": path, "x": n(x), "y": n(y) })
        }
        Some("pdf") => {
            let page = positive_int(input, "page")?;
            let x = finite_number(input, "x")?;
            let y = finite_number(input, "y")?;
            json!({ "type": "pdf", "path": path, "page": n(page), "x": n(x), "y": n(y) })
        }
        _ => return Err(invalid("anchor.type 값을 쓸 수 없어요. 쓸 수 있는 값: markdown, html, image, pdf")),
    };
    Ok(Some(anchor))
}

/// Validates the answers of a form. Keeps the key order of the page.
fn parse_answers(value: Option<&Value>) -> Result<Value, HttpError> {
    let Some(Value::Object(map)) = value else {
        return Err(invalid("answers 값은 객체여야 해요."));
    };
    // JavaScript lists array-index keys first.
    let Value::Object(map) = js_value(Value::Object(map.clone())) else { unreachable!() };
    if map.len() > MAX_ANSWER_KEYS {
        return Err(invalid(format!("answers 항목이 너무 많아요. {MAX_ANSWER_KEYS}개까지 쓸 수 있어요.")));
    }
    let text = |item: &Value, name: &str| -> Result<Value, HttpError> {
        match item {
            Value::String(s) if js_len(s) > MAX_ANSWER_TEXT => {
                Err(invalid(format!("answers.{name} 값이 너무 길어요. {MAX_ANSWER_TEXT}자까지 쓸 수 있어요.")))
            }
            Value::String(_) => Ok(item.clone()),
            _ => Err(invalid(format!("answers.{name} 값은 문자열, 문자열 배열, null 중 하나여야 해요."))),
        }
    };
    let mut answers = Map::new();
    for (name, raw) in &map {
        if name.is_empty() || js_len(name) > MAX_ANSWER_NAME {
            return Err(invalid("answers의 이름은 1자에서 200자 사이여야 해요."));
        }
        let item = match raw {
            Value::Null => Value::Null,
            Value::Array(items) => {
                if items.len() > MAX_ANSWER_ITEMS {
                    return Err(invalid(format!("answers.{name} 값이 너무 많아요. {MAX_ANSWER_ITEMS}개까지 쓸 수 있어요.")));
                }
                Value::Array(items.iter().map(|one| text(one, name)).collect::<Result<_, _>>()?)
            }
            other => text(other, name)?,
        };
        answers.insert(name.clone(), item);
    }
    let answers = Value::Object(answers);
    if answers.to_string().len() > MAX_ANSWERS_BYTES {
        return Err(invalid("답변이 너무 커요."));
    }
    Ok(answers)
}

// ---------- Response shapes ----------

#[derive(Serialize)]
pub struct Summary<'a> {
    #[serde(flatten)]
    record: &'a ArtifactRecord,
    url: String,
}

pub fn summarize<'a>(record: &'a ArtifactRecord, origins: &Origins) -> Summary<'a> {
    Summary { record, url: format!("{}/a/{}", origins.app_origin, record.id) }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Detail<'a> {
    #[serde(flatten)]
    summary: Summary<'a>,
    versions: Vec<VersionInfo>,
    version: i64,
    files: Vec<FileEntry>,
    content_base: String,
}

fn artifact_context(conn: &Connection, record: &ArtifactRecord, version: i64, o: &Origins) -> rusqlite::Result<Value> {
    let original_path = db::get_version(conn, &record.id, version)?.map(|v| v.original_path()).unwrap_or(Value::Null);
    Ok(json!({
        "id": record.id,
        "project": record.project,
        "slug": record.slug,
        "title": record.title,
        "kind": record.kind,
        "latestVersion": record.latest_version,
        "url": format!("{}/a/{}", o.app_origin, record.id),
        "originalPath": original_path,
    }))
}

fn thread_value(thread: &Thread) -> Value {
    serde_json::to_value(thread).unwrap_or(Value::Null)
}

fn with_artifact(conn: &Connection, threads: Vec<Thread>, o: &Origins) -> rusqlite::Result<Vec<Value>> {
    let mut artifacts: HashMap<String, Option<ArtifactRecord>> = HashMap::new();
    let mut contexts: HashMap<(String, i64), Value> = HashMap::new();
    let mut result = Vec::new();
    for thread in threads {
        let artifact_id = thread.comment.artifact_id.clone();
        if !artifacts.contains_key(&artifact_id) {
            artifacts.insert(artifact_id.clone(), db::get_artifact(conn, &artifact_id)?);
        }
        let Some(record) = artifacts.get(&artifact_id).and_then(|r| r.as_ref()) else { continue };
        let key = (artifact_id.clone(), thread.comment.version);
        if !contexts.contains_key(&key) {
            contexts.insert(key.clone(), artifact_context(conn, record, thread.comment.version, o)?);
        }
        let mut value = thread_value(&thread);
        if let Value::Object(map) = &mut value {
            map.insert("artifact".into(), contexts[&key].clone());
        }
        result.push(value);
    }
    Ok(result)
}

/// Turns log rows into events. Leaves out a row whose artifact, comment, or submission is gone.
fn build_events(conn: &Connection, rows: &[EventRow], o: &Origins) -> rusqlite::Result<Vec<Value>> {
    let mut artifacts: HashMap<String, Option<ArtifactRecord>> = HashMap::new();
    let mut result = Vec::new();
    for row in rows {
        if !artifacts.contains_key(&row.artifact_id) {
            artifacts.insert(row.artifact_id.clone(), db::get_artifact(conn, &row.artifact_id)?);
        }
        let Some(record) = artifacts.get(&row.artifact_id).and_then(|r| r.as_ref()) else { continue };
        let mut event = Map::new();
        event.insert("id".into(), json!(row.id));
        event.insert("artifactId".into(), json!(row.artifact_id));
        event.insert("actor".into(), json!(row.actor));
        event.insert("createdAt".into(), json!(row.created_at));
        if row.kind == "submission" {
            let Some(submission) = row.submission_id.map(|id| db::get_submission(conn, id)).transpose()?.flatten() else {
                continue;
            };
            event.insert("type".into(), json!("submission"));
            event.insert("artifact".into(), artifact_context(conn, record, submission.version, o)?);
            event.insert("submission".into(), serde_json::to_value(&submission).unwrap_or(Value::Null));
        } else {
            let Some(comment_id) = row.comment_id else { continue };
            let Some(thread) = db::get_thread(conn, comment_id)? else { continue };
            event.insert("type".into(), json!(row.kind));
            event.insert("artifact".into(), artifact_context(conn, record, thread.comment.version, o)?);
            if row.kind == "comment" {
                event.insert("commentId".into(), json!(comment_id));
            }
            event.insert("thread".into(), thread_value(&thread));
        }
        result.push(Value::Object(event));
    }
    Ok(result)
}

fn no_content() -> Response {
    response(204, axum::body::Body::empty())
}

// ---------- Routing ----------

pub async fn handle(a: &Artifacts, req: Req) -> Response {
    let method = req.method.clone();
    let path = req.path.clone();
    let result = check_client(&req).map(|_| ());
    let mut resp = match result {
        Err(e) => super::http::fail(&method, &path, e),
        Ok(()) => match route(a, req).await {
            Ok(r) => r,
            Err(e) => super::http::fail(&method, &path, e),
        },
    };
    let h = resp.headers_mut();
    h.insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
    h.insert(header::X_CONTENT_TYPE_OPTIONS, HeaderValue::from_static("nosniff"));
    resp
}

/// Every request that changes state must name its client. A page on another origin cannot set this header.
fn check_client(req: &Req) -> Result<(), HttpError> {
    if req.method != Method::GET && req.method != Method::HEAD {
        let client = req.headers.get("x-artifact-client").and_then(|v| v.to_str().ok());
        if !client.is_some_and(|c| CLIENTS.contains(&c)) {
            return Err(HttpError::new(
                403,
                "missing_client_header",
                "X-Artifact-Client 헤더가 필요해요. 값은 web, panel, cli 중 하나예요.",
            ));
        }
    }
    Ok(())
}

async fn route(a: &Artifacts, req: Req) -> HttpResult {
    let segments: Vec<String> = req.path.split('/').skip(2).map(str::to_string).collect();
    let s: Vec<&str> = segments.iter().map(String::as_str).collect();
    let read = req.method == Method::GET || req.method == Method::HEAD;
    let m = |name: &str| req.method.as_str() == name;
    let p = |i: usize| super::http_param(s[i]);
    let ok = |i: usize| !s[i].is_empty();
    match s.as_slice() {
        ["config"] if read => Ok(config(a, &req)),
        ["stats"] if read => Ok(json_response(&db::stats(&a.store.conn())?)),
        ["projects"] if read => Ok(json_response(&db::list_projects(&a.store.conn())?)),
        ["artifacts"] if read => list_artifacts(a, &req, &req.info.origins),
        ["artifacts"] if m("POST") => publish(a, &req).await,
        ["artifacts", "by-slug", _, _] if read && ok(2) && ok(3) => {
            let record = db::get_artifact_by_slug(&a.store.conn(), &p(2), &p(3))?.ok_or_else(|| not_found("아티팩트를 찾지 못했어요."))?;
            detail(a, &record, None, &req.info.origins)
        }
        ["artifacts", _] if ok(1) => {
            let id = p(1);
            if read {
                let record = artifact_or_404(a, &id)?;
                detail(a, &record, query_param(req.query.as_deref(), "version"), &req.info.origins)
            } else if m("PATCH") {
                patch_artifact(a, &req, &id)
            } else if m("DELETE") {
                delete_artifact(a, &id)
            } else {
                Err(unknown_path())
            }
        }
        ["artifacts", _, "seen"] if ok(1) && m("POST") => {
            let record = artifact_or_404(a, &p(1))?;
            if record.unseen {
                a.store.mark_seen(&record.id, record.latest_version)?;
                log(&format!("artifact seen id={} v{}", record.id, record.latest_version));
            }
            let record = artifact_or_404(a, &record.id)?;
            Ok(json_response(&summarize(&record, &req.info.origins)))
        }
        ["artifacts", _, "comments"] if ok(1) && read => {
            let record = artifact_or_404(a, &p(1))?;
            let status = one_of(query_param(req.query.as_deref(), "status"), &["open", "resolved", "all"], "status", "all")?;
            Ok(json_response(&db::list_artifact_threads(&a.store.conn(), &record.id, &status)?))
        }
        ["artifacts", _, "comments"] if ok(1) && m("POST") => create_comment(a, &req, &p(1)),
        ["artifacts", _, "submissions"] if ok(1) && read => list_submissions(a, &req, &p(1)),
        ["artifacts", _, "submissions"] if ok(1) && m("POST") => create_submission(a, &req, &p(1)),
        ["comments"] if read => {
            let q = req.query.as_deref();
            let status = one_of(query_param(q, "status"), &["open", "resolved", "all"], "status", "open")?;
            let filter = ThreadFilter {
                project: query_param(q, "project").filter(|s| !s.is_empty()),
                artifact: query_param(q, "artifact").filter(|s| !s.is_empty()),
                status,
            };
            let conn = a.store.conn();
            let threads = db::list_threads(&conn, &filter)?;
            Ok(json_response(&with_artifact(&conn, threads, &req.info.origins)?))
        }
        ["comments", _] if ok(1) => {
            let id = comment_id_or_404(a, &p(1))?;
            if read {
                let conn = a.store.conn();
                let thread = db::get_thread(&conn, id)?.ok_or_else(comment_missing)?;
                let result = with_artifact(&conn, vec![thread], &req.info.origins)?;
                let first = result.into_iter().next().ok_or_else(comment_missing)?;
                Ok(json_response(&first))
            } else if m("PATCH") {
                patch_comment(a, &req, id)
            } else if m("DELETE") {
                a.store.delete_comment(id)?;
                log(&format!("comment delete id={id}"));
                Ok(no_content())
            } else {
                Err(unknown_path())
            }
        }
        ["submissions", _] if ok(1) && m("DELETE") => {
            let text = p(1);
            let id = parse_id(&text).filter(|id| db::get_submission(&a.store.conn(), *id).ok().flatten().is_some());
            let Some(id) = id else { return Err(not_found("답변을 찾지 못했어요.")) };
            a.store.delete_submission(id)?;
            log(&format!("submission delete id={id}"));
            Ok(no_content())
        }
        ["events"] if read => events(a, &req).await,
        _ => Err(unknown_path()),
    }
}

fn unknown_path() -> HttpError {
    not_found("없는 API 경로예요.")
}

fn comment_missing() -> HttpError {
    not_found("댓글을 찾지 못했어요.")
}

/// /^\d{1,15}$/
fn parse_id(text: &str) -> Option<i64> {
    (!text.is_empty() && text.len() <= 15 && text.bytes().all(|b| b.is_ascii_digit())).then(|| text.parse().ok()).flatten()
}

fn artifact_or_404(a: &Artifacts, id: &str) -> Result<ArtifactRecord, HttpError> {
    db::get_artifact(&a.store.conn(), id)?.ok_or_else(|| not_found("아티팩트를 찾지 못했어요."))
}

fn comment_id_or_404(a: &Artifacts, text: &str) -> Result<i64, HttpError> {
    let id = parse_id(text).ok_or_else(comment_missing)?;
    db::get_comment(&a.store.conn(), id)?.ok_or_else(comment_missing)?;
    Ok(id)
}

fn client_of(req: &Req) -> Option<&str> {
    req.headers.get("x-artifact-client").and_then(|v| v.to_str().ok())
}

/// Who a change without an author field comes from.
fn actor_of(req: &Req) -> &'static str {
    if client_of(req) == Some("cli") { "agent" } else { "user" }
}

fn query_int(req: &Req, key: &str, max: u64) -> Result<Option<u64>, HttpError> {
    let Some(text) = query_param(req.query.as_deref(), key).filter(|t| !t.is_empty()) else { return Ok(None) };
    let value = (text.len() <= 15 && text.bytes().all(|b| b.is_ascii_digit())).then(|| text.parse::<u64>().ok()).flatten();
    match value {
        Some(v) if v <= max => Ok(Some(v)),
        _ => Err(invalid(format!("{key} 값은 0에서 {max} 사이의 정수여야 해요."))),
    }
}

fn config(a: &Artifacts, req: &Req) -> Response {
    let info = &req.info;
    let mut body = json!({
        "appOrigin": info.origins.app_origin,
        "contentOrigin": info.origins.content_origin,
        "publicAppOrigin": a.config.public_origins().app_origin,
        "local": info.local,
    });
    if info.local {
        body["inboxDir"] = json!(a.paths.inbox_dir.display().to_string());
        body["dataDir"] = json!(a.paths.data_dir.display().to_string());
    }
    json_response(&body)
}

/// GET /api/artifacts. Also used by the terminal listener with public origins.
pub fn list_artifacts(a: &Artifacts, req: &Req, origins: &Origins) -> HttpResult {
    let q = req.query.as_deref();
    let kind = query_param(q, "kind").filter(|k| !k.is_empty());
    if let Some(k) = &kind
        && !KINDS.contains(&k.as_str())
    {
        return Err(invalid(format!("kind 값을 쓸 수 없어요. 쓸 수 있는 값: {}", KINDS.join(", "))));
    }
    let archived = one_of(query_param(q, "archived"), &["0", "1", "all"], "archived", "0")?;
    let filter = ArtifactFilter {
        project: query_param(q, "project").filter(|s| !s.is_empty()),
        kind,
        archived,
        q: query_param(q, "q").map(|s| js_trim(&s).to_string()).filter(|s| !s.is_empty()),
    };
    let records = db::list_artifacts(&a.store.conn(), &filter)?;
    let list: Vec<Summary> = records.iter().map(|r| summarize(r, origins)).collect();
    Ok(json_response(&list))
}

fn detail(a: &Artifacts, record: &ArtifactRecord, version_param: Option<String>, o: &Origins) -> HttpResult {
    let mut number = record.latest_version;
    if let Some(v) = version_param.filter(|v| !v.is_empty()) {
        if v.len() > 9 || !v.bytes().all(|b| b.is_ascii_digit()) {
            return Err(invalid("version 값은 숫자여야 해요."));
        }
        number = v.parse().unwrap_or(0);
    }
    let conn = a.store.conn();
    let versions = db::list_versions(&conn, &record.id)?;
    if !versions.iter().any(|v| v.number == number) {
        return Err(not_found("버전을 찾지 못했어요."));
    }
    let files = db::list_files(&conn, &record.id, number)?;
    Ok(json_response(&Detail {
        summary: summarize(record, o),
        versions,
        version: number,
        files,
        content_base: format!("{}/c/{}/{}/", o.content_origin, record.id, number),
    }))
}

async fn publish(a: &Artifacts, req: &Req) -> HttpResult {
    if !req.info.local {
        return Err(HttpError::new(403, "local_only", "올리기는 서버가 도는 Mac 안에서만 할 수 있어요."));
    }
    let body = read_json(&req.body)?;
    let inbox = match body.get("inbox") {
        Some(Value::String(s)) if !s.is_empty() && s != "." && s != ".." && !s.contains(['/', '\\', '\0']) => s.clone(),
        _ => return Err(invalid("inbox 값은 inbox 폴더 바로 아래에 있는 폴더 이름이어야 해요.")),
    };
    let project = slug_field(&body, "project")?;
    let slug = slug_field(&body, "slug")?;
    let title = required_string(&body, "title", MAX_TITLE)?;
    // A blank description counts as not given.
    let description = trimmed(&body, "description", MAX_TEXT)?;
    let requested_entry = optional_string(&body, "entry", MAX_PATH)?;
    let note = trimmed(&body, "note", MAX_TEXT)?;
    let agent = trimmed(&body, "agent", MAX_NAME)?;
    let source = parse_source(body.get("source"))?;

    let inbox_path = a.paths.inbox_dir.join(&inbox);
    let files = match fs::symlink_metadata(&inbox_path) {
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => {
            return Err(invalid(format!("inbox 폴더를 찾지 못했어요: {inbox}")));
        }
        Err(e) => return Err(HttpError::new(500, "internal", format!("inbox 폴더를 읽지 못했어요: {e}"))),
        Ok(meta) if meta.file_type().is_symlink() || !meta.is_dir() => {
            return Err(invalid(format!("inbox 항목이 폴더가 아니에요: {inbox}")));
        }
        Ok(_) => match scan_folder(&inbox_path) {
            Ok(files) => files,
            Err(ScanError::Invalid(e)) => return Err(e),
            Err(ScanError::Io(e)) if e.kind() == std::io::ErrorKind::NotFound => {
                return Err(invalid(format!("inbox 폴더를 찾지 못했어요: {inbox}")));
            }
            Err(ScanError::Io(e)) => return Err(HttpError::new(500, "internal", format!("inbox 폴더를 읽지 못했어요: {e}"))),
        },
    };
    if files.is_empty() {
        return Err(invalid("폴더가 비어 있어요. 올릴 파일이 없어요."));
    }

    let entry = pick_entry(&files, requested_entry.as_deref().filter(|e| !e.is_empty()))?;
    let kind = kind_for(&entry);
    let apk = if kind == "apk" { apk::read_apk_info(&inbox_path.join(&entry), apk::find_aapt2()).await } else { None };
    let has_form = has_form_markup(&inbox_path, &files);
    let file_count = files.len();

    // Two publishes must not interleave from here until the version row exists.
    let _guard = a.publish_lock.lock().unwrap_or_else(|e| e.into_inner());
    let existing = db::get_artifact_by_slug(&a.store.conn(), &project, &slug)?;
    let number = existing.as_ref().map_or(1, |e| e.latest_version + 1);
    let target = a.paths.version_dir(&project, &slug, number);
    let parent = target.parent().unwrap_or(Path::new("/")).to_path_buf();
    let cleanup = |existing: bool| {
        if !existing {
            remove_if_empty(&parent);
            if let Some(grand) = parent.parent() {
                remove_if_empty(grand);
            }
        }
    };
    let moved = (|| -> std::io::Result<()> {
        fs::create_dir_all(&parent)?;
        // A folder without a version row is left over from a crash. It must not block this publish.
        if let Some(stale) = move_to_trash(&a.paths, &target, &format!("stale-{project}-{slug}-v{number}"))? {
            log(&format!("publish moved stale folder {project}/{slug}/v{number} to trash"));
            remove_later(stale);
        }
        fs::rename(&inbox_path, &target)
    })();
    if let Err(e) = moved {
        cleanup(existing.is_some());
        return Err(HttpError::new(500, "internal", format!("파일을 버전 폴더로 옮기지 못했어요: {e}")));
    }

    let input = NewVersion {
        project: project.clone(),
        slug: slug.clone(),
        title,
        description,
        kind: kind.to_string(),
        number,
        entry,
        note,
        agent: agent.clone(),
        source,
        apk,
        has_form,
        files,
    };
    let registered = match a.store.add_version(&input, &iso_now()) {
        Ok(r) => r,
        Err(err) => {
            // Put the folder back so that no version folder exists without a row.
            match fs::rename(&target, &inbox_path) {
                Ok(()) => cleanup(existing.is_some()),
                Err(undo) => log(&format!("error publish undo {project}/{slug}/v{number}: {undo}")),
            }
            return Err(HttpError::new(500, "internal", format!("버전을 등록하지 못했어요: {}", sqlite_message(&err))));
        }
    };
    drop(_guard);

    let record = artifact_or_404(a, &registered.0)?;
    log(&format!(
        "publish {project}/{slug} v{number} id={} kind={kind} files={file_count} bytes={}{}{}",
        record.id,
        record.latest.total_size,
        if has_form { " form" } else { "" },
        agent.as_ref().map(|a| format!(" agent={a}")).unwrap_or_default(),
    ));
    let cursor = db::event_cursor(&a.store.conn())?;
    Ok(json_response(&json!({
        "artifact": summarize(&record, &req.info.origins),
        "version": record.latest,
        "created": registered.1,
        "url": format!("{}/a/{}", a.config.public_origins().app_origin, record.id),
        "cursor": cursor,
    })))
}

/// The text of a SQLite error without rusqlite's wrapper.
fn sqlite_message(err: &rusqlite::Error) -> String {
    match err {
        rusqlite::Error::SqliteFailure(_, Some(message)) => message.clone(),
        rusqlite::Error::InvalidParameterName(message) => message.clone(),
        other => other.to_string(),
    }
}

fn patch_artifact(a: &Artifacts, req: &Req, id: &str) -> HttpResult {
    let record = artifact_or_404(a, id)?;
    let body = read_json(&req.body)?;
    let mut fields: Vec<&str> = Vec::new();
    let title = if body.contains_key("title") {
        fields.push("title");
        Some(required_string(&body, "title", MAX_TITLE)?)
    } else {
        None
    };
    let description = if body.contains_key("description") {
        fields.push("description");
        Some(trimmed(&body, "description", MAX_TEXT)?)
    } else {
        None
    };
    let archived = match body.get("archived") {
        None => None,
        Some(Value::Bool(b)) => {
            fields.push("archived");
            Some(*b)
        }
        Some(_) => return Err(invalid("archived 값은 true 또는 false여야 해요.")),
    };
    if fields.is_empty() {
        return Err(invalid("바꿀 값이 없어요. title, description, archived 중 하나를 보내요."));
    }
    a.store.update_artifact(&record.id, title.as_deref(), description.as_ref().map(|d| d.as_deref()), archived)?;
    log(&format!("artifact update id={} fields={}", record.id, fields.join(",")));
    let record = artifact_or_404(a, &record.id)?;
    Ok(json_response(&summarize(&record, &req.info.origins)))
}

fn delete_artifact(a: &Artifacts, id: &str) -> HttpResult {
    let record = artifact_or_404(a, id)?;
    let folder = a.paths.artifact_dir(&record.project, &record.slug);
    let trashed = move_to_trash(&a.paths, &folder, &record.id)
        .map_err(|e| HttpError::new(500, "internal", format!("아티팩트 폴더를 옮기지 못했어요: {e}")))?;
    if let Err(err) = a.store.delete_artifact(&record.id) {
        if let Some(t) = &trashed
            && let Err(undo) = fs::rename(t, &folder)
        {
            log(&format!("error delete undo id={}: {undo}", record.id));
        }
        return Err(HttpError::new(500, "internal", format!("아티팩트를 지우지 못했어요: {}", sqlite_message(&err))));
    }
    if let Some(t) = trashed {
        remove_later(t);
    }
    if let Some(parent) = folder.parent() {
        remove_if_empty(parent);
    }
    log(&format!("artifact delete id={} {}/{}", record.id, record.project, record.slug));
    Ok(no_content())
}

fn create_comment(a: &Artifacts, req: &Req, id: &str) -> HttpResult {
    let record = artifact_or_404(a, id)?;
    let body = read_json(&req.body)?;
    let text = required_string(&body, "body", MAX_BODY)?;

    let mut version = record.latest_version;
    if let Some(value) = given(&body, "version") {
        match integer(value) {
            Some(v) if v >= 1.0 && v <= record.latest_version as f64 => version = v as i64,
            _ => return Err(invalid(format!("version 값은 1에서 {} 사이의 정수여야 해요.", record.latest_version))),
        }
    }

    let mut parent_id = None;
    if let Some(value) = given(&body, "parentId") {
        let parent = match integer(value) {
            Some(v) if v.abs() <= MAX_SAFE_INTEGER as f64 => db::get_comment(&a.store.conn(), v as i64)?,
            _ => None,
        };
        match parent {
            Some(p) if p.artifact_id == record.id => {
                // Replies never nest. A reply to a reply joins the same thread.
                parent_id = Some(p.parent_id.unwrap_or(p.id));
            }
            _ => return Err(invalid("parentId가 가리키는 댓글이 이 아티팩트에 없어요.")),
        }
    }

    let default_kind = if client_of(req) == Some("cli") { "agent" } else { "user" };
    let author_kind = one_of(optional_string(&body, "authorKind", 10)?, &["user", "agent"], "authorKind", default_kind)?;
    let author_name = trimmed(&body, "authorName", MAX_NAME)?
        .unwrap_or_else(|| if author_kind == "user" { "나".into() } else { "agent".into() });
    let anchor = if parent_id.is_none() { parse_anchor(body.get("anchor"))? } else { None };

    let new_id = a.store.add_comment(
        &NewComment {
            artifact_id: record.id.clone(),
            version,
            parent_id,
            author_kind: author_kind.clone(),
            author_name,
            body: text,
            anchor,
        },
        &iso_now(),
    )?;
    log(&format!(
        "comment create id={new_id} artifact={} v{version} by={author_kind}{}",
        record.id,
        parent_id.map(|p| format!(" reply_to={p}")).unwrap_or_default()
    ));
    a.bus.notify();
    let thread = db::get_thread(&a.store.conn(), new_id)?.ok_or_else(comment_missing)?;
    Ok(json_response(&thread))
}

fn patch_comment(a: &Artifacts, req: &Req, id: i64) -> HttpResult {
    let body = read_json(&req.body)?;
    let text = if body.contains_key("body") { Some(required_string(&body, "body", MAX_BODY)?) } else { None };
    let status = match body.get("status") {
        None => None,
        Some(Value::String(s)) if s == "open" || s == "resolved" => Some(s.clone()),
        Some(_) => return Err(invalid("status 값은 open 또는 resolved여야 해요.")),
    };
    if text.is_none() && status.is_none() {
        return Err(invalid("바꿀 값이 없어요. body 또는 status를 보내요."));
    }
    let thread = db::get_thread(&a.store.conn(), id)?.ok_or_else(comment_missing)?;
    let root = thread.comment.id;
    a.store.update_comment(id, text.as_deref(), status.as_deref().map(|s| (root, s)), &iso_now(), actor_of(req))?;
    if status.is_some() {
        a.bus.notify();
    }
    log(&format!(
        "comment update id={id}{}{}",
        status.as_ref().map(|s| format!(" thread={root} status={s}")).unwrap_or_default(),
        if text.is_some() { " body" } else { "" }
    ));
    let thread = db::get_thread(&a.store.conn(), id)?.ok_or_else(comment_missing)?;
    Ok(json_response(&thread))
}

fn list_submissions(a: &Artifacts, req: &Req, id: &str) -> HttpResult {
    let record = artifact_or_404(a, id)?;
    let q = req.query.as_deref();
    let version = match query_param(q, "version") {
        Some(v) if v == "latest" => Some(record.latest_version),
        Some(v) if !v.is_empty() => {
            if v.len() > 9 || !v.bytes().all(|b| b.is_ascii_digit()) {
                return Err(invalid("version 값은 숫자 또는 latest여야 해요."));
            }
            Some(v.parse().unwrap_or(0))
        }
        _ => None,
    };
    let after = match query_param(q, "after").filter(|v| !v.is_empty()) {
        None => None,
        Some(v) => Some(parse_id(&v).ok_or_else(|| invalid("after 값은 숫자여야 해요."))?),
    };
    let latest_only = one_of(query_param(q, "latest"), &["0", "1"], "latest", "0")? == "1";
    let filter = SubmissionFilter { version, form: query_param(q, "form").filter(|s| !s.is_empty()), after, latest_only };
    Ok(json_response(&db::list_submissions(&a.store.conn(), &record.id, &filter)?))
}

fn create_submission(a: &Artifacts, req: &Req, id: &str) -> HttpResult {
    let record = artifact_or_404(a, id)?;
    let body = read_json(&req.body)?;

    let mut version = record.latest_version;
    if let Some(value) = given(&body, "version") {
        let exists = match integer(value) {
            Some(v) if v.abs() < 1e15 => db::get_version(&a.store.conn(), &record.id, v as i64)?.is_some().then_some(v as i64),
            _ => None,
        };
        match exists {
            Some(v) => version = v,
            None => return Err(invalid(format!("version 값은 1에서 {} 사이의 정수여야 해요.", record.latest_version))),
        }
    }
    let form = optional_string(&body, "form", 100)?.filter(|f| !f.is_empty()).unwrap_or_else(|| "default".into());
    if !is_form_name(&form) {
        return Err(invalid("form 이름을 쓸 수 없어요. 영문자, 숫자, 점, 밑줄, 하이픈만 쓰고 64자를 넘지 않게 해요."));
    }
    let path = required_string(&body, "path", MAX_PATH)?;
    if !is_safe_rel_path(&path) || db::find_file(&a.store.conn(), &record.id, version, &path)?.is_none() {
        return Err(invalid("path가 가리키는 파일이 이 버전에 없어요."));
    }
    let answers = parse_answers(body.get("answers"))?;

    let submission = a.store.add_submission(&record.id, version, &form, &path, &answers, &iso_now(), actor_of(req))?;
    log(&format!("submission create id={} artifact={} v{version} form={form}", submission.id, record.id));
    a.bus.notify();
    Ok(json_response(&submission))
}

/// Events after a position, oldest first. With `wait`, an empty answer is held
/// back until an event comes or the time is over.
async fn events(a: &Artifacts, req: &Req) -> HttpResult {
    let q = req.query.as_deref();
    let types = match query_param(q, "types").filter(|t| !t.is_empty()) {
        None => None,
        Some(text) => {
            let mut list = Vec::new();
            for name in text.split(',') {
                let name = js_trim(name);
                if !EVENT_TYPES.contains(&name) {
                    return Err(invalid(format!("types 값을 쓸 수 없어요. 쓸 수 있는 값: {}", EVENT_TYPES.join(", "))));
                }
                list.push(name.to_string());
            }
            Some(list)
        }
    };
    let actor = one_of(query_param(q, "actor"), &["user", "agent", "all"], "actor", "all")?;
    let wait_seconds = query_int(req, "wait", MAX_EVENT_WAIT_SECONDS)?.unwrap_or(0);
    let limit = query_int(req, "limit", MAX_EVENT_LIMIT)?.unwrap_or(DEFAULT_EVENT_LIMIT);
    if limit < 1 {
        return Err(invalid(format!("limit 값은 1에서 {MAX_EVENT_LIMIT} 사이의 정수여야 해요.")));
    }
    // Without `after` the request reads from now on.
    let mut after = match query_int(req, "after", MAX_SAFE_INTEGER)? {
        Some(v) => v as i64,
        None => db::event_cursor(&a.store.conn())?,
    };
    let mut filter = EventFilter {
        after,
        project: query_param(q, "project").filter(|s| !s.is_empty()),
        artifact: query_param(q, "artifact").filter(|s| !s.is_empty()),
        types,
        actor: (actor != "all").then_some(actor),
        limit: limit as i64,
    };

    let deadline = tokio::time::Instant::now() + std::time::Duration::from_secs(wait_seconds);
    let mut wake = a.bus.subscribe();
    loop {
        // Take the wake-up mark before the reads, so that an event that comes
        // after the reads always ends the wait below.
        wake.borrow_and_update();
        filter.after = after;
        let (cursor, found) = {
            let conn = a.store.conn();
            let position = db::event_cursor(&conn)?;
            let rows = db::list_events(&conn, &filter)?;
            // A full page can have more rows behind it. Then the next request reads on from its last row.
            let cursor = match rows.last() {
                Some(last) if rows.len() as i64 == filter.limit => last.id,
                _ => after.max(position),
            };
            (cursor, build_events(&conn, &rows, &req.info.origins)?)
        };
        let now = tokio::time::Instant::now();
        if !found.is_empty() || now >= deadline {
            return Ok(json_response(&json!({ "events": found, "cursor": cursor })));
        }
        after = cursor;
        let _ = tokio::time::timeout(deadline - now, wake.changed()).await;
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn name_patterns() {
        for ok in ["a", "demo", "a.b_c-d", "0x", &"x".repeat(64)] {
            assert!(is_slug(ok), "{ok}");
        }
        for bad in ["", "Upper", "../x", "a/b", "-start", ".x", &"x".repeat(65), "한글"] {
            assert!(!is_slug(bad), "{bad}");
        }
        assert!(is_form_name("Choice_1"));
        assert!(!is_form_name("_x"));
    }

    #[test]
    fn anchors_keep_known_fields_in_order() {
        let input: Value = serde_json::from_str(
            r##"{"type":"html","path":"index.html","selector":"#a","relX":0.5,"relY":1.0,"text":"","element":"div","viewportWidth":390,"extra":1}"##,
        )
        .unwrap();
        let anchor = parse_anchor(Some(&input)).unwrap().unwrap();
        assert_eq!(
            anchor.to_string(),
            r##"{"type":"html","path":"index.html","selector":"#a","relX":0.5,"relY":1,"text":"","element":"div","viewportWidth":390}"##
        );
        let bad: Value = serde_json::from_str(r#"{"type":"markdown","path":"a.md","lineStart":2,"lineEnd":1,"quote":""}"#).unwrap();
        assert!(parse_anchor(Some(&bad)).is_err());
        let bad: Value = serde_json::from_str(r#"{"type":"pdf","path":"a.pdf","page":1.5,"x":0,"y":0}"#).unwrap();
        assert!(parse_anchor(Some(&bad)).is_err());
    }

    #[test]
    fn answers_follow_javascript_key_order() {
        let input: Value = serde_json::from_str(r#"{"b":"x","2":null,"1":["a","b"]}"#).unwrap();
        assert_eq!(parse_answers(Some(&input)).unwrap().to_string(), r#"{"1":["a","b"],"2":null,"b":"x"}"#);
        let bad: Value = serde_json::from_str(r#"{"a":1}"#).unwrap();
        assert!(parse_answers(Some(&bad)).is_err());
        assert!(parse_answers(Some(&Value::Array(vec![]))).is_err());
    }
}
