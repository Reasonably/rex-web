//! The SQLite store. Same schema, same migrations, and same queries as the
//! Bun server, so one data folder works with both.

use std::sync::{Mutex, MutexGuard};

use rusqlite::{Connection, OptionalExtension, Row, params, params_from_iter, types::Value as Sql};
use serde::Serialize;
use serde_json::Value;

use super::{storage::{ScannedFile, nfc}, text::js_value};

const ID_ALPHABET: &[u8] = b"abcdefghjkmnpqrstuvwxyz23456789";

/// Each entry moves the schema one version up. Never edit an entry that has
/// shipped. Copied byte for byte from the Bun server's db.ts.
const MIGRATIONS: &[&str] = &[
    r#"
  CREATE TABLE artifact (
    id TEXT PRIMARY KEY,
    project TEXT NOT NULL,
    slug TEXT NOT NULL,
    title TEXT NOT NULL,
    description TEXT,
    kind TEXT NOT NULL,
    latest_version INTEGER NOT NULL,
    seen_version INTEGER NOT NULL DEFAULT 0,
    archived INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    UNIQUE (project, slug)
  );
  CREATE INDEX artifact_updated ON artifact (updated_at);

  CREATE TABLE version (
    artifact_id TEXT NOT NULL REFERENCES artifact (id) ON DELETE CASCADE,
    number INTEGER NOT NULL,
    kind TEXT NOT NULL,
    entry TEXT NOT NULL,
    note TEXT,
    agent TEXT,
    source TEXT NOT NULL DEFAULT '{}',
    file_count INTEGER NOT NULL,
    total_size INTEGER NOT NULL,
    apk TEXT,
    created_at TEXT NOT NULL,
    PRIMARY KEY (artifact_id, number)
  );

  CREATE TABLE file (
    artifact_id TEXT NOT NULL,
    version INTEGER NOT NULL,
    path TEXT NOT NULL,
    size INTEGER NOT NULL,
    mime TEXT NOT NULL,
    PRIMARY KEY (artifact_id, version, path),
    FOREIGN KEY (artifact_id, version) REFERENCES version (artifact_id, number) ON DELETE CASCADE
  );

  CREATE TABLE comment (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    artifact_id TEXT NOT NULL REFERENCES artifact (id) ON DELETE CASCADE,
    version INTEGER NOT NULL,
    parent_id INTEGER REFERENCES comment (id) ON DELETE CASCADE,
    author_kind TEXT NOT NULL,
    author_name TEXT NOT NULL,
    body TEXT NOT NULL,
    anchor TEXT,
    status TEXT NOT NULL DEFAULT 'open',
    created_at TEXT NOT NULL,
    resolved_at TEXT
  );
  CREATE INDEX comment_artifact ON comment (artifact_id, parent_id);
  CREATE INDEX comment_parent ON comment (parent_id);
  "#,
    r#"
  ALTER TABLE version ADD COLUMN has_form INTEGER NOT NULL DEFAULT 0;

  CREATE TABLE submission (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    artifact_id TEXT NOT NULL REFERENCES artifact (id) ON DELETE CASCADE,
    version INTEGER NOT NULL,
    form TEXT NOT NULL,
    path TEXT NOT NULL,
    answers TEXT NOT NULL,
    created_at TEXT NOT NULL
  );
  CREATE INDEX submission_artifact ON submission (artifact_id, version, form);
  "#,
    r#"
  CREATE TABLE event (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    type TEXT NOT NULL,
    artifact_id TEXT NOT NULL REFERENCES artifact (id) ON DELETE CASCADE,
    actor TEXT NOT NULL,
    comment_id INTEGER REFERENCES comment (id) ON DELETE CASCADE,
    submission_id INTEGER REFERENCES submission (id) ON DELETE CASCADE,
    created_at TEXT NOT NULL
  );
  CREATE INDEX event_artifact ON event (artifact_id, id);
  CREATE INDEX event_comment ON event (comment_id);
  CREATE INDEX event_submission ON event (submission_id);

  INSERT INTO event (type, artifact_id, actor, comment_id, submission_id, created_at)
    SELECT type, artifact_id, actor, comment_id, submission_id, created_at FROM (
      SELECT 'comment' AS type, artifact_id, author_kind AS actor, id AS comment_id, NULL AS submission_id, created_at, 0 AS rank
        FROM comment
      UNION ALL
      SELECT 'submission', artifact_id, 'user', NULL, id, created_at, 1 FROM submission
    ) ORDER BY created_at, rank, comment_id, submission_id;
  "#,
];

pub const SCHEMA_VERSION: i64 = MIGRATIONS.len() as i64;

// ---------- Records (JSON shapes of shared/src/index.ts, in the same key order) ----------

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct VersionInfo {
    pub number: i64,
    pub kind: String,
    pub entry: String,
    pub note: Option<String>,
    pub agent: Option<String>,
    pub source: Value,
    pub file_count: i64,
    pub total_size: i64,
    pub apk: Value,
    pub has_form: bool,
    pub created_at: String,
}

impl VersionInfo {
    /// `source.originalPath ?? null`.
    pub fn original_path(&self) -> Value {
        match self.source.get("originalPath") {
            Some(v) if !v.is_null() => v.clone(),
            _ => Value::Null,
        }
    }
}

/// Artifact without request-dependent fields (url).
#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct ArtifactRecord {
    pub id: String,
    pub project: String,
    pub slug: String,
    pub title: String,
    pub description: Option<String>,
    pub kind: String,
    pub latest_version: i64,
    pub latest: VersionInfo,
    pub archived: bool,
    pub unseen: bool,
    pub open_comment_count: i64,
    pub comment_count: i64,
    pub submission_count: i64,
    pub awaiting_answer: bool,
    pub created_at: String,
    pub updated_at: String,
}

#[derive(Serialize, Clone, Debug)]
pub struct FileEntry {
    pub path: String,
    pub size: i64,
    pub mime: String,
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct ProjectSummary {
    pub slug: String,
    pub artifact_count: i64,
    pub open_comment_count: i64,
    pub updated_at: Value,
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct Stats {
    pub artifact_count: i64,
    pub version_count: i64,
    pub total_bytes: i64,
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct Comment {
    pub id: i64,
    pub artifact_id: String,
    pub version: i64,
    pub parent_id: Option<i64>,
    pub author_kind: String,
    pub author_name: String,
    pub body: String,
    pub anchor: Value,
    pub status: String,
    pub created_at: String,
    pub resolved_at: Option<String>,
}

#[derive(Serialize, Clone, Debug)]
pub struct Thread {
    #[serde(flatten)]
    pub comment: Comment,
    pub number: i64,
    pub replies: Vec<Comment>,
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct Submission {
    pub id: i64,
    pub artifact_id: String,
    pub version: i64,
    pub form: String,
    pub path: String,
    pub answers: Value,
    pub created_at: String,
}

#[derive(Clone, Debug)]
pub struct EventRow {
    pub id: i64,
    pub kind: String,
    pub artifact_id: String,
    pub actor: String,
    pub comment_id: Option<i64>,
    pub submission_id: Option<i64>,
    pub created_at: String,
}

#[derive(Default)]
pub struct ArtifactFilter {
    pub project: Option<String>,
    pub kind: Option<String>,
    /// "0", "1", or "all".
    pub archived: String,
    pub q: Option<String>,
}

pub struct ThreadFilter {
    pub project: Option<String>,
    /// Artifact id or slug.
    pub artifact: Option<String>,
    /// "open", "resolved", or "all".
    pub status: String,
}

pub struct NewVersion {
    pub project: String,
    pub slug: String,
    pub title: String,
    pub description: Option<String>,
    pub kind: String,
    pub number: i64,
    pub entry: String,
    pub note: Option<String>,
    pub agent: Option<String>,
    pub source: Value,
    pub apk: Option<Value>,
    pub has_form: bool,
    pub files: Vec<ScannedFile>,
}

#[derive(Default)]
pub struct SubmissionFilter {
    pub version: Option<i64>,
    pub form: Option<String>,
    pub after: Option<i64>,
    pub latest_only: bool,
}

pub struct EventFilter {
    pub after: i64,
    pub project: Option<String>,
    pub artifact: Option<String>,
    pub types: Option<Vec<String>>,
    pub actor: Option<String>,
    pub limit: i64,
}

pub struct NewComment {
    pub artifact_id: String,
    pub version: i64,
    pub parent_id: Option<i64>,
    pub author_kind: String,
    pub author_name: String,
    pub body: String,
    pub anchor: Option<Value>,
}

fn parse_json(text: Option<String>, fallback: Value) -> Value {
    match text {
        None => fallback,
        Some(t) => serde_json::from_str::<Value>(&t).map(js_value).unwrap_or(fallback),
    }
}

fn to_version(row: &Row) -> rusqlite::Result<VersionInfo> {
    Ok(VersionInfo {
        number: row.get("number")?,
        kind: row.get("kind")?,
        entry: row.get("entry")?,
        note: row.get("note")?,
        agent: row.get("agent")?,
        source: parse_json(row.get("source")?, Value::Object(Default::default())),
        file_count: row.get("file_count")?,
        total_size: row.get("total_size")?,
        apk: parse_json(row.get("apk")?, Value::Null),
        has_form: row.get::<_, i64>("has_form")? != 0,
        created_at: row.get("created_at")?,
    })
}

fn to_comment(row: &Row) -> rusqlite::Result<Comment> {
    Ok(Comment {
        id: row.get("id")?,
        artifact_id: row.get("artifact_id")?,
        version: row.get("version")?,
        parent_id: row.get("parent_id")?,
        author_kind: row.get("author_kind")?,
        author_name: row.get("author_name")?,
        body: row.get("body")?,
        anchor: parse_json(row.get("anchor")?, Value::Null),
        status: row.get("status")?,
        created_at: row.get("created_at")?,
        resolved_at: row.get("resolved_at")?,
    })
}

fn to_submission(row: &Row) -> rusqlite::Result<Submission> {
    Ok(Submission {
        id: row.get("id")?,
        artifact_id: row.get("artifact_id")?,
        version: row.get("version")?,
        form: row.get("form")?,
        path: row.get("path")?,
        answers: parse_json(row.get("answers")?, Value::Object(Default::default())),
        created_at: row.get("created_at")?,
    })
}

const ARTIFACT_SELECT: &str = "
  SELECT a.*,
    (SELECT COUNT(*) FROM comment c WHERE c.artifact_id = a.id AND c.parent_id IS NULL AND c.status = 'open') AS open_count,
    (SELECT COUNT(*) FROM comment c WHERE c.artifact_id = a.id AND c.parent_id IS NULL) AS comment_count,
    (SELECT COUNT(*) FROM submission s WHERE s.artifact_id = a.id AND s.version = a.latest_version) AS submission_count
  FROM artifact a";

/// Pin number: rank of the root among the roots of its artifact, by id.
const ROOT_SELECT: &str = "
  SELECT c.*,
    (SELECT COUNT(*) FROM comment r WHERE r.artifact_id = c.artifact_id AND r.parent_id IS NULL AND r.id <= c.id) AS number
  FROM comment c";

fn escape_like(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    for c in text.chars() {
        if matches!(c, '\\' | '%' | '_') {
            out.push('\\');
        }
        out.push(c);
    }
    out
}

/// Fields of an artifact row before its latest version is attached.
struct ArtifactRow {
    id: String,
    project: String,
    slug: String,
    title: String,
    description: Option<String>,
    kind: String,
    latest_version: i64,
    seen_version: i64,
    archived: i64,
    created_at: String,
    updated_at: String,
    open_count: i64,
    comment_count: i64,
    submission_count: i64,
}

fn artifact_row(row: &Row) -> rusqlite::Result<ArtifactRow> {
    Ok(ArtifactRow {
        id: row.get("id")?,
        project: row.get("project")?,
        slug: row.get("slug")?,
        title: row.get("title")?,
        description: row.get("description")?,
        kind: row.get("kind")?,
        latest_version: row.get("latest_version")?,
        seen_version: row.get("seen_version")?,
        archived: row.get("archived")?,
        created_at: row.get("created_at")?,
        updated_at: row.get("updated_at")?,
        open_count: row.get("open_count")?,
        comment_count: row.get("comment_count")?,
        submission_count: row.get("submission_count")?,
    })
}

fn to_artifact(conn: &Connection, row: ArtifactRow) -> rusqlite::Result<ArtifactRecord> {
    let latest = get_version(conn, &row.id, row.latest_version)?.ok_or_else(|| {
        rusqlite::Error::InvalidParameterName(format!("version row missing for {} v{}", row.id, row.latest_version))
    })?;
    Ok(ArtifactRecord {
        awaiting_answer: latest.has_form && row.submission_count == 0,
        unseen: row.latest_version > row.seen_version,
        latest,
        id: row.id,
        project: row.project,
        slug: row.slug,
        title: row.title,
        description: row.description,
        kind: row.kind,
        latest_version: row.latest_version,
        archived: row.archived != 0,
        open_comment_count: row.open_count,
        comment_count: row.comment_count,
        submission_count: row.submission_count,
        created_at: row.created_at,
        updated_at: row.updated_at,
    })
}

// ---------- Queries on a connection ----------

pub fn get_artifact(conn: &Connection, id: &str) -> rusqlite::Result<Option<ArtifactRecord>> {
    let row = conn.query_row(&format!("{ARTIFACT_SELECT} WHERE a.id = ?"), [id], artifact_row).optional()?;
    row.map(|r| to_artifact(conn, r)).transpose()
}

pub fn get_artifact_by_slug(conn: &Connection, project: &str, slug: &str) -> rusqlite::Result<Option<ArtifactRecord>> {
    let row = conn
        .query_row(&format!("{ARTIFACT_SELECT} WHERE a.project = ? AND a.slug = ?"), [project, slug], artifact_row)
        .optional()?;
    row.map(|r| to_artifact(conn, r)).transpose()
}

pub fn list_artifacts(conn: &Connection, filter: &ArtifactFilter) -> rusqlite::Result<Vec<ArtifactRecord>> {
    let mut clauses: Vec<&str> = Vec::new();
    let mut args: Vec<Sql> = Vec::new();
    if let Some(p) = &filter.project {
        clauses.push("a.project = ?");
        args.push(Sql::Text(p.clone()));
    }
    if let Some(k) = &filter.kind {
        clauses.push("a.kind = ?");
        args.push(Sql::Text(k.clone()));
    }
    if filter.archived != "all" {
        clauses.push("a.archived = ?");
        args.push(Sql::Integer(if filter.archived == "1" { 1 } else { 0 }));
    }
    if let Some(q) = &filter.q {
        clauses.push("a.title LIKE ? ESCAPE '\\'");
        args.push(Sql::Text(format!("%{}%", escape_like(q))));
    }
    let clause = if clauses.is_empty() { String::new() } else { format!("WHERE {}", clauses.join(" AND ")) };
    let sql = format!("{ARTIFACT_SELECT} {clause} ORDER BY a.updated_at DESC, a.rowid DESC");
    let mut stmt = conn.prepare(&sql)?;
    let rows = stmt.query_map(params_from_iter(args), artifact_row)?.collect::<rusqlite::Result<Vec<_>>>()?;
    rows.into_iter().map(|r| to_artifact(conn, r)).collect()
}

/// Projects with at least one artifact that is not archived.
pub fn list_projects(conn: &Connection) -> rusqlite::Result<Vec<ProjectSummary>> {
    let mut stmt = conn.prepare(
        "SELECT a.project AS slug,
         COUNT(*) AS artifactCount,
         (SELECT COUNT(*) FROM comment c JOIN artifact b ON b.id = c.artifact_id
           WHERE b.project = a.project AND b.archived = 0 AND c.parent_id IS NULL AND c.status = 'open') AS openCommentCount,
         MAX(a.updated_at) AS updatedAt
       FROM artifact a
       WHERE a.archived = 0
       GROUP BY a.project
       ORDER BY updatedAt DESC, a.project",
    )?;
    stmt.query_map([], |row| {
        Ok(ProjectSummary {
            slug: row.get("slug")?,
            artifact_count: row.get("artifactCount")?,
            open_comment_count: row.get("openCommentCount")?,
            updated_at: row.get::<_, Option<String>>("updatedAt")?.map(Value::String).unwrap_or(Value::Null),
        })
    })?
    .collect()
}

pub fn stats(conn: &Connection) -> rusqlite::Result<Stats> {
    conn.query_row(
        "SELECT (SELECT COUNT(*) FROM artifact) AS artifactCount,
         (SELECT COUNT(*) FROM version) AS versionCount,
         (SELECT COALESCE(SUM(total_size), 0) FROM version) AS totalBytes",
        [],
        |row| {
            Ok(Stats {
                artifact_count: row.get(0)?,
                version_count: row.get(1)?,
                total_bytes: row.get(2)?,
            })
        },
    )
}

pub fn get_version(conn: &Connection, artifact_id: &str, number: i64) -> rusqlite::Result<Option<VersionInfo>> {
    conn.query_row("SELECT * FROM version WHERE artifact_id = ? AND number = ?", params![artifact_id, number], to_version)
        .optional()
}

/// Newest first.
pub fn list_versions(conn: &Connection, artifact_id: &str) -> rusqlite::Result<Vec<VersionInfo>> {
    let mut stmt = conn.prepare("SELECT * FROM version WHERE artifact_id = ? ORDER BY number DESC")?;
    stmt.query_map([artifact_id], to_version)?.collect()
}

fn file_entry(row: &Row) -> rusqlite::Result<FileEntry> {
    Ok(FileEntry { path: row.get(0)?, size: row.get(1)?, mime: row.get(2)? })
}

pub fn list_files(conn: &Connection, artifact_id: &str, version: i64) -> rusqlite::Result<Vec<FileEntry>> {
    let mut stmt = conn.prepare("SELECT path, size, mime FROM file WHERE artifact_id = ? AND version = ? ORDER BY path")?;
    stmt.query_map(params![artifact_id, version], file_entry)?.collect()
}

/// Looks a file up by its exact path, then by its Unicode-normalized path.
pub fn find_file(conn: &Connection, artifact_id: &str, version: i64, path: &str) -> rusqlite::Result<Option<FileEntry>> {
    let exact = conn
        .query_row(
            "SELECT path, size, mime FROM file WHERE artifact_id = ? AND version = ? AND path = ?",
            params![artifact_id, version, path],
            file_entry,
        )
        .optional()?;
    if exact.is_some() {
        return Ok(exact);
    }
    let wanted = nfc(path);
    Ok(list_files(conn, artifact_id, version)?.into_iter().find(|f| nfc(&f.path) == wanted))
}

fn new_id(conn: &Connection) -> rusqlite::Result<String> {
    loop {
        let mut id = String::new();
        while id.len() < 8 {
            for byte in random_bytes::<16>() {
                // 248 is the largest multiple of 31 below 256. Higher bytes would skew the choice.
                if byte < 248 && id.len() < 8 {
                    id.push(ID_ALPHABET[(byte as usize) % ID_ALPHABET.len()] as char);
                }
            }
        }
        let taken = conn.query_row("SELECT 1 FROM artifact WHERE id = ?", [&id], |_| Ok(())).optional()?;
        if taken.is_none() {
            return Ok(id);
        }
    }
}

fn random_bytes<const N: usize>() -> [u8; N] {
    use std::io::Read;
    let mut buf = [0u8; N];
    if std::fs::File::open("/dev/urandom").and_then(|mut f| f.read_exact(&mut buf)).is_err() {
        // Not expected on macOS. Fall back to the clock so that ids still differ.
        let mut seed = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_nanos() as u64)
            .unwrap_or(1);
        for b in buf.iter_mut() {
            seed ^= seed << 13;
            seed ^= seed >> 7;
            seed ^= seed << 17;
            *b = seed as u8;
        }
    }
    buf
}

pub fn get_comment(conn: &Connection, id: i64) -> rusqlite::Result<Option<Comment>> {
    conn.query_row("SELECT * FROM comment WHERE id = ?", [id], to_comment).optional()
}

fn root_with_number(row: &Row) -> rusqlite::Result<(Comment, i64)> {
    Ok((to_comment(row)?, row.get::<_, Option<i64>>("number")?.unwrap_or(0)))
}

fn build_threads(roots: Vec<(Comment, i64)>, replies: Vec<Comment>) -> Vec<Thread> {
    let mut by_root: std::collections::HashMap<i64, Vec<Comment>> = std::collections::HashMap::new();
    for reply in replies {
        if let Some(parent) = reply.parent_id {
            by_root.entry(parent).or_default().push(reply);
        }
    }
    roots
        .into_iter()
        .map(|(mut comment, number)| {
            comment.parent_id = None;
            let replies = by_root.remove(&comment.id).unwrap_or_default();
            Thread { comment, number, replies }
        })
        .collect()
}

/// The thread that holds comment `id`. `id` can be a root or a reply.
pub fn get_thread(conn: &Connection, id: i64) -> rusqlite::Result<Option<Thread>> {
    let Some(comment) = get_comment(conn, id)? else { return Ok(None) };
    let root_id = comment.parent_id.unwrap_or(comment.id);
    let Some(root) = conn.query_row(&format!("{ROOT_SELECT} WHERE c.id = ?"), [root_id], root_with_number).optional()?
    else {
        return Ok(None);
    };
    let mut stmt = conn.prepare("SELECT * FROM comment WHERE parent_id = ? ORDER BY id")?;
    let replies = stmt.query_map([root_id], to_comment)?.collect::<rusqlite::Result<Vec<_>>>()?;
    Ok(build_threads(vec![root], replies).into_iter().next())
}

/// Threads of one artifact, oldest root first.
pub fn list_artifact_threads(conn: &Connection, artifact_id: &str, status: &str) -> rusqlite::Result<Vec<Thread>> {
    let roots = if status == "all" {
        let mut stmt = conn.prepare(&format!("{ROOT_SELECT} WHERE c.artifact_id = ? AND c.parent_id IS NULL  ORDER BY c.id"))?;
        stmt.query_map([artifact_id], root_with_number)?.collect::<rusqlite::Result<Vec<_>>>()?
    } else {
        let mut stmt = conn.prepare(&format!(
            "{ROOT_SELECT} WHERE c.artifact_id = ? AND c.parent_id IS NULL AND c.status = ? ORDER BY c.id"
        ))?;
        stmt.query_map([artifact_id, status], root_with_number)?.collect::<rusqlite::Result<Vec<_>>>()?
    };
    let mut stmt = conn.prepare("SELECT * FROM comment WHERE artifact_id = ? AND parent_id IS NOT NULL ORDER BY id")?;
    let replies = stmt.query_map([artifact_id], to_comment)?.collect::<rusqlite::Result<Vec<_>>>()?;
    Ok(build_threads(roots, replies))
}

/// Threads across artifacts, newest root first.
pub fn list_threads(conn: &Connection, filter: &ThreadFilter) -> rusqlite::Result<Vec<Thread>> {
    let mut clauses = vec!["c.parent_id IS NULL"];
    let mut args: Vec<Sql> = Vec::new();
    if let Some(p) = &filter.project {
        clauses.push("a.project = ?");
        args.push(Sql::Text(p.clone()));
    }
    if let Some(a) = &filter.artifact {
        clauses.push("(a.id = ? OR a.slug = ?)");
        args.push(Sql::Text(a.clone()));
        args.push(Sql::Text(a.clone()));
    }
    if filter.status != "all" {
        clauses.push("c.status = ?");
        args.push(Sql::Text(filter.status.clone()));
    }
    let clause = clauses.join(" AND ");
    let mut stmt = conn.prepare(&format!(
        "SELECT c.*,
         (SELECT COUNT(*) FROM comment r WHERE r.artifact_id = c.artifact_id AND r.parent_id IS NULL AND r.id <= c.id) AS number
       FROM comment c JOIN artifact a ON a.id = c.artifact_id
       WHERE {clause} ORDER BY c.id DESC"
    ))?;
    let roots = stmt.query_map(params_from_iter(args.clone()), root_with_number)?.collect::<rusqlite::Result<Vec<_>>>()?;
    let mut stmt = conn.prepare(&format!(
        "SELECT * FROM comment WHERE parent_id IN (
         SELECT c.id FROM comment c JOIN artifact a ON a.id = c.artifact_id WHERE {clause}
       ) ORDER BY id"
    ))?;
    let replies = stmt.query_map(params_from_iter(args), to_comment)?.collect::<rusqlite::Result<Vec<_>>>()?;
    Ok(build_threads(roots, replies))
}

/// Submissions of one artifact, newest first.
pub fn list_submissions(conn: &Connection, artifact_id: &str, filter: &SubmissionFilter) -> rusqlite::Result<Vec<Submission>> {
    let mut clauses = vec!["s.artifact_id = ?"];
    let mut args: Vec<Sql> = vec![Sql::Text(artifact_id.into())];
    if let Some(v) = filter.version {
        clauses.push("s.version = ?");
        args.push(Sql::Integer(v));
    }
    if let Some(f) = &filter.form {
        clauses.push("s.form = ?");
        args.push(Sql::Text(f.clone()));
    }
    if let Some(a) = filter.after {
        clauses.push("s.id > ?");
        args.push(Sql::Integer(a));
    }
    if filter.latest_only {
        clauses.push(
            "s.id = (SELECT MAX(n.id) FROM submission n WHERE n.artifact_id = s.artifact_id AND n.version = s.version AND n.form = s.form)",
        );
    }
    let mut stmt =
        conn.prepare(&format!("SELECT s.* FROM submission s WHERE {} ORDER BY s.id DESC", clauses.join(" AND ")))?;
    stmt.query_map(params_from_iter(args), to_submission)?.collect()
}

pub fn get_submission(conn: &Connection, id: i64) -> rusqlite::Result<Option<Submission>> {
    conn.query_row("SELECT * FROM submission WHERE id = ?", [id], to_submission).optional()
}

fn add_event(
    conn: &Connection,
    kind: &str,
    artifact_id: &str,
    actor: &str,
    comment_id: Option<i64>,
    submission_id: Option<i64>,
    now: &str,
) -> rusqlite::Result<()> {
    conn.execute(
        "INSERT INTO event (type, artifact_id, actor, comment_id, submission_id, created_at) VALUES (?, ?, ?, ?, ?, ?)",
        params![kind, artifact_id, actor, comment_id, submission_id, now],
    )?;
    Ok(())
}

/// Highest event id the log has ever given out. 0 for an empty log. A delete
/// removes event rows, so MAX(id) can go down. This value never does.
pub fn event_cursor(conn: &Connection) -> rusqlite::Result<i64> {
    Ok(conn
        .query_row("SELECT seq FROM sqlite_sequence WHERE name = 'event'", [], |r| r.get::<_, Option<i64>>(0))
        .optional()?
        .flatten()
        .unwrap_or(0))
}

/// Events after a position, oldest first.
pub fn list_events(conn: &Connection, filter: &EventFilter) -> rusqlite::Result<Vec<EventRow>> {
    let mut clauses = vec!["e.id > ?".to_string()];
    let mut args: Vec<Sql> = vec![Sql::Integer(filter.after)];
    if let Some(p) = &filter.project {
        clauses.push("a.project = ?".into());
        args.push(Sql::Text(p.clone()));
    }
    if let Some(a) = &filter.artifact {
        clauses.push("(a.id = ? OR a.slug = ?)".into());
        args.push(Sql::Text(a.clone()));
        args.push(Sql::Text(a.clone()));
    }
    if let Some(types) = filter.types.as_ref().filter(|t| !t.is_empty()) {
        clauses.push(format!("e.type IN ({})", vec!["?"; types.len()].join(", ")));
        args.extend(types.iter().map(|t| Sql::Text(t.clone())));
    }
    if let Some(actor) = &filter.actor {
        clauses.push("e.actor = ?".into());
        args.push(Sql::Text(actor.clone()));
    }
    args.push(Sql::Integer(filter.limit));
    let mut stmt = conn.prepare(&format!(
        "SELECT e.* FROM event e JOIN artifact a ON a.id = e.artifact_id
       WHERE {} ORDER BY e.id LIMIT ?",
        clauses.join(" AND ")
    ))?;
    stmt.query_map(params_from_iter(args), |row| {
        Ok(EventRow {
            id: row.get("id")?,
            kind: row.get("type")?,
            artifact_id: row.get("artifact_id")?,
            actor: row.get("actor")?,
            comment_id: row.get("comment_id")?,
            submission_id: row.get("submission_id")?,
            created_at: row.get("created_at")?,
        })
    })?
    .collect()
}

// ---------- The store ----------

pub struct Store {
    conn: Mutex<Connection>,
}

impl Store {
    pub fn open(file: &std::path::Path) -> Result<Store, String> {
        let conn = Connection::open(file).map_err(|e| e.to_string())?;
        let setup = || -> rusqlite::Result<()> {
            conn.query_row("PRAGMA journal_mode = WAL", [], |_| Ok(()))?;
            conn.execute_batch("PRAGMA synchronous = NORMAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;")
        };
        setup().map_err(|e| e.to_string())?;
        let store = Store { conn: Mutex::new(conn) };
        store.migrate()?;
        Ok(store)
    }

    pub fn conn(&self) -> MutexGuard<'_, Connection> {
        self.conn.lock().unwrap_or_else(|e| e.into_inner())
    }

    pub fn schema_version(conn: &Connection) -> rusqlite::Result<i64> {
        conn.query_row("PRAGMA user_version", [], |r| r.get(0))
    }

    fn migrate(&self) -> Result<(), String> {
        let mut conn = self.conn();
        let current = Self::schema_version(&conn).map_err(|e| e.to_string())?;
        if current > SCHEMA_VERSION {
            return Err(format!("db.sqlite의 스키마 버전({current})이 이 서버({SCHEMA_VERSION})보다 높아요."));
        }
        for version in current..SCHEMA_VERSION {
            let tx = conn.transaction().map_err(|e| e.to_string())?;
            tx.execute_batch(MIGRATIONS[version as usize]).map_err(|e| e.to_string())?;
            tx.execute_batch(&format!("PRAGMA user_version = {}", version + 1)).map_err(|e| e.to_string())?;
            tx.commit().map_err(|e| e.to_string())?;
        }
        Ok(())
    }

    /// Registers a version. Creates the artifact when (project, slug) is new.
    /// One transaction. Returns the artifact id and whether it is new.
    pub fn add_version(&self, input: &NewVersion, now: &str) -> rusqlite::Result<(String, bool)> {
        let mut conn = self.conn();
        let tx = conn.transaction()?;
        let existing: Option<(String, i64)> = tx
            .query_row(
                "SELECT id, latest_version FROM artifact WHERE project = ? AND slug = ?",
                [&input.project, &input.slug],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .optional()?;
        let expected = existing.as_ref().map_or(1, |(_, v)| v + 1);
        if input.number != expected {
            return Err(rusqlite::Error::InvalidParameterName(format!(
                "version number {} does not follow {}",
                input.number,
                expected - 1
            )));
        }
        let id = match &existing {
            Some((id, _)) => {
                // A new version brings an archived artifact back to the feed.
                tx.execute(
                    "UPDATE artifact SET title = ?, kind = ?, latest_version = ?, archived = 0, updated_at = ? WHERE id = ?",
                    params![input.title, input.kind, input.number, now, id],
                )?;
                if let Some(d) = &input.description {
                    tx.execute("UPDATE artifact SET description = ? WHERE id = ?", params![d, id])?;
                }
                id.clone()
            }
            None => {
                let id = new_id(&tx)?;
                tx.execute(
                    "INSERT INTO artifact (id, project, slug, title, description, kind, latest_version, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
                    params![id, input.project, input.slug, input.title, input.description, input.kind, input.number, now, now],
                )?;
                id
            }
        };
        let total_size: i64 = input.files.iter().map(|f| f.size as i64).sum();
        tx.execute(
            "INSERT INTO version (artifact_id, number, kind, entry, note, agent, source, file_count, total_size, apk, has_form, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
            params![
                id,
                input.number,
                input.kind,
                input.entry,
                input.note,
                input.agent,
                input.source.to_string(),
                input.files.len() as i64,
                total_size,
                input.apk.as_ref().map(|a| a.to_string()),
                input.has_form as i64,
                now
            ],
        )?;
        {
            let mut insert = tx.prepare("INSERT INTO file (artifact_id, version, path, size, mime) VALUES (?, ?, ?, ?, ?)")?;
            for file in &input.files {
                insert.execute(params![id, input.number, file.path, file.size as i64, file.mime])?;
            }
        }
        tx.commit()?;
        Ok((id, existing.is_none()))
    }

    pub fn update_artifact(
        &self,
        id: &str,
        title: Option<&str>,
        description: Option<Option<&str>>,
        archived: Option<bool>,
    ) -> rusqlite::Result<()> {
        let mut conn = self.conn();
        let tx = conn.transaction()?;
        if let Some(t) = title {
            tx.execute("UPDATE artifact SET title = ? WHERE id = ?", params![t, id])?;
        }
        if let Some(d) = description {
            tx.execute("UPDATE artifact SET description = ? WHERE id = ?", params![d, id])?;
        }
        if let Some(a) = archived {
            tx.execute("UPDATE artifact SET archived = ? WHERE id = ?", params![a as i64, id])?;
        }
        tx.commit()
    }

    /// Marks `version` as opened by the user. Never lowers the stored value.
    pub fn mark_seen(&self, id: &str, version: i64) -> rusqlite::Result<()> {
        self.conn().execute("UPDATE artifact SET seen_version = MAX(seen_version, ?) WHERE id = ?", params![version, id])?;
        Ok(())
    }

    pub fn delete_artifact(&self, id: &str) -> rusqlite::Result<()> {
        self.conn().execute("DELETE FROM artifact WHERE id = ?", [id])?;
        Ok(())
    }

    /// Inserts a comment. A reply from the user reopens a resolved thread. Returns the new id.
    pub fn add_comment(&self, input: &NewComment, now: &str) -> rusqlite::Result<i64> {
        let mut conn = self.conn();
        let tx = conn.transaction()?;
        let id: i64 = tx.query_row(
            "INSERT INTO comment (artifact_id, version, parent_id, author_kind, author_name, body, anchor, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?) RETURNING id",
            params![
                input.artifact_id,
                input.version,
                input.parent_id,
                input.author_kind,
                input.author_name,
                input.body,
                input.anchor.as_ref().map(|a| a.to_string()),
                now
            ],
            |r| r.get(0),
        )?;
        add_event(&tx, "comment", &input.artifact_id, &input.author_kind, Some(id), None, now)?;
        if let Some(parent) = input.parent_id
            && input.author_kind == "user"
        {
            tx.execute("UPDATE comment SET status = 'open', resolved_at = NULL WHERE id = ? AND status = 'resolved'", [parent])?;
        }
        tx.commit()?;
        Ok(id)
    }

    /// Changes the body of a comment and the status of its thread in one
    /// transaction. A status change records an event.
    pub fn update_comment(
        &self,
        id: i64,
        body: Option<&str>,
        status: Option<(i64, &str)>,
        now: &str,
        actor: &str,
    ) -> rusqlite::Result<()> {
        let mut conn = self.conn();
        let tx = conn.transaction()?;
        if let Some(b) = body {
            tx.execute("UPDATE comment SET body = ? WHERE id = ?", params![b, id])?;
        }
        if let Some((root_id, status)) = status {
            let root: Option<(String, String)> = tx
                .query_row("SELECT artifact_id, status FROM comment WHERE id = ? AND parent_id IS NULL", [root_id], |r| {
                    Ok((r.get(0)?, r.get(1)?))
                })
                .optional()?;
            if let Some((artifact_id, current)) = root
                && current != status
            {
                if status == "resolved" {
                    tx.execute("UPDATE comment SET status = 'resolved', resolved_at = ? WHERE id = ?", params![now, root_id])?;
                } else {
                    tx.execute("UPDATE comment SET status = 'open', resolved_at = NULL WHERE id = ?", [root_id])?;
                }
                let kind = if status == "resolved" { "resolved" } else { "reopened" };
                add_event(&tx, kind, &artifact_id, actor, Some(root_id), None, now)?;
            }
        }
        tx.commit()
    }

    pub fn delete_comment(&self, id: i64) -> rusqlite::Result<()> {
        self.conn().execute("DELETE FROM comment WHERE id = ?", [id])?;
        Ok(())
    }

    pub fn add_submission(
        &self,
        artifact_id: &str,
        version: i64,
        form: &str,
        path: &str,
        answers: &Value,
        now: &str,
        actor: &str,
    ) -> rusqlite::Result<Submission> {
        let mut conn = self.conn();
        let tx = conn.transaction()?;
        let submission = tx.query_row(
            "INSERT INTO submission (artifact_id, version, form, path, answers, created_at)
         VALUES (?, ?, ?, ?, ?, ?) RETURNING *",
            params![artifact_id, version, form, path, answers.to_string(), now],
            to_submission,
        )?;
        add_event(&tx, "submission", artifact_id, actor, None, Some(submission.id), now)?;
        tx.commit()?;
        Ok(submission)
    }

    pub fn delete_submission(&self, id: i64) -> rusqlite::Result<()> {
        self.conn().execute("DELETE FROM submission WHERE id = ?", [id])?;
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp_db(name: &str) -> std::path::PathBuf {
        let dir = std::path::PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .join("target/test-tmp")
            .join(format!("{name}-{}-{}", std::process::id(), super::super::text::now_ms()));
        std::fs::create_dir_all(&dir).unwrap();
        dir.join("db.sqlite")
    }

    #[test]
    fn creates_schema_and_refuses_newer_databases() {
        let file = temp_db("schema");
        {
            let store = Store::open(&file).unwrap();
            let conn = store.conn();
            assert_eq!(Store::schema_version(&conn).unwrap(), SCHEMA_VERSION);
            let mode: String = conn.query_row("PRAGMA journal_mode", [], |r| r.get(0)).unwrap();
            assert_eq!(mode, "wal");
            let fk: i64 = conn.query_row("PRAGMA foreign_keys", [], |r| r.get(0)).unwrap();
            assert_eq!(fk, 1);
            conn.execute_batch(&format!("PRAGMA user_version = {}", SCHEMA_VERSION + 1)).unwrap();
        }
        assert!(Store::open(&file).is_err());
        let _ = std::fs::remove_dir_all(file.parent().unwrap());
    }

    #[test]
    fn migrates_old_comments_and_submissions_to_events() {
        let file = temp_db("migrate");
        {
            let conn = Connection::open(&file).unwrap();
            conn.execute_batch(MIGRATIONS[0]).unwrap();
            conn.execute_batch(MIGRATIONS[1]).unwrap();
            conn.execute_batch(
                "PRAGMA user_version = 2;
                INSERT INTO artifact (id, project, slug, title, kind, latest_version, created_at, updated_at)
                  VALUES ('aaaa2222', 'p', 's', 't', 'html', 1, '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z');
                INSERT INTO version (artifact_id, number, kind, entry, file_count, total_size, created_at)
                  VALUES ('aaaa2222', 1, 'html', 'index.html', 1, 1, '2026-01-01T00:00:00.000Z');
                INSERT INTO comment (artifact_id, version, author_kind, author_name, body, created_at)
                  VALUES ('aaaa2222', 1, 'user', '나', '첫 댓글', '2026-01-02T00:00:00.000Z');
                INSERT INTO submission (artifact_id, version, form, path, answers, created_at)
                  VALUES ('aaaa2222', 1, 'f', 'index.html', '{}', '2026-01-03T00:00:00.000Z');
                INSERT INTO comment (artifact_id, version, parent_id, author_kind, author_name, body, created_at)
                  VALUES ('aaaa2222', 1, 1, 'agent', 'claude', '답글', '2026-01-04T00:00:00.000Z');",
            )
            .unwrap();
        }
        let store = Store::open(&file).unwrap();
        let conn = store.conn();
        let rows = list_events(&conn, &EventFilter { after: 0, project: None, artifact: None, types: None, actor: None, limit: 10 })
            .unwrap();
        let got: Vec<(i64, String, String, Option<i64>, Option<i64>)> =
            rows.into_iter().map(|r| (r.id, r.kind, r.actor, r.comment_id, r.submission_id)).collect();
        assert_eq!(
            got,
            vec![
                (1, "comment".into(), "user".into(), Some(1), None),
                (2, "submission".into(), "user".into(), None, Some(1)),
                (3, "comment".into(), "agent".into(), Some(2), None),
            ]
        );
        assert_eq!(event_cursor(&conn).unwrap(), 3);
        drop(conn);
        drop(store);
        let _ = std::fs::remove_dir_all(file.parent().unwrap());
    }
}
