//! rex-web gateway.
//!
//! Serves the web client and relays its two WebSocket connections
//! (`/api/control`, `/api/data`) to the local Rex server's Unix socket.
//! Browsers cannot talk to Rex directly from another origin, because Rex
//! does not echo the subprotocol for cross-origin requests.
//!
//! The gateway does not change messages. It only drops control requests for
//! methods that Rex itself accepts only on its local socket, so a remote
//! browser gets the same rights as a client that connects over Tailscale.

mod artifacts;

use std::{
    net::SocketAddr,
    path::PathBuf,
    sync::{Arc, OnceLock},
};

use axum::{
    Router,
    extract::{
        State,
        ws::{self, WebSocket, WebSocketUpgrade},
    },
    http::{HeaderMap, StatusCode},
    response::{IntoResponse, Response},
    routing::{get, post},
};
use futures_util::{SinkExt, StreamExt};
use tokio::net::UnixStream;
use tokio_tungstenite::{
    WebSocketStream, client_async,
    tungstenite::{
        self as tg,
        client::IntoClientRequest,
        http::HeaderValue,
        protocol::{CloseFrame as TgCloseFrame, frame::coding::CloseCode},
    },
};
use tower_http::{compression::CompressionLayer, services::ServeDir};
use tracing::{info, warn};

const CONTROL_PROTOCOL: &str = "rex.control.v1";
const DATA_PROTOCOL: &str = "rex.data.terminal.v1";
/// The screen helper (rexweb-screen) speaks this. See screen/src/main.rs.
const SCREEN_PROTOCOL: &str = "rexweb.screen.v1";

/// Methods that Rex accepts only over its local Unix socket. Over Tailscale
/// they fail with 403, so the gateway refuses them too.
const LOCAL_ONLY_PREFIXES: &[&str] = &[
    "server.apple.",
    "server.tailscale.",
    "pairing.",
];
const MAX_UPLOAD_BYTES: usize = 500 * 1024 * 1024;

const LOCAL_ONLY_METHODS: &[&str] = &["server.config_reload", "server.stop"];

struct Config {
    rex_socket: PathBuf,
    /// The screen helper's socket, for the remote screen page.
    screen_socket: PathBuf,
    /// Where uploaded files go. The web page puts the saved path into the
    /// input line, so the user can hand the file to an agent.
    upload_dir: PathBuf,
    /// Tailscale logins that may connect. Empty means: refuse every request
    /// that has no `Tailscale-User-Login` header unless `dev` is set.
    allow_logins: Vec<String>,
    /// Lets requests without the Tailscale header in, for local testing.
    dev: bool,
    /// The artifact server, when REXWEB_ARTIFACTS_DATA is set. Empty until it
    /// has started.
    artifacts: Option<Arc<OnceLock<Arc<artifacts::Artifacts>>>>,
}

#[tokio::main]
async fn main() {
    tracing_subscriber::fmt()
        .with_env_filter(
            tracing_subscriber::EnvFilter::try_from_default_env()
                .unwrap_or_else(|_| "info".into()),
        )
        // No color codes when the log goes to a file (the LaunchAgent).
        .with_ansi(std::io::IsTerminal::is_terminal(&std::io::stdout()))
        .init();

    let home = PathBuf::from(std::env::var("HOME").expect("HOME is not set"));
    let rex_socket = std::env::var("REXWEB_REX_SOCKET")
        .map(PathBuf::from)
        .unwrap_or_else(|_| home.join("Library/Application Support/rex/server.sock"));
    let screen_socket = std::env::var("REXWEB_SCREEN_SOCKET")
        .map(PathBuf::from)
        .unwrap_or_else(|_| home.join(".local/state/rex-web/screen.sock"));
    let upload_dir = std::env::var("REXWEB_UPLOAD_DIR")
        .map(PathBuf::from)
        .unwrap_or_else(|_| home.join("Library/Application Support/rex-web/uploads"));
    let allow_logins: Vec<String> = std::env::var("REXWEB_ALLOW_LOGINS")
        .unwrap_or_default()
        .split(',')
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .collect();
    let dev = std::env::var("REXWEB_DEV").is_ok_and(|v| v == "1");
    let web_dir = std::env::var("REXWEB_WEB_DIR").unwrap_or_else(|_| "web".into());
    let addr: SocketAddr = std::env::var("REXWEB_LISTEN")
        .unwrap_or_else(|_| "127.0.0.1:8802".into())
        .parse()
        .expect("REXWEB_LISTEN must be host:port");

    if allow_logins.is_empty() && !dev {
        warn!("REXWEB_ALLOW_LOGINS is empty and REXWEB_DEV is not 1: every request will be refused");
    }

    let artifacts = match artifacts::Config::from_env(&allow_logins) {
        Ok(Some(c)) => Some(artifacts::launch(c)),
        Ok(None) => None,
        Err(e) => {
            tracing::error!("{e}");
            std::process::exit(1);
        }
    };

    let config = Arc::new(Config { rex_socket, screen_socket, upload_dir, allow_logins, dev, artifacts });
    let app = Router::new()
        .route("/api/artifacts", get(artifact_list))
        .route("/api/control", get(control))
        .route("/api/data", get(data))
        .route("/api/screen", get(screen))
        .route(
            "/api/upload",
            post(upload).layer(axum::extract::DefaultBodyLimit::max(MAX_UPLOAD_BYTES)),
        )
        // The page files are about 1.3 MB; compressed they are about a third.
        .fallback_service(
            Router::new()
                .fallback_service(ServeDir::new(web_dir))
                .layer(axum::middleware::from_fn(cache_headers))
                .layer(CompressionLayer::new()),
        )
        .layer(axum::middleware::from_fn(check_origin))
        .layer(axum::middleware::from_fn_with_state(config.clone(), check_login))
        .with_state(config);

    let listener = tokio::net::TcpListener::bind(addr).await.expect("bind failed");
    info!("listening on http://{addr}");
    axum::serve(listener, app).await.expect("server failed");
}

/// Lets a request in only when `tailscale serve` says it comes from an
/// allowed login. `tailscale serve` sets this header and removes any copy the
/// client sent, so a browser cannot fake it.
async fn check_login(
    State(config): State<Arc<Config>>,
    req: axum::extract::Request,
    next: axum::middleware::Next,
) -> Response {
    let login = req
        .headers()
        .get("Tailscale-User-Login")
        .and_then(|v| v.to_str().ok())
        .map(str::to_string);
    let allowed = match &login {
        Some(l) => config.allow_logins.iter().any(|a| a == l),
        None => config.dev,
    };
    if !allowed {
        warn!(login = ?login, path = %req.uri().path(), "refused");
        return (StatusCode::FORBIDDEN, "forbidden\n").into_response();
    }
    next.run(req).await
}

/// Read-only list of artifacts for the page's drawer: the same JSON as the
/// artifact API's GET /api/artifacts, with the public origins in the URLs.
async fn artifact_list(State(config): State<Arc<Config>>, uri: axum::http::Uri) -> Response {
    match &config.artifacts {
        None => (StatusCode::NOT_FOUND, "artifacts are not enabled\n").into_response(),
        Some(cell) => match cell.get() {
            Some(a) => artifacts::public_list(a, uri.query()),
            None => (StatusCode::SERVICE_UNAVAILABLE, "artifacts are starting\n").into_response(),
        },
    }
}

/// Refuses a cross-site request: a WebSocket upgrade or a request that is not
/// GET or HEAD whose Origin header is present but is not the request's own
/// origin. Tailscale Serve keeps the Host header, so the own origin is
/// https://<Host> for forwarded requests and http://<Host> for local ones.
/// "null" counts as foreign. A request without Origin (CLI, curl) passes.
async fn check_origin(req: axum::extract::Request, next: axum::middleware::Next) -> Response {
    if !origin_allowed(req.method(), req.headers()) {
        warn!(origin = ?req.headers().get("Origin"), path = %req.uri().path(), "refused cross-origin request");
        return (StatusCode::FORBIDDEN, "forbidden origin\n").into_response();
    }
    next.run(req).await
}

fn origin_allowed(method: &axum::http::Method, headers: &HeaderMap) -> bool {
    let upgrade = headers
        .get("Upgrade")
        .and_then(|v| v.to_str().ok())
        .is_some_and(|v| v.eq_ignore_ascii_case("websocket"));
    let write = method != axum::http::Method::GET && method != axum::http::Method::HEAD;
    if !upgrade && !write {
        return true;
    }
    let Some(origin) = headers.get("Origin") else { return true };
    let Some(host) = headers.get("Host").and_then(|v| v.to_str().ok()) else { return false };
    let forwarded = headers.contains_key("X-Forwarded-For") || headers.contains_key("Tailscale-User-Login");
    let scheme = if forwarded { "https" } else { "http" };
    origin.to_str().is_ok_and(|o| o.eq_ignore_ascii_case(&format!("{scheme}://{host}")))
}

async fn control(
    State(config): State<Arc<Config>>,
    headers: HeaderMap,
    upgrade: WebSocketUpgrade,
) -> Response {
    let socket = config.rex_socket.clone();
    upgrade_and_relay(socket, headers, upgrade, "/api/control", CONTROL_PROTOCOL).await
}

async fn data(
    State(config): State<Arc<Config>>,
    headers: HeaderMap,
    upgrade: WebSocketUpgrade,
) -> Response {
    let socket = config.rex_socket.clone();
    upgrade_and_relay(socket, headers, upgrade, "/api/data", DATA_PROTOCOL).await
}

/// The remote screen: video from the Mac, mouse and keys back to it.
async fn screen(
    State(config): State<Arc<Config>>,
    headers: HeaderMap,
    upgrade: WebSocketUpgrade,
) -> Response {
    let socket = config.screen_socket.clone();
    upgrade_and_relay(socket, headers, upgrade, "/api/screen", SCREEN_PROTOCOL).await
}

async fn upgrade_and_relay(
    socket: PathBuf,
    headers: HeaderMap,
    upgrade: WebSocketUpgrade,
    path: &'static str,
    protocol: &'static str,
) -> Response {
    if !requested_protocol(&headers, protocol) {
        return (StatusCode::BAD_REQUEST, format!("subprotocol {protocol} required\n")).into_response();
    }
    // Connect to Rex before accepting the browser, so a dead Rex server shows
    // up as an HTTP error instead of a socket that closes at once.
    let upstream = match connect_rex(&socket, path, protocol).await {
        Ok(ws) => ws,
        Err(e) => {
            warn!(error = %e, path, "cannot reach upstream");
            return (StatusCode::BAD_GATEWAY, "cannot reach the server behind the gateway\n").into_response();
        }
    };
    let filter = path == "/api/control";
    upgrade
        .protocols([protocol])
        .on_upgrade(move |browser| relay(browser, upstream, filter))
}

fn requested_protocol(headers: &HeaderMap, protocol: &str) -> bool {
    headers
        .get_all("Sec-WebSocket-Protocol")
        .iter()
        .filter_map(|v| v.to_str().ok())
        .flat_map(|v| v.split(','))
        .any(|p| p.trim() == protocol)
}

async fn connect_rex(
    socket: &PathBuf,
    path: &str,
    protocol: &'static str,
) -> Result<WebSocketStream<UnixStream>, Box<dyn std::error::Error + Send + Sync>> {
    let stream = UnixStream::connect(socket).await?;
    let mut request = format!("ws://localhost{path}").into_client_request()?;
    request
        .headers_mut()
        .insert("Sec-WebSocket-Protocol", HeaderValue::from_static(protocol));
    let (ws, _) = client_async(request, stream).await?;
    Ok(ws)
}

async fn relay(browser: WebSocket, upstream: WebSocketStream<UnixStream>, filter: bool) {
    let (mut b_tx, mut b_rx) = browser.split();
    let (mut u_tx, mut u_rx) = upstream.split();
    // Refusals for blocked methods go back to the browser through this channel,
    // because the browser sink belongs to the other direction's task.
    let (refuse_tx, mut refuse_rx) = tokio::sync::mpsc::unbounded_channel::<String>();

    let to_rex = async {
        while let Some(Ok(msg)) = b_rx.next().await {
            let out = match msg {
                ws::Message::Text(t) => {
                    if filter {
                        if let Some(refusal) = refusal_for(t.as_str()) {
                            let _ = refuse_tx.send(refusal);
                            continue;
                        }
                    }
                    tg::Message::Text(t.as_str().into())
                }
                ws::Message::Binary(b) => tg::Message::Binary(b),
                ws::Message::Close(frame) => {
                    let frame = frame.map(|f| TgCloseFrame {
                        code: CloseCode::from(f.code),
                        reason: f.reason.as_str().into(),
                    });
                    let _ = u_tx.send(tg::Message::Close(frame)).await;
                    break;
                }
                // Each side answers its own pings.
                ws::Message::Ping(_) | ws::Message::Pong(_) => continue,
            };
            if u_tx.send(out).await.is_err() {
                break;
            }
        }
        let _ = u_tx.close().await;
    };

    let to_browser = async {
        loop {
            let out = tokio::select! {
                refusal = refuse_rx.recv() => match refusal {
                    Some(r) => ws::Message::Text(r.into()),
                    None => continue,
                },
                msg = u_rx.next() => match msg {
                    Some(Ok(tg::Message::Text(t))) => ws::Message::Text(t.as_str().into()),
                    Some(Ok(tg::Message::Binary(b))) => ws::Message::Binary(b),
                    Some(Ok(tg::Message::Close(frame))) => {
                        // Rex puts meaning in close codes (4000, 1013), so pass them on.
                        let frame = frame.map(|f| ws::CloseFrame {
                            code: u16::from(f.code),
                            reason: f.reason.as_str().into(),
                        });
                        let _ = b_tx.send(ws::Message::Close(frame)).await;
                        break;
                    }
                    Some(Ok(_)) => continue,
                    Some(Err(_)) | None => break,
                },
            };
            if b_tx.send(out).await.is_err() {
                break;
            }
        }
        let _ = b_tx.close().await;
    };

    // When one direction ends, give the other a short time to finish the
    // close handshake (for example, to pass Rex's close reply to the
    // browser), then drop it.
    tokio::pin!(to_rex, to_browser);
    let grace = std::time::Duration::from_secs(3);
    tokio::select! {
        _ = &mut to_rex => { let _ = tokio::time::timeout(grace, &mut to_browser).await; }
        _ = &mut to_browser => { let _ = tokio::time::timeout(grace, &mut to_rex).await; }
    }
}

/// Tells the browser how long to keep page files. The vendored libraries
/// change only when we update them, so the phone keeps them for a week. Our
/// own files may change at any time: the browser asks again each time, and
/// gets a short "not modified" answer when nothing changed.
async fn cache_headers(req: axum::extract::Request, next: axum::middleware::Next) -> Response {
    let vendor = req.uri().path().starts_with("/vendor/");
    let mut resp = next.run(req).await;
    let value = if vendor { "public, max-age=604800" } else { "no-cache" };
    resp.headers_mut().insert(axum::http::header::CACHE_CONTROL, HeaderValue::from_static(value));
    resp
}

/// Saves the request body as a file and answers with its absolute path.
/// The file name comes from `?name=`; the saved name gets a time prefix so
/// uploads never overwrite each other.
async fn upload(
    State(config): State<Arc<Config>>,
    axum::extract::Query(query): axum::extract::Query<std::collections::HashMap<String, String>>,
    body: axum::body::Body,
) -> Response {
    let name = safe_file_name(query.get("name").map(String::as_str).unwrap_or("file"));
    let stamp = time_stamp();
    let dir = config.upload_dir.join(&stamp[..8]);
    if let Err(e) = tokio::fs::create_dir_all(&dir).await {
        warn!(error = %e, "cannot create upload dir");
        return (StatusCode::INTERNAL_SERVER_ERROR, "cannot create the upload folder\n").into_response();
    }
    let path = dir.join(format!("{}-{}", &stamp[9..], name));
    match save_body(&path, body).await {
        Ok(bytes) => {
            info!(path = %path.display(), bytes, "uploaded");
            axum::Json(serde_json::json!({ "path": path.display().to_string(), "bytes": bytes })).into_response()
        }
        Err(e) => {
            warn!(error = %e, "upload failed");
            let _ = tokio::fs::remove_file(&path).await;
            (StatusCode::BAD_REQUEST, "upload failed\n").into_response()
        }
    }
}

async fn save_body(path: &std::path::Path, body: axum::body::Body) -> std::io::Result<u64> {
    use tokio::io::AsyncWriteExt;
    let mut file = tokio::fs::File::create(path).await?;
    let mut stream = body.into_data_stream();
    let mut total = 0u64;
    while let Some(chunk) = stream.next().await {
        let chunk = chunk.map_err(std::io::Error::other)?;
        total += chunk.len() as u64;
        file.write_all(&chunk).await?;
    }
    file.flush().await?;
    Ok(total)
}

/// Keeps only the last path part and replaces characters that cause trouble
/// in a shell or a file system.
fn safe_file_name(raw: &str) -> String {
    let base = raw.rsplit(['/', '\\']).next().unwrap_or("");
    let cleaned: String = base
        .chars()
        .map(|c| if c.is_control() || matches!(c, ':' | '"' | '\'' | '`' | '$' | '\\') { '_' } else { c })
        .collect();
    let cleaned = cleaned.trim().trim_start_matches('.').to_string();
    if cleaned.is_empty() { "file".into() } else { cleaned.chars().take(120).collect() }
}

/// Local time as YYYYMMDD-HHMMSS, from the system `date` command to avoid a
/// time zone dependency.
fn time_stamp() -> String {
    std::process::Command::new("date")
        .arg("+%Y%m%d-%H%M%S")
        .output()
        .ok()
        .and_then(|o| String::from_utf8(o.stdout).ok())
        .map(|s| s.trim().to_string())
        .filter(|s| s.len() == 15)
        .unwrap_or_else(|| "00000000-000000".into())
}

/// Returns an error response for a request whose method Rex accepts only
/// locally, or None to let the message through unchanged.
fn refusal_for(text: &str) -> Option<String> {
    let value: serde_json::Value = serde_json::from_str(text).ok()?;
    if value.get("type")?.as_str()? != "request" {
        return None;
    }
    let method = value.get("method")?.as_str()?;
    if !is_local_only(method) {
        return None;
    }
    let id = value.get("id").cloned().unwrap_or(serde_json::Value::Null);
    warn!(method, "blocked local-only method");
    Some(
        serde_json::json!({
            "type": "response",
            "id": id,
            "seq": 0,
            "error": {
                "code": "forbidden",
                "message": format!("the gateway does not pass {method}: Rex accepts it only on its local socket"),
                "status": 403
            }
        })
        .to_string(),
    )
}

fn is_local_only(method: &str) -> bool {
    LOCAL_ONLY_METHODS.contains(&method)
        || LOCAL_ONLY_PREFIXES.iter().any(|p| method.starts_with(p))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn blocks_local_only_methods() {
        let r = refusal_for(r#"{"type":"request","id":"7","method":"server.stop","payload":{}}"#)
            .expect("server.stop must be refused");
        let v: serde_json::Value = serde_json::from_str(&r).unwrap();
        assert_eq!(v["id"], "7");
        assert_eq!(v["error"]["status"], 403);
        assert!(refusal_for(r#"{"type":"request","id":"1","method":"server.tailscale.logout"}"#).is_some());
        assert!(refusal_for(r#"{"type":"request","id":"1","method":"pairing.open"}"#).is_some());
    }

    #[test]
    fn cleans_file_names() {
        assert_eq!(safe_file_name("../../etc/passwd"), "passwd");
        assert_eq!(safe_file_name("a/b/사진 1.jpg"), "사진 1.jpg");
        assert_eq!(safe_file_name(".hidden"), "hidden");
        assert_eq!(safe_file_name("x$(rm).txt"), "x_(rm).txt");
        assert_eq!(safe_file_name(""), "file");
    }

    #[test]
    fn checks_origin_of_upgrades_and_writes() {
        use axum::http::{HeaderValue, Method};
        let h = |pairs: &[(&'static str, &str)]| {
            let mut map = HeaderMap::new();
            for (k, v) in pairs {
                map.insert(*k, HeaderValue::from_str(v).unwrap());
            }
            map
        };
        let ts = [("host", "mac.example.ts.net:8445"), ("tailscale-user-login", "me@example.com")];
        let ws = |origin: &str| {
            let mut v = ts.to_vec();
            v.push(("upgrade", "websocket"));
            v.push(("origin", origin));
            h(&v)
        };
        assert!(origin_allowed(&Method::GET, &ws("https://mac.example.ts.net:8445")));
        assert!(!origin_allowed(&Method::GET, &ws("https://evil.example")));
        assert!(!origin_allowed(&Method::GET, &ws("null")));
        assert!(!origin_allowed(&Method::GET, &ws("http://mac.example.ts.net:8445")));
        // Writes need a matching Origin when one is sent.
        let mut post = ts.to_vec();
        post.push(("origin", "https://mac.example.ts.net:8445"));
        assert!(origin_allowed(&Method::POST, &h(&post)));
        post.pop();
        post.push(("origin", "https://mac.example.ts.net:8446"));
        assert!(!origin_allowed(&Method::POST, &h(&post)));
        // No Origin header: allowed (CLI, curl).
        assert!(origin_allowed(&Method::POST, &h(&ts)));
        // A plain GET is never checked, even with a foreign Origin.
        assert!(origin_allowed(&Method::GET, &h(&[("host", "127.0.0.1:8802"), ("origin", "https://evil.example")])));
        // Local requests use http and the local Host.
        let local = h(&[("host", "127.0.0.1:8802"), ("origin", "http://127.0.0.1:8802"), ("upgrade", "websocket")]);
        assert!(origin_allowed(&Method::GET, &local));
        let local_bad = h(&[("host", "127.0.0.1:8802"), ("origin", "http://localhost:5173")]);
        assert!(!origin_allowed(&Method::POST, &local_bad));
    }

    #[test]
    fn passes_everything_else() {
        assert!(refusal_for(r#"{"type":"request","id":"1","method":"server.status"}"#).is_none());
        assert!(refusal_for(r#"{"type":"request","id":"1","method":"block.event"}"#).is_none());
        assert!(refusal_for(r#"{"type":"hello","api_revision":24}"#).is_none());
        assert!(refusal_for("not json").is_none());
    }
}
