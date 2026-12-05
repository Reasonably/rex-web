//! rexweb-screen: shows the Mac's screen in the rex-web page and takes
//! mouse and keyboard input from it.
//!
//! - Capture: ScreenCaptureKit. It sends a picture only when the screen
//!   changes, at most 30 times a second.
//! - Encoding: VideoToolbox H.264 in hardware (see encoder.rs).
//! - Input: CGEvent (see input.rs).
//!
//! It listens on a Unix socket that only this user can open. The rex-web
//! gateway connects the page to it at /api/screen, after its Tailscale
//! login check.
//!
//! Protocol (WebSocket, subprotocol rexweb.screen.v1):
//! - Server to page, text: {"type":"hello"|"config"|"cursor"|"error", ...}
//! - Server to page, binary: [u8 flags, 1 = keyframe][i64 LE time in us][Annex B H.264]
//! - Page to server, text: input messages, see input::Input.

mod encoder;
mod input;

use futures_util::{SinkExt, StreamExt};
use screencapturekit::prelude::*;
use serde_json::json;
use std::os::unix::fs::PermissionsExt;
use std::path::PathBuf;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use tokio::net::{UnixListener, UnixStream};
use tokio::sync::broadcast;
use tokio_tungstenite::tungstenite::Message;
use tokio_tungstenite::tungstenite::handshake::server::{Request, Response};
use tokio_tungstenite::tungstenite::http::HeaderValue;
use tracing::{info, warn};

const PROTOCOL: &str = "rexweb.screen.v1";
/// The longest side of the video. A bigger display is scaled down.
const MAX_SIDE: u64 = 1920;

struct App {
    frames: broadcast::Sender<Arc<encoder::Frame>>,
    encoder: Arc<encoder::Encoder>,
    viewers: AtomicUsize,
    stream: Mutex<Option<SCStream>>,
}

struct Handler {
    encoder: Arc<encoder::Encoder>,
}

impl SCStreamOutputTrait for Handler {
    fn did_output_sample_buffer(&self, sample: CMSampleBuffer, of_type: SCStreamOutputType) {
        if !matches!(of_type, SCStreamOutputType::Screen) {
            return;
        }
        // Frames that only report "nothing changed" have no picture.
        let buffer = sample.image_buffer_ptr_borrowed();
        if !buffer.is_null() {
            self.encoder.encode(buffer);
        }
    }
}

fn start_capture(app: &App) -> Result<SCStream, String> {
    if !unsafe { CGPreflightScreenCaptureAccess() } {
        return Err("화면 녹화 권한이 없어요. Mac의 시스템 설정에서 개인정보 보호 및 보안, 화면 및 시스템 오디오 녹음으로 가서 RexWeb Screen을 켜 주세요. 켠 뒤 터미널에서 rexweb screen restart 를 실행하세요.".into());
    }
    let content = SCShareableContent::get().map_err(|e| format!("화면 목록을 읽지 못했어요: {e:?}"))?;
    let display = content.displays().into_iter().next().ok_or("화면이 없어요")?;
    let cg = core_graphics::display::CGDisplay::new(display.display_id());
    let (mut w, mut h) = (cg.pixels_wide(), cg.pixels_high());
    if w.max(h) > MAX_SIDE {
        let k = MAX_SIDE as f64 / w.max(h) as f64;
        w = (w as f64 * k) as u64 & !1;
        h = (h as f64 * k) as u64 & !1;
    }
    let filter = SCContentFilter::create()
        .with_display(&display)
        .with_excluding_windows(&[])
        .build()
        .map_err(|e| format!("{e:?}"))?;
    let config = SCStreamConfiguration::new()
        .with_width(w as u32)
        .with_height(h as u32)
        .with_pixel_format(PixelFormat::YCbCr_420v)
        .with_shows_cursor(true)
        .with_minimum_frame_interval(&CMTime::new(1, 30))
        .with_queue_depth(5);
    let mut stream = SCStream::new(&filter, &config).map_err(|e| format!("{e:?}"))?;
    stream
        .add_output_handler(Handler { encoder: app.encoder.clone() }, SCStreamOutputType::Screen)
        .map_err(|e| format!("{e:?}"))?;
    stream.start_capture().map_err(|e| format!("화면을 잡지 못했어요. 화면 녹화 권한을 확인하세요: {e:?}"))?;
    info!(w, h, "capture started");
    Ok(stream)
}

fn viewer_joined(app: &App) -> Result<(), String> {
    let mut stream = app.stream.lock().unwrap();
    app.viewers.fetch_add(1, Ordering::SeqCst);
    if stream.is_none() {
        *stream = Some(start_capture(app)?);
    }
    Ok(())
}

fn viewer_left(app: &App) {
    let mut stream = app.stream.lock().unwrap();
    if app.viewers.fetch_sub(1, Ordering::SeqCst) == 1 {
        if let Some(s) = stream.take() {
            let _ = s.stop_capture();
            info!("capture stopped: nobody watches");
        }
        app.encoder.reset();
    }
}

async fn serve(app: Arc<App>, socket: UnixStream) {
    let callback = |req: &Request, mut resp: Response| {
        let asked = req
            .headers()
            .get_all("Sec-WebSocket-Protocol")
            .iter()
            .filter_map(|v| v.to_str().ok())
            .flat_map(|v| v.split(','))
            .any(|p| p.trim() == PROTOCOL);
        if asked {
            resp.headers_mut().insert("Sec-WebSocket-Protocol", HeaderValue::from_static(PROTOCOL));
        }
        Ok(resp)
    };
    let ws = match tokio_tungstenite::accept_hdr_async(socket, callback).await {
        Ok(ws) => ws,
        Err(e) => {
            warn!(error = %e, "handshake failed");
            return;
        }
    };
    let (mut tx, mut rx) = ws.split();
    let mut frames = app.frames.subscribe();

    let (cx, cy) = input::pointer_fraction();
    let hello = json!({ "type": "hello", "input": input::trusted(false), "cursor": [cx, cy] });
    if tx.send(Message::text(hello.to_string())).await.is_err() {
        return;
    }
    let joined = {
        let app = app.clone();
        tokio::task::spawn_blocking(move || viewer_joined(&app)).await.unwrap()
    };
    if let Err(message) = joined {
        let _ = tx.send(Message::text(json!({ "type": "error", "message": message }).to_string())).await;
        viewer_left(&app);
        return;
    }
    app.encoder.request_keyframe();
    info!(viewers = app.viewers.load(Ordering::SeqCst), "viewer joined");

    let mut need_key = true;
    let mut codec = String::new();
    loop {
        tokio::select! {
            frame = frames.recv() => match frame {
                Ok(f) => {
                    if need_key && !f.key {
                        continue;
                    }
                    if f.key {
                        need_key = false;
                        if let Some(c) = &f.codec {
                            if *c != codec {
                                codec = c.clone();
                                let config = json!({ "type": "config", "codec": c, "width": f.width, "height": f.height });
                                if tx.send(Message::text(config.to_string())).await.is_err() { break; }
                            }
                        }
                    }
                    let mut out = Vec::with_capacity(9 + f.data.len());
                    out.push(f.key as u8);
                    out.extend_from_slice(&f.pts_us.to_le_bytes());
                    out.extend_from_slice(&f.data);
                    if tx.send(Message::binary(out)).await.is_err() { break; }
                }
                Err(broadcast::error::RecvError::Lagged(_)) => {
                    // This viewer is slow: skip to the next keyframe.
                    need_key = true;
                    app.encoder.request_keyframe();
                }
                Err(broadcast::error::RecvError::Closed) => break,
            },
            msg = rx.next() => match msg {
                Some(Ok(Message::Text(text))) => {
                    let Ok(event) = serde_json::from_str::<input::Input>(&text) else { continue };
                    if matches!(event, input::Input::Keyframe) {
                        need_key = true;
                        app.encoder.request_keyframe();
                        continue;
                    }
                    if input::apply(&event) {
                        let (x, y) = input::pointer_fraction();
                        let cursor = json!({ "type": "cursor", "x": x, "y": y });
                        if tx.send(Message::text(cursor.to_string())).await.is_err() { break; }
                    }
                }
                Some(Ok(Message::Close(_))) | None | Some(Err(_)) => break,
                Some(Ok(_)) => {}
            },
        }
    }
    let app2 = app.clone();
    tokio::task::spawn_blocking(move || viewer_left(&app2)).await.ok();
    info!(viewers = app.viewers.load(Ordering::SeqCst), "viewer left");
}

#[link(name = "CoreGraphics", kind = "framework")]
unsafe extern "C" {
    fn CGPreflightScreenCaptureAccess() -> bool;
    fn CGRequestScreenCaptureAccess() -> bool;
}

/// Returns whether this program may record the screen. If not, macOS
/// shows its dialog and adds the program to the Screen Recording list.
fn screen_recording_allowed() -> bool {
    unsafe { CGPreflightScreenCaptureAccess() || CGRequestScreenCaptureAccess() }
}

#[tokio::main]
async fn main() {
    tracing_subscriber::fmt()
        .with_env_filter(
            tracing_subscriber::EnvFilter::try_from_default_env().unwrap_or_else(|_| "info".into()),
        )
        .with_ansi(std::io::IsTerminal::is_terminal(&std::io::stdout()))
        .init();

    let home = PathBuf::from(std::env::var("HOME").expect("HOME is not set"));
    let path = std::env::var("REXWEB_SCREEN_SOCKET")
        .map(PathBuf::from)
        .unwrap_or_else(|_| home.join(".local/state/rex-web/screen.sock"));
    let bitrate: i32 = std::env::var("REXWEB_SCREEN_BITRATE")
        .ok()
        .and_then(|v| v.parse().ok())
        .unwrap_or(4_000_000);

    let dir = path.parent().expect("socket path has no folder");
    std::fs::create_dir_all(dir).expect("cannot make the socket folder");
    std::fs::set_permissions(dir, std::fs::Permissions::from_mode(0o700)).expect("cannot set folder permissions");
    let _ = std::fs::remove_file(&path);
    let listener = UnixListener::bind(&path).expect("cannot listen on the socket");

    // Ask for both permissions at start, so macOS shows its dialogs once,
    // not when someone first opens the page.
    if !screen_recording_allowed() {
        warn!("no Screen Recording permission: asking for it");
    }
    if !input::trusted(true) {
        warn!("no Accessibility permission: the page can watch the screen but not click or type");
    }

    let (frames, _) = broadcast::channel::<Arc<encoder::Frame>>(16);
    let sender = frames.clone();
    let encoder = Arc::new(encoder::Encoder::new(bitrate, move |f| {
        let _ = sender.send(Arc::new(f));
    }));
    let app = Arc::new(App { frames, encoder, viewers: AtomicUsize::new(0), stream: Mutex::new(None) });

    info!(socket = %path.display(), bitrate, "listening");
    loop {
        match listener.accept().await {
            Ok((socket, _)) => {
                tokio::spawn(serve(app.clone(), socket));
            }
            Err(e) => warn!(error = %e, "accept failed"),
        }
    }
}
