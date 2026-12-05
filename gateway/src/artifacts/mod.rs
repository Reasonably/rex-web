//! The artifact server, ported from the Bun server of the artifact-server
//! repository: documents, designs, images, PDFs, and APKs that agents publish,
//! with comments, form answers, and an event log that agents wait on.
//!
//! It listens on two loopback ports. The app origin serves the API and the web
//! app; the content origin serves the published files. Tailscale Serve
//! forwards the public HTTPS ports to them. It uses the same SQLite schema and
//! the same data folder layout as the Bun server, so one data folder works
//! with both.

mod api;
mod apk;
mod config;
mod content;
mod db;
mod http;
mod kinds;
mod pages;
mod storage;
mod text;

use std::{
    net::{Ipv4Addr, SocketAddr},
    sync::{Arc, Mutex},
};

use axum::{
    Router,
    body::Bytes,
    extract::{Request, State},
    http::{HeaderMap, Method},
    response::Response,
};
use tokio::sync::watch;
use tracing::info;

pub use config::Config;
use http::{HttpError, Listener, RequestInfo};
use storage::DataPaths;

/// Bodies above this size get 413, as with Bun's maxRequestBodySize.
const MAX_REQUEST_BODY: usize = 1024 * 1024;

/// Writes one line to the gateway log. Line breaks become " | ".
pub fn log(line: &str) {
    info!(target: "artifacts", "{}", text::one_line(line));
}

/// Wakes the requests that wait on the event log. The log itself is in the database.
pub struct EventBus {
    tx: watch::Sender<u64>,
}

impl EventBus {
    fn new() -> Self {
        EventBus { tx: watch::channel(0).0 }
    }

    /// Call after a write that added an event.
    pub fn notify(&self) {
        self.tx.send_modify(|n| *n = n.wrapping_add(1));
    }

    pub fn subscribe(&self) -> watch::Receiver<u64> {
        self.tx.subscribe()
    }
}

/// Shared state of the running artifact server.
pub struct Artifacts {
    /// Effective config. Ports are the ports the listeners really use.
    config: Config,
    paths: DataPaths,
    store: db::Store,
    bus: EventBus,
    /// Keeps two publishes from taking the same version number.
    publish_lock: Mutex<()>,
}

/// One request, after the Host and login checks.
pub struct Req {
    method: Method,
    /// The path as `new URL(req.url).pathname` gives it: dot segments
    /// resolved, percent escapes kept.
    path: String,
    query: Option<String>,
    headers: HeaderMap,
    body: Bytes,
    info: RequestInfo,
}

/// A route parameter, decoded as Hono decodes it.
fn http_param(raw: &str) -> String {
    text::try_decode(raw)
}

/// Prepares the data folder, opens the database, and starts both listeners.
/// Fails when the data folder does not appear in time or a port is taken.
pub async fn start(mut config: Config) -> Result<Arc<Artifacts>, String> {
    let paths = storage::wait_for_data_dirs(&config.data_dir, config.data_wait_ms).await?;
    storage::clean_at_startup(&paths).map_err(|e| format!("startup cleanup failed: {e}"))?;
    let store = db::Store::open(&paths.db_file)?;

    let bind = |port: u16| tokio::net::TcpListener::bind(SocketAddr::from((Ipv4Addr::LOCALHOST, port)));
    let app_listener = bind(config.app_port).await.map_err(|e| format!("cannot listen on port {}: {e}", config.app_port))?;
    let content_listener =
        bind(config.content_port).await.map_err(|e| format!("cannot listen on port {}: {e}", config.content_port))?;
    // The Host allowlist needs the real ports.
    config.app_port = app_listener.local_addr().map(|a| a.port()).unwrap_or(config.app_port);
    config.content_port = content_listener.local_addr().map(|a| a.port()).unwrap_or(config.content_port);

    let shared = Arc::new(Artifacts { config, paths, store, bus: EventBus::new(), publish_lock: Mutex::new(()) });
    for (listener, kind) in [(app_listener, Listener::App), (content_listener, Listener::Content)] {
        let router = Router::new().fallback(serve).with_state((shared.clone(), kind));
        tokio::spawn(async move {
            if let Err(e) = axum::serve(listener, router).await {
                log(&format!("error listener failed: {e}"));
                std::process::exit(1);
            }
        });
    }
    log(&format!(
        "startup app=http://127.0.0.1:{} content=http://127.0.0.1:{} public={} data={}",
        shared.config.app_port,
        shared.config.content_port,
        shared.config.public_origins().app_origin,
        shared.paths.data_dir.display()
    ));
    Ok(shared)
}

async fn serve(State((a, listener)): State<(Arc<Artifacts>, Listener)>, req: Request) -> Response {
    let (parts, body) = req.into_parts();
    let method = parts.method.clone();
    let path = text::normalize_path(parts.uri.path());
    let info = http::inspect_request(&parts.headers, &a.config, listener);
    if !info.allowed {
        return http::fail(&method, &path, HttpError::new(403, "forbidden_host", "허용하지 않는 Host로 온 요청이에요."));
    }
    if !http::login_allowed(&parts.headers, &a.config.allow_logins) {
        return http::fail(&method, &path, HttpError::new(403, "forbidden_login", "허용하지 않는 계정으로 온 요청이에요."));
    }
    let body = match axum::body::to_bytes(body, MAX_REQUEST_BODY).await {
        Ok(b) => b,
        Err(_) => return http::fail(&method, &path, HttpError::new(413, "payload_too_large", "요청 본문이 너무 커요.")),
    };
    let req = Req { method, path, query: parts.uri.query().map(str::to_string), headers: parts.headers, body, info };
    match listener {
        Listener::Content => content::handle(&a, req).await,
        Listener::App => {
            if req.path == "/api" || req.path.starts_with("/api/") {
                api::handle(&a, req).await
            } else {
                let (method, path) = (req.method.clone(), req.path.clone());
                pages::handle(&a, &req).await.unwrap_or_else(|e| http::fail(&method, &path, e))
            }
        }
    }
}

/// GET /api/artifacts for the terminal listener: the same JSON as the app
/// origin's GET /api/artifacts, with the public origins in the URLs.
pub fn public_list(a: &Artifacts, query: Option<&str>) -> Response {
    let origins = a.config.public_origins();
    let req = Req {
        method: Method::GET,
        path: "/api/artifacts".into(),
        query: query.map(str::to_string),
        headers: HeaderMap::new(),
        body: Bytes::new(),
        info: RequestInfo { allowed: true, local: false, origins: origins.clone() },
    };
    let mut resp = api::list_artifacts(a, &req, &origins).unwrap_or_else(|e| http::fail(&Method::GET, &req.path, e));
    let h = resp.headers_mut();
    h.insert(axum::http::header::CACHE_CONTROL, axum::http::HeaderValue::from_static("no-store"));
    h.insert(axum::http::header::X_CONTENT_TYPE_OPTIONS, axum::http::HeaderValue::from_static("nosniff"));
    resp
}

/// Starts the artifact server in the background when REXWEB_ARTIFACTS_DATA is
/// set. A failed start (a missing data folder, a taken port) does not take the
/// terminal down with it: the error goes to the log and the start is tried
/// again every 10 seconds.
pub fn launch(config: Config) -> Arc<std::sync::OnceLock<Arc<Artifacts>>> {
    let cell = Arc::new(std::sync::OnceLock::new());
    let slot = cell.clone();
    tokio::spawn(async move {
        loop {
            match start(config.clone()).await {
                Ok(shared) => {
                    let _ = slot.set(shared);
                    return;
                }
                Err(e) => {
                    log(&format!("error startup: {e}; trying again in 10 s"));
                    tokio::time::sleep(std::time::Duration::from_secs(10)).await;
                }
            }
        }
    });
    cell
}
