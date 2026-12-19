use crate::config::{defaults::Defaults, VlcSettings};
use crate::domain::models::{
    sanitize_seconds, ConnectionStatus, HealthSnapshot, PlaybackState, PlaybackStatus,
    VlcTestResult,
};
use crate::domain::ports::MediaPlayerAdapter;
use crate::error::AppResult;
use async_trait::async_trait;
use base64::Engine;
use serde::Deserialize;
use serde_json::Value;
use std::sync::{Mutex, RwLock};
use std::time::{Duration, Instant};

#[derive(Debug, Deserialize)]
struct VlcStatusJson {
    state: Option<String>,
    length: Option<Value>,
    time: Option<Value>,
    information: Option<VlcInformation>,
}

#[derive(Debug, Deserialize)]
struct VlcInformation {
    category: Option<VlcCategory>,
}

#[derive(Debug, Deserialize)]
struct VlcCategory {
    meta: Option<VlcMeta>,
}

#[derive(Debug, Deserialize)]
struct VlcMeta {
    filename: Option<String>,
    title: Option<String>,
}

struct VlcRuntimeState {
    last_status: ConnectionStatus,
    last_message: String,
    consecutive_failures: u32,
    next_poll_at: Option<Instant>,
}

/// VLC Media Player adapter using `/requests/status.json` with adaptive offline backoff
/// and in-place settings hot-reload.
pub struct VlcPlayerAdapter {
    http: reqwest::Client,
    config: RwLock<VlcSettings>,
    poll_base_ms: RwLock<u64>,
    runtime: Mutex<VlcRuntimeState>,
}

impl VlcPlayerAdapter {
    pub fn new(http: reqwest::Client, config: VlcSettings, poll_base_ms: u64) -> Self {
        Self {
            http,
            config: RwLock::new(config),
            poll_base_ms: RwLock::new(poll_base_ms.max(1000)),
            runtime: Mutex::new(VlcRuntimeState {
                last_status: ConnectionStatus::Offline,
                last_message: "Waiting for VLC...".to_string(),
                consecutive_failures: 0,
                next_poll_at: None,
            }),
        }
    }

    pub fn update_config(&self, config: VlcSettings, poll_base_ms: u64) {
        *self.config.write().expect("vlc config lock poisoned") = config;
        *self.poll_base_ms.write().expect("vlc poll lock poisoned") = poll_base_ms.max(1000);
        self.reset_backoff();
    }

    pub fn update_poll_base(&self, poll_base_ms: u64) {
        *self.poll_base_ms.write().expect("vlc poll lock poisoned") = poll_base_ms.max(1000);
    }

    pub fn reset_backoff(&self) {
        let mut rt = self.runtime.lock().expect("vlc runtime lock poisoned");
        rt.consecutive_failures = 0;
        rt.next_poll_at = None;
    }

    pub fn is_in_backoff(&self) -> bool {
        let rt = self.runtime.lock().expect("vlc runtime lock poisoned");
        rt.next_poll_at.is_some_and(|next| Instant::now() < next)
    }

    pub async fn test_connection(http: &reqwest::Client, vlc: &VlcSettings) -> VlcTestResult {
        let adapter = Self::new(http.clone(), vlc.clone(), Defaults::POLL_INTERVAL_MS);
        let _ = adapter.fetch_json().await;
        let health = adapter.get_health_status();
        VlcTestResult {
            ok: health.status == ConnectionStatus::Online,
            status: health.status,
            message: health.message,
        }
    }

    async fn fetch_json(&self) -> Option<VlcStatusJson> {
        {
            let rt = self.runtime.lock().expect("vlc runtime lock poisoned");
            if rt.next_poll_at.is_some_and(|next| Instant::now() < next) {
                return None;
            }
        }

        let cfg = self
            .config
            .read()
            .expect("vlc config lock poisoned")
            .clone();
        let url = format!("http://{}:{}/requests/status.json", cfg.host, cfg.port);
        let creds = format!(":{}", cfg.password);
        let token = base64::engine::general_purpose::STANDARD.encode(creds.as_bytes());

        let result = self
            .http
            .get(&url)
            .header("Authorization", format!("Basic {token}"))
            .timeout(Duration::from_millis(Defaults::VLC_TIMEOUT_MS))
            .send()
            .await;

        match result {
            Ok(response) => {
                let status = response.status();
                if status.as_u16() == 401 {
                    let mut rt = self.runtime.lock().expect("vlc runtime lock poisoned");
                    rt.last_status = ConnectionStatus::Warning;
                    rt.last_message = "Authentication failed — check VLC HTTP password".to_string();
                    rt.consecutive_failures = 0;
                    rt.next_poll_at = None;
                    return None;
                }

                if !status.is_success() {
                    let mut rt = self.runtime.lock().expect("vlc runtime lock poisoned");
                    rt.last_status = ConnectionStatus::Warning;
                    rt.last_message = format!("VLC responded with HTTP {}", status.as_u16());
                    rt.consecutive_failures = 0;
                    rt.next_poll_at = None;
                    return None;
                }

                match response.json::<VlcStatusJson>().await {
                    Ok(parsed) => {
                        let mut rt = self.runtime.lock().expect("vlc runtime lock poisoned");
                        rt.last_status = ConnectionStatus::Online;
                        rt.last_message = format!("Connected ({}:{})", cfg.host, cfg.port);
                        rt.consecutive_failures = 0;
                        rt.next_poll_at = None;
                        Some(parsed)
                    }
                    Err(_) => {
                        let mut rt = self.runtime.lock().expect("vlc runtime lock poisoned");
                        rt.last_status = ConnectionStatus::Warning;
                        rt.last_message = "VLC returned malformed status payload".to_string();
                        None
                    }
                }
            }
            Err(_) => {
                let base_ms = *self.poll_base_ms.read().expect("vlc poll lock poisoned");
                let mut rt = self.runtime.lock().expect("vlc runtime lock poisoned");
                rt.last_status = ConnectionStatus::Offline;
                rt.last_message = "VLC not running or Web HTTP interface disabled".to_string();
                rt.consecutive_failures = rt.consecutive_failures.saturating_add(1);
                // Exponential backoff: 2x -> 4x poll base, capped at VLC_MAX_OFFLINE_BACKOFF_MS (20s)
                let shift = rt.consecutive_failures.min(3);
                let delay_ms = base_ms
                    .saturating_mul(1_u64 << shift)
                    .min(Defaults::VLC_MAX_OFFLINE_BACKOFF_MS);
                rt.next_poll_at = Some(Instant::now() + Duration::from_millis(delay_ms));
                None
            }
        }
    }
}

#[async_trait]
impl MediaPlayerAdapter for VlcPlayerAdapter {
    async fn get_playback_status(&self) -> AppResult<Option<PlaybackStatus>> {
        let Some(data) = self.fetch_json().await else {
            return Ok(None);
        };

        let meta = data
            .information
            .and_then(|info| info.category)
            .and_then(|cat| cat.meta);
        let raw_title = meta
            .as_ref()
            .and_then(|m| m.filename.as_deref().filter(|s| !s.is_empty()))
            .or_else(|| {
                meta.as_ref()
                    .and_then(|m| m.title.as_deref().filter(|s| !s.is_empty()))
            })
            .unwrap_or("")
            .to_string();

        let state = match data.state.as_deref() {
            Some("playing") => PlaybackState::Playing,
            Some("paused") => PlaybackState::Paused,
            _ => PlaybackState::Stopped,
        };

        if raw_title.is_empty() || state == PlaybackState::Stopped {
            return Ok(None);
        }

        Ok(Some(PlaybackStatus {
            source: "vlc".to_string(),
            raw_title,
            episode_hint: None,
            alt_titles: Vec::new(),
            length: parse_lenient_seconds(data.length.as_ref()),
            time: parse_lenient_seconds(data.time.as_ref()),
            state,
        }))
    }

    fn get_health_status(&self) -> HealthSnapshot {
        let rt = self.runtime.lock().expect("vlc runtime lock poisoned");
        HealthSnapshot {
            status: rt.last_status,
            message: rt.last_message.clone(),
        }
    }
}

fn parse_lenient_seconds(val: Option<&Value>) -> f64 {
    let raw = match val {
        Some(Value::Number(n)) => n.as_f64().unwrap_or(0.0),
        Some(Value::String(s)) => s.trim().parse::<f64>().unwrap_or(0.0),
        _ => 0.0,
    };
    sanitize_seconds(raw)
}
