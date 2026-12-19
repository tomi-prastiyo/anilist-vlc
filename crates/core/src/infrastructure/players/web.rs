use crate::config::defaults::{AniListEndpoints, AppInfo, Defaults};
use crate::domain::models::{
    sanitize_seconds, ConnectionStatus, HealthSnapshot, PlaybackState, PlaybackStatus,
};
use crate::domain::ports::{AuthCallbackHandler, MediaPlayerAdapter};
use crate::error::{AppError, AppResult};
use crate::infrastructure::cache::now_epoch_ms;
use async_trait::async_trait;
use axum::extract::{DefaultBodyLimit, State};
use axum::http::{header, HeaderMap, HeaderValue, Method, StatusCode};
use axum::response::{Html, IntoResponse};
use axum::routing::{get, post};
use axum::{Json, Router};
use regex::Regex;
use serde::Deserialize;
use serde_json::{json, Value};
use std::net::SocketAddr;
use std::sync::{Arc, OnceLock, RwLock};
use std::time::Duration;
use tokio::net::TcpListener;
use tokio::sync::{oneshot, Mutex as AsyncMutex, Notify};
use tokio::task::JoinHandle;
use tower_http::cors::{Any, CorsLayer};
use tracing::{error, info};

fn safe_source_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| Regex::new(r"^[a-z0-9_-]{1,32}$").expect("valid source regex"))
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct WebSyncPayload {
    source: Option<String>,
    title: Option<Value>,
    episode: Option<Value>,
    #[serde(default, alias = "alt_titles")]
    alt_titles: Option<Vec<String>>,
    length: Option<Value>,
    time: Option<Value>,
    #[serde(default, alias = "playback_rate")]
    playback_rate: Option<Value>,
    state: Option<String>,
}

struct WebPlaybackState {
    source: String,
    title: String,
    episode: String,
    alt_titles: Vec<String>,
    length: f64,
    time: f64,
    playback_rate: f64,
    state: PlaybackState,
    last_ping_ms: u64,
}

impl Default for WebPlaybackState {
    fn default() -> Self {
        Self {
            source: "web".to_string(),
            title: String::new(),
            episode: String::new(),
            alt_titles: Vec::new(),
            length: 0.0,
            time: 0.0,
            playback_rate: 1.0,
            state: PlaybackState::Stopped,
            last_ping_ms: 0,
        }
    }
}

impl WebPlaybackState {
    fn is_stale(&self) -> bool {
        now_epoch_ms().saturating_sub(self.last_ping_ms) > Defaults::WEB_STALE_TIMEOUT_MS
    }

    fn active_source(&self) -> Option<String> {
        if self.is_stale() || self.state == PlaybackState::Stopped {
            None
        } else {
            Some(self.source.clone())
        }
    }
}

struct ServerHandle {
    shutdown_tx: Option<oneshot::Sender<()>>,
    join_handle: JoinHandle<()>,
}

struct SharedWebState {
    port: RwLock<u16>,
    is_listening: RwLock<bool>,
    playback: RwLock<WebPlaybackState>,
    wake_notify: Option<Arc<Notify>>,
    auth_handler: Option<Arc<dyn AuthCallbackHandler>>,
}

/// Embedded Axum HTTP receiver for Chrome Extension playback telemetry and localhost OAuth callbacks.
pub struct WebMediaPlayerAdapter {
    shared: Arc<SharedWebState>,
    server: AsyncMutex<Option<ServerHandle>>,
}

impl WebMediaPlayerAdapter {
    pub fn new(port: u16, wake_notify: Option<Arc<Notify>>) -> Self {
        Self::new_with_auth(port, wake_notify, None)
    }

    pub fn new_with_auth(
        port: u16,
        wake_notify: Option<Arc<Notify>>,
        auth_handler: Option<Arc<dyn AuthCallbackHandler>>,
    ) -> Self {
        Self {
            shared: Arc::new(SharedWebState {
                port: RwLock::new(port),
                is_listening: RwLock::new(false),
                playback: RwLock::new(WebPlaybackState::default()),
                wake_notify,
                auth_handler,
            }),
            server: AsyncMutex::new(None),
        }
    }

    pub async fn start(&self) -> AppResult<u16> {
        self.stop().await;

        let configured_port = *self.shared.port.read().expect("web port lock poisoned");
        let addr = format!("{}:{configured_port}", Defaults::WEB_SYNC_HOST);
        let listener = match TcpListener::bind(&addr).await {
            Ok(l) => l,
            Err(err) => {
                *self
                    .shared
                    .is_listening
                    .write()
                    .expect("web listening lock poisoned") = false;
                error!("[WebSyncServer] Failed on port {configured_port}: {err}");
                return Err(AppError::Io(err));
            }
        };

        let bound_port = listener
            .local_addr()
            .map(|a| a.port())
            .unwrap_or(configured_port);
        *self.shared.port.write().expect("web port lock poisoned") = bound_port;
        *self
            .shared
            .is_listening
            .write()
            .expect("web listening lock poisoned") = true;

        let cors = CorsLayer::new()
            .allow_origin(Any)
            .allow_methods([Method::GET, Method::POST, Method::OPTIONS])
            .allow_headers([header::CONTENT_TYPE]);

        let extension_routes = Router::new()
            .route("/api/health", get(handle_health))
            .route("/api/sync", post(handle_sync))
            .layer(cors);

        let auth_routes = Router::new()
            .route(
                AniListEndpoints::AUTH_CALLBACK_PATH,
                get(handle_auth_callback),
            )
            .route(AniListEndpoints::AUTH_TOKEN_PATH, post(handle_auth_token));

        let app = Router::new()
            .merge(extension_routes)
            .merge(auth_routes)
            .layer(DefaultBodyLimit::max(Defaults::WEB_MAX_BODY_BYTES))
            .with_state(Arc::clone(&self.shared));

        let (shutdown_tx, shutdown_rx) = oneshot::channel::<()>();
        let shared_for_task = Arc::clone(&self.shared);
        let join_handle = tokio::spawn(async move {
            let server = axum::serve(
                listener,
                app.into_make_service_with_connect_info::<SocketAddr>(),
            )
            .with_graceful_shutdown(async move {
                let _ = shutdown_rx.await;
            });

            if let Err(err) = server.await {
                error!("[WebSyncServer] Server stopped with error: {err}");
            }
            *shared_for_task
                .is_listening
                .write()
                .expect("web listening lock poisoned") = false;
        });

        info!(
            "[WebSyncServer] Listening on http://{}:{bound_port}",
            Defaults::WEB_SYNC_HOST
        );

        *self.server.lock().await = Some(ServerHandle {
            shutdown_tx: Some(shutdown_tx),
            join_handle,
        });

        Ok(bound_port)
    }

    pub async fn stop(&self) {
        let maybe_handle = self.server.lock().await.take();
        *self
            .shared
            .is_listening
            .write()
            .expect("web listening lock poisoned") = false;

        if let Some(mut handle) = maybe_handle {
            if let Some(tx) = handle.shutdown_tx.take() {
                let _ = tx.send(());
            }
            let _ = tokio::time::timeout(Duration::from_secs(2), handle.join_handle).await;
        }
    }

    pub async fn restart_with_port(&self, new_port: u16) -> AppResult<u16> {
        self.stop().await;
        *self.shared.port.write().expect("web port lock poisoned") = new_port;
        self.start().await
    }

    pub fn bound_port(&self) -> u16 {
        *self.shared.port.read().expect("web port lock poisoned")
    }

    pub fn get_active_source(&self) -> Option<String> {
        let playback = self
            .shared
            .playback
            .read()
            .expect("web playback lock poisoned");
        playback.active_source()
    }
}

#[async_trait]
impl MediaPlayerAdapter for WebMediaPlayerAdapter {
    async fn get_playback_status(&self) -> AppResult<Option<PlaybackStatus>> {
        let mut playback = self
            .shared
            .playback
            .write()
            .expect("web playback lock poisoned");
        if playback.is_stale() {
            playback.state = PlaybackState::Stopped;
        }

        if playback.state == PlaybackState::Stopped || playback.title.is_empty() {
            return Ok(None);
        }

        let mut time = playback.time;
        if playback.state == PlaybackState::Playing {
            let elapsed_secs =
                (now_epoch_ms().saturating_sub(playback.last_ping_ms) as f64) / 1000.0;
            time += elapsed_secs * playback.playback_rate;
        }
        if playback.length > 0.0 {
            time = time.min(playback.length);
        }

        Ok(Some(PlaybackStatus {
            source: playback.source.clone(),
            raw_title: playback.title.clone(),
            episode_hint: (!playback.episode.is_empty()).then(|| playback.episode.clone()),
            alt_titles: playback.alt_titles.clone(),
            length: playback.length,
            time: sanitize_seconds(time),
            state: playback.state,
        }))
    }

    fn get_health_status(&self) -> HealthSnapshot {
        let listening = *self
            .shared
            .is_listening
            .read()
            .expect("web listening lock poisoned");
        if !listening {
            return HealthSnapshot {
                status: ConnectionStatus::Offline,
                message: "Web extension server offline".to_string(),
            };
        }

        let port = self.bound_port();
        let active_source = self.get_active_source();
        HealthSnapshot {
            status: ConnectionStatus::Online,
            message: match active_source {
                Some(src) => format!("Receiving from {src} (port {port})"),
                None => format!("Ready on port {port}"),
            },
        }
    }
}

async fn handle_health(State(shared): State<Arc<SharedWebState>>) -> impl IntoResponse {
    let port = *shared.port.read().expect("web port lock poisoned");
    let active_source = shared
        .playback
        .read()
        .expect("web playback lock poisoned")
        .active_source();

    Json(json!({
        "ok": true,
        "port": port,
        "activeSource": active_source,
    }))
}

async fn handle_sync(
    State(shared): State<Arc<SharedWebState>>,
    Json(payload): Json<WebSyncPayload>,
) -> impl IntoResponse {
    let Some(Value::String(raw_title)) = payload.title else {
        return (
            StatusCode::BAD_REQUEST,
            Json(json!({ "success": false, "error": "Missing title" })),
        );
    };

    let raw_source = payload
        .source
        .as_deref()
        .map(str::trim)
        .unwrap_or("")
        .to_lowercase();
    let source = if safe_source_re().is_match(&raw_source) {
        raw_source
    } else {
        "web".to_string()
    };

    let title = raw_title.trim().to_string();
    let alt_titles = sanitize_alt_titles(&title, payload.alt_titles);
    let episode = match payload.episode {
        Some(Value::String(s)) => s.trim().to_string(),
        Some(Value::Number(n)) => n.to_string(),
        _ => String::new(),
    };
    let length = parse_number_value(payload.length.as_ref());
    let mut time = parse_number_value(payload.time.as_ref());
    if length > 0.0 {
        time = time.min(length);
    }
    let playback_rate = parse_playback_rate(payload.playback_rate.as_ref());
    let state = match payload.state.as_deref() {
        Some("playing") => PlaybackState::Playing,
        Some("paused") => PlaybackState::Paused,
        _ => PlaybackState::Stopped,
    };

    let now_ms = now_epoch_ms();
    let state_changed = {
        let mut pb = shared.playback.write().expect("web playback lock poisoned");
        let mut expected_time = pb.time;
        if pb.state == PlaybackState::Playing && pb.last_ping_ms > 0 {
            let elapsed_secs = (now_ms.saturating_sub(pb.last_ping_ms) as f64) / 1000.0;
            expected_time += elapsed_secs * pb.playback_rate;
            if pb.length > 0.0 {
                expected_time = expected_time.min(pb.length);
            }
        }
        let changed = pb.state != state
            || pb.title != title
            || pb.episode != episode
            || pb.alt_titles != alt_titles
            || (pb.length - length).abs() >= 2.0
            || (pb.playback_rate - playback_rate).abs() >= 0.05
            || (time - expected_time).abs() >= 2.5;
        pb.source = source;
        pb.title = title;
        pb.episode = episode;
        pb.alt_titles = alt_titles;
        pb.length = length;
        pb.time = time;
        pb.playback_rate = playback_rate;
        pb.state = state;
        pb.last_ping_ms = now_ms;
        changed
    };

    if state_changed {
        if let Some(ref notify) = shared.wake_notify {
            notify.notify_one();
        }
    }

    (StatusCode::OK, Json(json!({ "success": true })))
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct AuthTokenPayload {
    access_token: String,
    nonce: String,
}

async fn handle_auth_callback(State(shared): State<Arc<SharedWebState>>) -> impl IntoResponse {
    let mut headers = HeaderMap::new();
    headers.insert(
        header::CACHE_CONTROL,
        HeaderValue::from_static("no-store, no-cache, must-revalidate"),
    );

    let active_nonce = shared.auth_handler.as_ref().and_then(|h| h.current_nonce());
    let html = render_auth_callback_html(active_nonce.as_deref());
    (StatusCode::OK, headers, Html(html))
}

async fn handle_auth_token(
    State(shared): State<Arc<SharedWebState>>,
    Json(payload): Json<AuthTokenPayload>,
) -> impl IntoResponse {
    let Some(ref auth_handler) = shared.auth_handler else {
        return (
            StatusCode::SERVICE_UNAVAILABLE,
            Json(json!({ "success": false, "error": "Authentication handler is not ready." })),
        );
    };

    match auth_handler
        .complete_callback(&payload.nonce, &payload.access_token)
        .await
    {
        Ok(profile) => (
            StatusCode::OK,
            Json(json!({ "success": true, "username": profile.username })),
        ),
        Err(err) => {
            let status = match err {
                AppError::Auth(_) => StatusCode::UNAUTHORIZED,
                _ => StatusCode::BAD_REQUEST,
            };
            (
                status,
                Json(json!({ "success": false, "error": err.to_string() })),
            )
        }
    }
}

fn render_auth_callback_html(nonce: Option<&str>) -> String {
    let app_name = AppInfo::NAME;
    let body_block = match nonce {
        Some(n) => {
            let nonce_json = serde_json::to_string(n).unwrap_or_else(|_| "\"\"".to_string());
            let token_path_json = serde_json::to_string(AniListEndpoints::AUTH_TOKEN_PATH)
                .unwrap_or_else(|_| "\"/api/auth/token\"".to_string());
            format!(
                r#"
                <div id="badge" class="badge">Completing Sign In...</div>
                <h1 id="title">Connecting your AniList account</h1>
                <p id="message">Verifying authorization token with {app_name}...</p>
                <script>
                  (async () => {{
                    const badge = document.getElementById('badge');
                    const title = document.getElementById('title');
                    const msg = document.getElementById('message');
                    const showState = (ok, heading, detail) => {{
                      badge.className = ok ? 'badge ok' : 'badge err';
                      badge.textContent = ok ? 'Connected' : 'Sign In Failed';
                      title.textContent = heading;
                      msg.textContent = detail;
                    }};

                    const hash = window.location.hash.replace(/^#/, '');
                    const search = window.location.search.replace(/^\?/, '');
                    if (window.location.hash) {{
                      history.replaceState(null, '', window.location.pathname);
                    }}

                    const params = new URLSearchParams(hash || search);
                    const err = params.get('error_description') || params.get('error');
                    if (err) {{
                      showState(false, 'Authorization cancelled or rejected', err);
                      return;
                    }}

                    const accessToken = params.get('access_token');
                    if (!accessToken) {{
                      showState(
                        false,
                        'Access token not found',
                        'No access_token was returned in the redirect URL. Verify your AniList Developer App Redirect URL matches this callback address.'
                      );
                      return;
                    }}

                    try {{
                      const res = await fetch({token_path_json}, {{
                        method: 'POST',
                        headers: {{ 'Content-Type': 'application/json' }},
                        body: JSON.stringify({{ accessToken, nonce: {nonce_json} }})
                      }});
                      const data = await res.json().catch(() => ({{}}));
                      if (!res.ok || !data.success) {{
                        showState(false, 'Failed to save session', data.error || 'Authentication failed.');
                        return;
                      }}
                      showState(
                        true,
                        'Signed in as ' + (data.username || 'AniList User'),
                        'You can close this tab and return to {app_name}.'
                      );
                    }} catch (e) {{
                      showState(false, 'Desktop app unreachable', e && e.message ? e.message : 'Could not reach local app server.');
                    }}
                  }})();
                </script>
                "#
            )
        }
        None => format!(
            r#"
            <div class="badge err">Session Expired</div>
            <h1>Login session is invalid or expired</h1>
            <p>Please return to {app_name} and click Sign In again.</p>
            "#
        ),
    };

    format!(
        r#"<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <title>{app_name} — AniList Sign In</title>
  <style>
    * {{ box-sizing: border-box; margin: 0; padding: 0; }}
    body {{
      min-height: 100vh;
      display: flex;
      align-items: center;
      justify-content: center;
      background-color: #f6f5f0;
      color: #1f242c;
      font-family: 'Segoe UI', system-ui, -apple-system, Roboto, sans-serif;
      padding: 24px;
    }}
    .card {{
      max-width: 440px;
      width: 100%;
      background: #ffffff;
      border: 1px solid #e5e2d9;
      border-radius: 12px;
      padding: 28px;
      text-align: center;
      box-shadow: 0 2px 10px rgba(24, 26, 32, 0.06);
    }}
    .badge {{
      display: inline-block;
      padding: 4px 12px;
      border-radius: 999px;
      font-size: 12px;
      font-weight: 600;
      margin-bottom: 14px;
      background: rgba(59, 109, 148, 0.11);
      color: #2c5576;
    }}
    .badge.ok {{ background: rgba(47, 122, 114, 0.12); color: #235e58; }}
    .badge.err {{ background: rgba(168, 68, 86, 0.12); color: #893242; }}
    h1 {{ font-size: 18px; margin-bottom: 10px; color: #1f242c; }}
    p {{ font-size: 14px; color: #58606c; line-height: 1.5; word-break: break-word; }}
  </style>
</head>
<body>
  <main class="card">{body_block}</main>
</body>
</html>"#
    )
}

fn sanitize_alt_titles(primary: &str, raw: Option<Vec<String>>) -> Vec<String> {
    const MAX_ALT_TITLES: usize = 5;
    const MAX_ALT_TITLE_CHARS: usize = 300;

    let Some(items) = raw else {
        return Vec::new();
    };

    let primary_lower = primary.trim().to_lowercase();
    let mut seen = std::collections::HashSet::new();
    if !primary_lower.is_empty() {
        seen.insert(primary_lower);
    }

    let mut out = Vec::new();
    for item in items {
        let trimmed = item.trim();
        if trimmed.is_empty() {
            continue;
        }
        let truncated: String = trimmed.chars().take(MAX_ALT_TITLE_CHARS).collect();
        let cleaned = truncated.trim();
        if cleaned.is_empty() {
            continue;
        }
        if seen.insert(cleaned.to_lowercase()) {
            out.push(cleaned.to_string());
            if out.len() >= MAX_ALT_TITLES {
                break;
            }
        }
    }
    out
}

fn parse_number_value(val: Option<&Value>) -> f64 {
    let num = match val {
        Some(Value::Number(n)) => n.as_f64().unwrap_or(0.0),
        Some(Value::String(s)) => s.trim().parse::<f64>().unwrap_or(0.0),
        _ => 0.0,
    };
    sanitize_seconds(num)
}

fn parse_playback_rate(val: Option<&Value>) -> f64 {
    let raw = match val {
        Some(Value::Number(n)) => n.as_f64().unwrap_or(1.0),
        Some(Value::String(s)) => s.trim().parse::<f64>().unwrap_or(1.0),
        _ => 1.0,
    };
    if raw.is_finite() && (0.25..=4.0).contains(&raw) {
        raw
    } else {
        1.0
    }
}
