//! Settings of the artifact server, from REXWEB_ARTIFACTS_* variables.

use std::path::{Path, PathBuf};

#[derive(Clone, Debug)]
pub struct Config {
    /// Folder for db.sqlite, artifacts/, inbox/, trash/.
    pub data_dir: PathBuf,
    /// Local port of the app and API (loopback only).
    pub app_port: u16,
    /// Local port of the content origin (loopback only).
    pub content_port: u16,
    /// Tailnet DNS name of this Mac.
    pub public_host: String,
    /// Tailscale Serve HTTPS port that forwards to app_port.
    pub public_app_port: u16,
    /// Tailscale Serve HTTPS port that forwards to content_port.
    pub public_content_port: u16,
    /// Built web app folder.
    pub web_dist: PathBuf,
    /// Built toolbar script.
    pub toolbar_file: PathBuf,
    /// How long startup waits for the data folder volume, in milliseconds.
    pub data_wait_ms: u64,
    /// Tailscale logins that may use the artifact origins through Tailscale Serve.
    pub allow_logins: Vec<String>,
}

#[derive(Clone, Debug, PartialEq)]
pub struct Origins {
    pub app_origin: String,
    pub content_origin: String,
}

fn env(name: &str) -> Option<String> {
    std::env::var(name).ok().filter(|v| !v.is_empty())
}

fn port(name: &str, fallback: u16) -> Result<u16, String> {
    match env(name) {
        None => Ok(fallback),
        Some(v) => v
            .trim()
            .parse::<u16>()
            .ok()
            .filter(|p| *p > 0)
            .ok_or_else(|| format!("{name} must be a port number")),
    }
}

fn absolute(path: &str) -> PathBuf {
    std::path::absolute(Path::new(path)).unwrap_or_else(|_| PathBuf::from(path))
}

impl Config {
    /// None when REXWEB_ARTIFACTS_DATA is not set: the artifact server is off.
    pub fn from_env(allow_logins: &[String]) -> Result<Option<Config>, String> {
        let Some(data) = env("REXWEB_ARTIFACTS_DATA") else {
            return Ok(None);
        };
        let public_host = env("REXWEB_ARTIFACTS_PUBLIC_HOST")
            .ok_or("REXWEB_ARTIFACTS_PUBLIC_HOST is required when REXWEB_ARTIFACTS_DATA is set")?;
        let data_wait_ms = match env("REXWEB_ARTIFACTS_DATA_WAIT_MS") {
            None => 60_000,
            Some(v) => {
                let n: f64 = v.trim().parse().map_err(|_| "REXWEB_ARTIFACTS_DATA_WAIT_MS must be a number of milliseconds")?;
                if !n.is_finite() || n < 0.0 {
                    return Err("REXWEB_ARTIFACTS_DATA_WAIT_MS must be a number of milliseconds".into());
                }
                n as u64
            }
        };
        Ok(Some(Config {
            data_dir: absolute(&data),
            app_port: port("REXWEB_ARTIFACTS_APP_PORT", 8800)?,
            content_port: port("REXWEB_ARTIFACTS_CONTENT_PORT", 8801)?,
            public_host,
            public_app_port: port("REXWEB_ARTIFACTS_PUBLIC_APP_PORT", 8443)?,
            public_content_port: port("REXWEB_ARTIFACTS_PUBLIC_CONTENT_PORT", 8444)?,
            web_dist: absolute(&env("REXWEB_ARTIFACTS_WEB_DIST").unwrap_or_else(|| "artifacts/web/dist".into())),
            toolbar_file: absolute(
                &env("REXWEB_ARTIFACTS_TOOLBAR").unwrap_or_else(|| "artifacts/toolbar/toolbar.js".into()),
            ),
            data_wait_ms,
            allow_logins: allow_logins.to_vec(),
        }))
    }

    /// Origins the user reaches through Tailscale Serve.
    pub fn public_origins(&self) -> Origins {
        Origins {
            app_origin: format!("https://{}:{}", self.public_host, self.public_app_port),
            content_origin: format!("https://{}:{}", self.public_host, self.public_content_port),
        }
    }

    /// Origins on this Mac, without Tailscale Serve.
    pub fn local_origins(&self, hostname: &str) -> Origins {
        Origins {
            app_origin: format!("http://{hostname}:{}", self.app_port),
            content_origin: format!("http://{hostname}:{}", self.content_port),
        }
    }
}
