use crate::config::defaults::Defaults;
use crate::domain::models::{
    sanitize_seconds, ConnectionStatus, HealthSnapshot, PlaybackState, PlaybackStatus,
};
use crate::domain::ports::MediaPlayerAdapter;
use crate::error::AppResult;
use async_trait::async_trait;
use serde_json::Value;
use std::collections::HashMap;
use std::sync::{Mutex, RwLock};
use std::time::{Duration, Instant};
use tokio::io::{AsyncBufReadExt, AsyncRead, AsyncWrite, AsyncWriteExt, BufReader};

#[derive(Debug, Clone, PartialEq)]
pub struct MpvSnapshot {
    pub title: String,
    pub state: PlaybackState,
    pub position_secs: f64,
    pub duration_secs: f64,
}

#[derive(Debug, Clone)]
pub struct MpvConfig {
    pub enabled: bool,
    pub ipc_path: String,
}

struct MpvRuntimeState {
    connected: bool,
    last_status: ConnectionStatus,
    last_message: String,
    consecutive_failures: u32,
    next_poll_at: Option<Instant>,
}

const MPV_REQUEST_COUNT: usize = 6;
const MPV_MAX_LINES: usize = 64;

const MPV_COMMANDS: &str = concat!(
    r#"{"command":["get_property","idle-active"],"request_id":1}"#,
    "\n",
    r#"{"command":["get_property","filename"],"request_id":2}"#,
    "\n",
    r#"{"command":["get_property","media-title"],"request_id":3}"#,
    "\n",
    r#"{"command":["get_property","time-pos"],"request_id":4}"#,
    "\n",
    r#"{"command":["get_property","duration"],"request_id":5}"#,
    "\n",
    r#"{"command":["get_property","pause"],"request_id":6}"#,
    "\n",
);

/// Queries an mpv JSON IPC stream (`get_property` batch) and ignores asynchronous `event` frames.
pub async fn query_mpv_stream<S>(stream: &mut S) -> Option<MpvSnapshot>
where
    S: AsyncRead + AsyncWrite + Unpin,
{
    let timeout = Duration::from_millis(Defaults::MPV_TIMEOUT_MS);
    tokio::time::timeout(timeout, async {
        stream.write_all(MPV_COMMANDS.as_bytes()).await.ok()?;
        stream.flush().await.ok()?;

        let mut reader = BufReader::new(stream);
        let mut responses: HashMap<u64, Value> = HashMap::with_capacity(MPV_REQUEST_COUNT);
        let mut line = String::new();

        for _ in 0..MPV_MAX_LINES {
            if responses.len() >= MPV_REQUEST_COUNT {
                break;
            }
            line.clear();
            let read = reader.read_line(&mut line).await.ok()?;
            if read == 0 {
                break;
            }
            let Ok(val) = serde_json::from_str::<Value>(&line) else {
                continue;
            };
            if let Some(req_id) = val.get("request_id").and_then(Value::as_u64) {
                if (1..=MPV_REQUEST_COUNT as u64).contains(&req_id) {
                    responses.insert(req_id, val);
                }
            }
        }

        if responses.is_empty() {
            return None;
        }

        let idle_active = responses
            .get(&1)
            .and_then(|v| v.get("data"))
            .and_then(Value::as_bool)
            .unwrap_or(false);
        if idle_active {
            return Some(MpvSnapshot {
                title: String::new(),
                state: PlaybackState::Stopped,
                position_secs: 0.0,
                duration_secs: 0.0,
            });
        }

        let filename = responses
            .get(&2)
            .and_then(|v| v.get("data"))
            .and_then(Value::as_str)
            .map(str::trim)
            .unwrap_or("");
        let media_title = responses
            .get(&3)
            .and_then(|v| v.get("data"))
            .and_then(Value::as_str)
            .map(str::trim)
            .unwrap_or("");

        let is_http_filename = {
            let lower = filename.to_ascii_lowercase();
            lower.starts_with("http://") || lower.starts_with("https://")
        };
        let title = if !filename.is_empty() && !is_http_filename {
            filename.to_string()
        } else if !media_title.is_empty() {
            media_title.to_string()
        } else {
            filename.to_string()
        };

        let position_secs = sanitize_seconds(
            responses
                .get(&4)
                .and_then(|v| v.get("data"))
                .and_then(Value::as_f64)
                .unwrap_or(0.0),
        );
        let duration_secs = sanitize_seconds(
            responses
                .get(&5)
                .and_then(|v| v.get("data"))
                .and_then(Value::as_f64)
                .unwrap_or(0.0),
        );
        let paused = responses
            .get(&6)
            .and_then(|v| v.get("data"))
            .and_then(Value::as_bool)
            .unwrap_or(false);

        let state = if title.is_empty() {
            PlaybackState::Stopped
        } else if paused {
            PlaybackState::Paused
        } else {
            PlaybackState::Playing
        };

        Some(MpvSnapshot {
            title,
            state,
            position_secs,
            duration_secs,
        })
    })
    .await
    .ok()
    .flatten()
}

/// mpv / mpv.net JSON IPC adapter supporting Windows Named Pipes and Unix domain sockets.
pub struct MpvPlayerAdapter {
    config: RwLock<MpvConfig>,
    poll_base_ms: RwLock<u64>,
    runtime: Mutex<MpvRuntimeState>,
}

impl MpvPlayerAdapter {
    pub fn new(config: MpvConfig, poll_base_ms: u64) -> Self {
        let initial_status = if config.enabled {
            ConnectionStatus::Offline
        } else {
            ConnectionStatus::Unconfigured
        };
        let initial_msg = if config.enabled {
            "Waiting for mpv IPC socket...".to_string()
        } else {
            "Disabled in settings".to_string()
        };
        Self {
            config: RwLock::new(config),
            poll_base_ms: RwLock::new(poll_base_ms.max(1000)),
            runtime: Mutex::new(MpvRuntimeState {
                connected: false,
                last_status: initial_status,
                last_message: initial_msg,
                consecutive_failures: 0,
                next_poll_at: None,
            }),
        }
    }

    pub fn update_config(&self, config: MpvConfig, poll_base_ms: u64) {
        let enabled = config.enabled;
        *self.config.write().expect("mpv config lock poisoned") = config;
        *self.poll_base_ms.write().expect("mpv poll lock poisoned") = poll_base_ms.max(1000);
        let mut rt = self.runtime.lock().expect("mpv runtime lock poisoned");
        rt.consecutive_failures = 0;
        rt.next_poll_at = None;
        if !enabled {
            rt.connected = false;
            rt.last_status = ConnectionStatus::Unconfigured;
            rt.last_message = "Disabled in settings".to_string();
        }
    }

    pub fn update_poll_base(&self, poll_base_ms: u64) {
        *self.poll_base_ms.write().expect("mpv poll lock poisoned") = poll_base_ms.max(1000);
    }

    pub fn reset_backoff(&self) {
        let mut rt = self.runtime.lock().expect("mpv runtime lock poisoned");
        rt.consecutive_failures = 0;
        rt.next_poll_at = None;
    }

    pub fn is_connected(&self) -> bool {
        self.runtime.lock().expect("mpv runtime lock poisoned").connected
    }

    pub fn is_enabled(&self) -> bool {
        self.config.read().expect("mpv config lock poisoned").enabled
    }

    async fn poll_ipc(&self) -> Option<MpvSnapshot> {
        let cfg = self
            .config
            .read()
            .expect("mpv config lock poisoned")
            .clone();
        if !cfg.enabled {
            return None;
        }

        {
            let rt = self.runtime.lock().expect("mpv runtime lock poisoned");
            if rt.next_poll_at.is_some_and(|next| Instant::now() < next) {
                return None;
            }
        }

        let candidates = candidate_ipc_paths(&cfg.ipc_path);
        let mut connected_any = false;
        let mut snapshot: Option<MpvSnapshot> = None;

        for path in candidates {
            if let Some(res) = connect_and_query(&path).await {
                connected_any = true;
                snapshot = Some(res);
                break;
            }
        }

        if connected_any {
            let mut rt = self.runtime.lock().expect("mpv runtime lock poisoned");
            rt.connected = true;
            rt.last_status = ConnectionStatus::Online;
            rt.last_message = "Connected to mpv IPC".to_string();
            rt.consecutive_failures = 0;
            rt.next_poll_at = None;
            snapshot
        } else {
            let base_ms = *self.poll_base_ms.read().expect("mpv poll lock poisoned");
            let mut rt = self.runtime.lock().expect("mpv runtime lock poisoned");
            rt.connected = false;
            rt.last_status = ConnectionStatus::Offline;
            rt.last_message = "mpv IPC socket not detected".to_string();
            rt.consecutive_failures = rt.consecutive_failures.saturating_add(1);
            let shift = rt.consecutive_failures.min(3);
            let delay_ms = base_ms
                .saturating_mul(1_u64 << shift)
                .min(Defaults::VLC_MAX_OFFLINE_BACKOFF_MS);
            rt.next_poll_at = Some(Instant::now() + Duration::from_millis(delay_ms));
            None
        }
    }
}

fn candidate_ipc_paths(configured: &str) -> Vec<String> {
    let trimmed = configured.trim();
    let mut paths = Vec::new();
    let mut push_unique = |p: &str| {
        if !p.is_empty() && !paths.iter().any(|existing: &String| existing == p) {
            paths.push(p.to_string());
        }
    };

    push_unique(trimmed);

    #[cfg(windows)]
    {
        if trimmed.is_empty() || trimmed.eq_ignore_ascii_case(Defaults::MPV_IPC_PATH) {
            push_unique(r"\\.\pipe\mpvsocket");
            push_unique(r"\\.\pipe\mpv-pipe");
            push_unique(r"\\.\pipe\mpvnet");
        }
    }

    paths
}

#[cfg(windows)]
async fn connect_and_query(path: &str) -> Option<MpvSnapshot> {
    use tokio::net::windows::named_pipe::ClientOptions;

    let mut client = match ClientOptions::new().open(path) {
        Ok(c) => c,
        Err(err) if err.raw_os_error() == Some(231) => {
            // ERROR_PIPE_BUSY: wait briefly and retry once.
            tokio::time::sleep(Duration::from_millis(40)).await;
            ClientOptions::new().open(path).ok()?
        }
        Err(_) => return None,
    };

    query_mpv_stream(&mut client).await
}

#[cfg(unix)]
async fn connect_and_query(path: &str) -> Option<MpvSnapshot> {
    use tokio::net::UnixStream;

    let mut stream = UnixStream::connect(path).await.ok()?;
    query_mpv_stream(&mut stream).await
}

#[cfg(not(any(windows, unix)))]
async fn connect_and_query(_path: &str) -> Option<MpvSnapshot> {
    None
}

#[async_trait]
impl MediaPlayerAdapter for MpvPlayerAdapter {
    async fn get_playback_status(&self) -> AppResult<Option<PlaybackStatus>> {
        let Some(snap) = self.poll_ipc().await else {
            return Ok(None);
        };

        if snap.title.is_empty() || snap.state == PlaybackState::Stopped {
            return Ok(None);
        }

        Ok(Some(PlaybackStatus {
            source: "mpv".to_string(),
            raw_title: snap.title,
            episode_hint: None,
            alt_titles: Vec::new(),
            length: snap.duration_secs,
            time: snap.position_secs,
            state: snap.state,
        }))
    }

    fn get_health_status(&self) -> HealthSnapshot {
        let rt = self.runtime.lock().expect("mpv runtime lock poisoned");
        HealthSnapshot {
            status: rt.last_status,
            message: rt.last_message.clone(),
        }
    }
}
