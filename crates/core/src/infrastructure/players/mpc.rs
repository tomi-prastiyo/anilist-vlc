use crate::config::defaults::Defaults;
use crate::domain::models::{
    sanitize_seconds, ConnectionStatus, HealthSnapshot, PlaybackState, PlaybackStatus,
};
use crate::domain::ports::MediaPlayerAdapter;
use crate::error::AppResult;
use async_trait::async_trait;
use regex::Regex;
use std::sync::{Mutex, OnceLock, RwLock};
use std::time::{Duration, Instant};

#[derive(Debug, Clone, PartialEq)]
pub struct MpcVariables {
    pub file: String,
    pub state: PlaybackState,
    pub position_secs: f64,
    pub duration_secs: f64,
    pub is_mpc_be: bool,
}

#[derive(Debug, Clone)]
pub struct MpcConfig {
    pub enabled: bool,
    pub host: String,
    pub port: u16,
}

struct MpcRuntimeState {
    connected: bool,
    last_status: ConnectionStatus,
    last_message: String,
    active_source: Option<String>,
    consecutive_failures: u32,
    next_poll_at: Option<Instant>,
}

fn p_tag_re(id: &'static str) -> Regex {
    let pattern = format!(r#"(?is)<p[^>]*\bid\s*=\s*["']?{id}["']?[^>]*>(.*?)</p>"#);
    Regex::new(&pattern).expect("valid MPC variables regex")
}

fn extract_var(html: &str, id: &str) -> Option<String> {
    let re = match id {
        "file" => {
            static RE: OnceLock<Regex> = OnceLock::new();
            RE.get_or_init(|| p_tag_re("file"))
        }
        "filepath" => {
            static RE: OnceLock<Regex> = OnceLock::new();
            RE.get_or_init(|| p_tag_re("filepath"))
        }
        "state" => {
            static RE: OnceLock<Regex> = OnceLock::new();
            RE.get_or_init(|| p_tag_re("state"))
        }
        "position" => {
            static RE: OnceLock<Regex> = OnceLock::new();
            RE.get_or_init(|| p_tag_re("position"))
        }
        "duration" => {
            static RE: OnceLock<Regex> = OnceLock::new();
            RE.get_or_init(|| p_tag_re("duration"))
        }
        _ => return None,
    };
    let raw = re.captures(html)?.get(1)?.as_str();
    Some(decode_html_entities(raw).trim().to_string())
}

fn decode_html_entities(input: &str) -> String {
    let mut out = String::with_capacity(input.len());
    let mut rest = input;
    while let Some(amp_idx) = rest.find('&') {
        out.push_str(&rest[..amp_idx]);
        let after_amp = &rest[amp_idx + 1..];
        if let Some(semi_idx) = after_amp.find(';') {
            let entity = &after_amp[..semi_idx];
            if let Some(decoded) = decode_single_entity(entity) {
                out.push_str(&decoded);
                rest = &after_amp[semi_idx + 1..];
                continue;
            }
        }
        out.push('&');
        rest = after_amp;
    }
    out.push_str(rest);
    out
}

fn decode_single_entity(entity: &str) -> Option<String> {
    match entity {
        "amp" => Some("&".to_string()),
        "lt" => Some("<".to_string()),
        "gt" => Some(">".to_string()),
        "quot" => Some("\"".to_string()),
        "apos" => Some("'".to_string()),
        _ if entity.starts_with("#x") || entity.starts_with("#X") => {
            let code = u32::from_str_radix(&entity[2..], 16).ok()?;
            char::from_u32(code).map(|c| c.to_string())
        }
        _ if entity.starts_with('#') => {
            let code = entity[1..].parse::<u32>().ok()?;
            char::from_u32(code).map(|c| c.to_string())
        }
        _ => None,
    }
}

/// Parses MPC-HC / MPC-BE Web Interface `/variables.html` into normalized playback metadata.
pub fn parse_mpc_variables_html(html: &str) -> Option<MpcVariables> {
    let state_raw = extract_var(html, "state")?;
    let state = match state_raw.trim() {
        "2" => PlaybackState::Playing,
        "1" => PlaybackState::Paused,
        _ => PlaybackState::Stopped,
    };

    let file_field = extract_var(html, "file").unwrap_or_default();
    let filepath_field = extract_var(html, "filepath").unwrap_or_default();
    let file = if !file_field.is_empty() {
        file_field
    } else {
        filepath_field
            .rsplit(['\\', '/'])
            .next()
            .unwrap_or("")
            .trim()
            .to_string()
    };

    let position_ms = extract_var(html, "position")
        .and_then(|s| s.parse::<f64>().ok())
        .unwrap_or(0.0);
    let duration_ms = extract_var(html, "duration")
        .and_then(|s| s.parse::<f64>().ok())
        .unwrap_or(0.0);

    let is_mpc_be = html.to_ascii_lowercase().contains("mpc-be");

    Some(MpcVariables {
        file,
        state,
        position_secs: sanitize_seconds(position_ms / 1000.0),
        duration_secs: sanitize_seconds(duration_ms / 1000.0),
        is_mpc_be,
    })
}

/// MPC-HC / MPC-BE HTTP Web Interface adapter (`/variables.html`) with adaptive offline backoff.
pub struct MpcPlayerAdapter {
    http: reqwest::Client,
    config: RwLock<MpcConfig>,
    poll_base_ms: RwLock<u64>,
    runtime: Mutex<MpcRuntimeState>,
}

impl MpcPlayerAdapter {
    pub fn new(http: reqwest::Client, config: MpcConfig, poll_base_ms: u64) -> Self {
        let initial_status = if config.enabled {
            ConnectionStatus::Offline
        } else {
            ConnectionStatus::Unconfigured
        };
        let initial_msg = if config.enabled {
            "Waiting for MPC-HC / MPC-BE...".to_string()
        } else {
            "Disabled in settings".to_string()
        };
        Self {
            http,
            config: RwLock::new(config),
            poll_base_ms: RwLock::new(poll_base_ms.max(1000)),
            runtime: Mutex::new(MpcRuntimeState {
                connected: false,
                last_status: initial_status,
                last_message: initial_msg,
                active_source: None,
                consecutive_failures: 0,
                next_poll_at: None,
            }),
        }
    }

    pub fn update_config(&self, config: MpcConfig, poll_base_ms: u64) {
        let enabled = config.enabled;
        *self.config.write().expect("mpc config lock poisoned") = config;
        *self.poll_base_ms.write().expect("mpc poll lock poisoned") = poll_base_ms.max(1000);
        let mut rt = self.runtime.lock().expect("mpc runtime lock poisoned");
        rt.consecutive_failures = 0;
        rt.next_poll_at = None;
        if !enabled {
            rt.connected = false;
            rt.active_source = None;
            rt.last_status = ConnectionStatus::Unconfigured;
            rt.last_message = "Disabled in settings".to_string();
        }
    }

    pub fn update_poll_base(&self, poll_base_ms: u64) {
        *self.poll_base_ms.write().expect("mpc poll lock poisoned") = poll_base_ms.max(1000);
    }

    pub fn reset_backoff(&self) {
        let mut rt = self.runtime.lock().expect("mpc runtime lock poisoned");
        rt.consecutive_failures = 0;
        rt.next_poll_at = None;
    }

    pub fn is_connected(&self) -> bool {
        self.runtime.lock().expect("mpc runtime lock poisoned").connected
    }

    pub fn is_enabled(&self) -> bool {
        self.config.read().expect("mpc config lock poisoned").enabled
    }

    pub fn active_source(&self) -> Option<String> {
        self.runtime
            .lock()
            .expect("mpc runtime lock poisoned")
            .active_source
            .clone()
    }

    async fn fetch_variables(&self) -> Option<MpcVariables> {
        let cfg = self
            .config
            .read()
            .expect("mpc config lock poisoned")
            .clone();
        if !cfg.enabled {
            return None;
        }

        {
            let rt = self.runtime.lock().expect("mpc runtime lock poisoned");
            if rt.next_poll_at.is_some_and(|next| Instant::now() < next) {
                return None;
            }
        }

        let url = format!("http://{}:{}/variables.html", cfg.host, cfg.port);
        let result = self
            .http
            .get(&url)
            .timeout(Duration::from_millis(Defaults::MPC_TIMEOUT_MS))
            .send()
            .await;

        match result {
            Ok(resp) if resp.status().is_success() => {
                let Ok(html) = resp.text().await else {
                    let mut rt = self.runtime.lock().expect("mpc runtime lock poisoned");
                    rt.connected = false;
                    rt.active_source = None;
                    rt.last_status = ConnectionStatus::Warning;
                    rt.last_message = "MPC Web UI returned unreadable response".to_string();
                    return None;
                };
                match parse_mpc_variables_html(&html) {
                    Some(vars) => {
                        let source_slug = if vars.is_mpc_be { "mpcbe" } else { "mpchc" };
                        let label = if vars.is_mpc_be { "MPC-BE" } else { "MPC-HC" };
                        let mut rt = self.runtime.lock().expect("mpc runtime lock poisoned");
                        rt.connected = true;
                        rt.active_source = Some(source_slug.to_string());
                        rt.last_status = ConnectionStatus::Online;
                        rt.last_message = format!("Connected to {label} ({}:{})", cfg.host, cfg.port);
                        rt.consecutive_failures = 0;
                        rt.next_poll_at = None;
                        Some(vars)
                    }
                    None => {
                        let mut rt = self.runtime.lock().expect("mpc runtime lock poisoned");
                        rt.connected = false;
                        rt.active_source = None;
                        rt.last_status = ConnectionStatus::Warning;
                        rt.last_message = "MPC Web UI returned unexpected payload".to_string();
                        None
                    }
                }
            }
            Ok(resp) => {
                let mut rt = self.runtime.lock().expect("mpc runtime lock poisoned");
                rt.connected = false;
                rt.active_source = None;
                rt.last_status = ConnectionStatus::Warning;
                rt.last_message = format!("MPC Web UI responded with HTTP {}", resp.status().as_u16());
                rt.consecutive_failures = 0;
                rt.next_poll_at = None;
                None
            }
            Err(_) => {
                let base_ms = *self.poll_base_ms.read().expect("mpc poll lock poisoned");
                let mut rt = self.runtime.lock().expect("mpc runtime lock poisoned");
                rt.connected = false;
                rt.active_source = None;
                rt.last_status = ConnectionStatus::Offline;
                rt.last_message = "MPC-HC / MPC-BE Web Interface not detected".to_string();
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
}

#[async_trait]
impl MediaPlayerAdapter for MpcPlayerAdapter {
    async fn get_playback_status(&self) -> AppResult<Option<PlaybackStatus>> {
        let Some(vars) = self.fetch_variables().await else {
            return Ok(None);
        };

        if vars.file.is_empty() || vars.state == PlaybackState::Stopped {
            return Ok(None);
        }

        Ok(Some(PlaybackStatus {
            source: if vars.is_mpc_be { "mpcbe" } else { "mpchc" }.to_string(),
            raw_title: vars.file,
            episode_hint: None,
            alt_titles: Vec::new(),
            length: vars.duration_secs,
            time: vars.position_secs,
            state: vars.state,
        }))
    }

    fn get_health_status(&self) -> HealthSnapshot {
        let rt = self.runtime.lock().expect("mpc runtime lock poisoned");
        HealthSnapshot {
            status: rt.last_status,
            message: rt.last_message.clone(),
        }
    }
}
