use crate::config::{defaults::Defaults, DiscordSettings};
use crate::domain::models::{ConnectionStatus, DiscordHealth};
use crate::domain::ports::PresenceService;
use crate::domain::presence::DiscordActivity;
use crate::error::AppResult;
use crate::infrastructure::discord::ipc::DiscordIpcConnection;
use async_trait::async_trait;
use std::sync::{Arc, Mutex as StdMutex};
use std::time::Duration;
use tokio::sync::{Mutex as AsyncMutex, Notify};
use tokio::task::JoinHandle;
use tracing::{debug, error, info, warn};

pub type StatusChangeCallback = Arc<dyn Fn() + Send + Sync>;

#[derive(Default)]
struct DiscordState {
    config: DiscordSettings,
    is_connecting: bool,
    is_connected: bool,
    has_active_presence: bool,
    username: Option<String>,
    last_error: Option<String>,
    last_sent_activity: Option<DiscordActivity>,
    disposed: bool,
}

/// Discord Rich Presence adapter with diff-aware updates, seek drift guard,
/// exponential backoff reconnect, and granular in-place settings reload.
pub struct DiscordPresenceAdapter {
    conn: Arc<AsyncMutex<Option<DiscordIpcConnection>>>,
    state: Arc<StdMutex<DiscordState>>,
    reconnect_task: AsyncMutex<Option<JoinHandle<()>>>,
    reconnect_cancel: Arc<Notify>,
    on_status_change: Option<StatusChangeCallback>,
}

impl DiscordPresenceAdapter {
    pub fn new(config: DiscordSettings, on_status_change: Option<StatusChangeCallback>) -> Self {
        Self {
            conn: Arc::new(AsyncMutex::new(None)),
            state: Arc::new(StdMutex::new(DiscordState {
                config,
                ..Default::default()
            })),
            reconnect_task: AsyncMutex::new(None),
            reconnect_cancel: Arc::new(Notify::new()),
            on_status_change,
        }
    }

    pub async fn reconfigure(&self, next: DiscordSettings) {
        let _ = self.disconnect().await;
        {
            let mut st = self.state.lock().expect("discord state lock poisoned");
            st.config = next;
            st.disposed = false;
            st.last_error = None;
        }
        let _ = self.connect().await;
        self.notify_status_change();
    }

    fn notify_status_change(&self) {
        if let Some(ref cb) = self.on_status_change {
            cb();
        }
    }

    async fn try_connect(&self) {
        let client_id = {
            let mut st = self.state.lock().expect("discord state lock poisoned");
            if st.disposed
                || !st.config.enabled
                || st.config.client_id.is_empty()
                || st.is_connecting
                || st.is_connected
            {
                return;
            }
            st.is_connecting = true;
            st.config.client_id.clone()
        };

        let result = DiscordIpcConnection::connect(&client_id).await;
        match result {
            Ok(ipc) => {
                let username = ipc.username.clone();
                *self.conn.lock().await = Some(ipc);
                {
                    let mut st = self.state.lock().expect("discord state lock poisoned");
                    st.is_connected = true;
                    st.is_connecting = false;
                    st.username = username.clone();
                    st.last_error = None;
                }
                if let Some(name) = username {
                    info!("[DiscordRPC] Connected as {name}");
                } else {
                    info!("[DiscordRPC] Connected to Discord");
                }
                self.notify_status_change();
            }
            Err(err) => {
                let msg = err.to_string();
                debug!("[DiscordRPC] Connection attempt failed: {msg}");
                {
                    let mut st = self.state.lock().expect("discord state lock poisoned");
                    st.is_connected = false;
                    st.is_connecting = false;
                    st.last_error = Some(msg);
                }
                self.notify_status_change();
                self.ensure_reconnect_loop().await;
            }
        }
    }

    async fn ensure_reconnect_loop(&self) {
        {
            let st = self.state.lock().expect("discord state lock poisoned");
            if st.disposed
                || !st.config.enabled
                || st.config.client_id.is_empty()
                || st.is_connected
            {
                return;
            }
        }

        let mut task_guard = self.reconnect_task.lock().await;
        if let Some(ref handle) = *task_guard {
            if !handle.is_finished() {
                return;
            }
        }

        let conn = Arc::clone(&self.conn);
        let state = Arc::clone(&self.state);
        let cancel = Arc::clone(&self.reconnect_cancel);
        let on_status_change = self.on_status_change.clone();

        *task_guard = Some(tokio::spawn(async move {
            let mut delay_ms = Defaults::DISCORD_RECONNECT_BASE_MS;

            loop {
                tokio::select! {
                    _ = cancel.notified() => break,
                    _ = tokio::time::sleep(Duration::from_millis(delay_ms)) => {}
                }

                let client_id = {
                    let mut st = state.lock().expect("discord state lock poisoned");
                    if st.disposed
                        || !st.config.enabled
                        || st.config.client_id.is_empty()
                        || st.is_connected
                    {
                        break;
                    }
                    st.is_connecting = true;
                    st.config.client_id.clone()
                };

                match DiscordIpcConnection::connect(&client_id).await {
                    Ok(ipc) => {
                        let username = ipc.username.clone();
                        *conn.lock().await = Some(ipc);
                        {
                            let mut st = state.lock().expect("discord state lock poisoned");
                            st.is_connected = true;
                            st.is_connecting = false;
                            st.username = username.clone();
                            st.last_error = None;
                        }
                        if let Some(name) = username {
                            info!("[DiscordRPC] Connected as {name}");
                        }
                        if let Some(ref cb) = on_status_change {
                            cb();
                        }
                        break;
                    }
                    Err(err) => {
                        let msg = err.to_string();
                        debug!("[DiscordRPC] Reconnect attempt failed: {msg}");
                        {
                            let mut st = state.lock().expect("discord state lock poisoned");
                            st.is_connected = false;
                            st.is_connecting = false;
                            st.last_error = Some(msg);
                        }
                        if let Some(ref cb) = on_status_change {
                            cb();
                        }
                        delay_ms =
                            (delay_ms.saturating_mul(2)).min(Defaults::DISCORD_RECONNECT_MAX_MS);
                    }
                }
            }
        }));
    }

    async fn stop_reconnect_loop(&self) {
        self.reconnect_cancel.notify_waiters();
        if let Some(handle) = self.reconnect_task.lock().await.take() {
            handle.abort();
        }
    }

    async fn handle_transport_disconnect(&self, err_msg: String) {
        {
            let mut conn_guard = self.conn.lock().await;
            if let Some(ipc) = conn_guard.take() {
                ipc.close().await;
            }
        }
        {
            let mut st = self.state.lock().expect("discord state lock poisoned");
            st.is_connected = false;
            st.has_active_presence = false;
            st.last_sent_activity = None;
            st.last_error = Some(err_msg);
        }
        warn!("[DiscordRPC] Disconnected");
        self.notify_status_change();
        self.ensure_reconnect_loop().await;
    }
}

#[async_trait]
impl PresenceService for DiscordPresenceAdapter {
    async fn connect(&self) -> AppResult<()> {
        let should_connect = {
            let mut st = self.state.lock().expect("discord state lock poisoned");
            st.disposed = false;
            st.config.enabled && !st.config.client_id.is_empty()
        };
        if !should_connect {
            return Ok(());
        }
        self.try_connect().await;
        Ok(())
    }

    async fn disconnect(&self) -> AppResult<()> {
        {
            let mut st = self.state.lock().expect("discord state lock poisoned");
            st.disposed = true;
        }
        self.stop_reconnect_loop().await;

        let was_active = self
            .state
            .lock()
            .expect("discord state lock poisoned")
            .has_active_presence;

        let maybe_ipc = self.conn.lock().await.take();
        if let Some(mut ipc) = maybe_ipc {
            if was_active {
                let _ = ipc.clear_activity().await;
            }
            ipc.close().await;
        }

        {
            let mut st = self.state.lock().expect("discord state lock poisoned");
            st.is_connected = false;
            st.is_connecting = false;
            st.has_active_presence = false;
            st.username = None;
            st.last_sent_activity = None;
        }
        self.notify_status_change();
        Ok(())
    }

    async fn set_activity(&self, activity: DiscordActivity) -> AppResult<()> {
        let (enabled, has_client_id, is_connected, has_reconnect) = {
            let st = self.state.lock().expect("discord state lock poisoned");
            (
                st.config.enabled,
                !st.config.client_id.is_empty(),
                st.is_connected,
                self.reconnect_task
                    .try_lock()
                    .ok()
                    .is_some_and(|g| g.as_ref().is_some_and(|h| !h.is_finished())),
            )
        };

        if !enabled || !has_client_id {
            return Ok(());
        }

        if !is_connected {
            if !has_reconnect {
                self.try_connect().await;
            }
            let now_connected = self
                .state
                .lock()
                .expect("discord state lock poisoned")
                .is_connected;
            if !now_connected {
                return Ok(());
            }
        }

        let changed = {
            let st = self.state.lock().expect("discord state lock poisoned");
            has_activity_changed(st.last_sent_activity.as_ref(), &activity)
        };
        if !changed {
            return Ok(());
        }

        let send_res = {
            let mut conn_guard = self.conn.lock().await;
            match conn_guard.as_mut() {
                Some(ipc) => ipc.set_activity(&activity).await,
                None => return Ok(()),
            }
        };

        match send_res {
            Ok(()) => {
                let mut st = self.state.lock().expect("discord state lock poisoned");
                st.has_active_presence = true;
                st.last_sent_activity = Some(activity);
                st.last_error = None;
            }
            Err(err) => {
                let msg = err.to_string();
                error!("[DiscordRPC] Failed to set activity: {msg}");
                self.handle_transport_disconnect(msg).await;
            }
        }

        Ok(())
    }

    async fn clear_activity(&self) -> AppResult<()> {
        let should_clear = {
            let st = self.state.lock().expect("discord state lock poisoned");
            st.is_connected && st.has_active_presence
        };
        if !should_clear {
            return Ok(());
        }

        let clear_res = {
            let mut conn_guard = self.conn.lock().await;
            match conn_guard.as_mut() {
                Some(ipc) => ipc.clear_activity().await,
                None => Ok(()),
            }
        };

        if let Err(err) = clear_res {
            warn!("[DiscordRPC] Failed to clear activity: {err}");
        }

        let mut st = self.state.lock().expect("discord state lock poisoned");
        st.has_active_presence = false;
        st.last_sent_activity = None;
        Ok(())
    }

    fn get_health_status(&self) -> DiscordHealth {
        let st = self.state.lock().expect("discord state lock poisoned");
        if !st.config.enabled {
            return DiscordHealth {
                status: ConnectionStatus::Unconfigured,
                message: "Disabled in settings".to_string(),
                username: None,
                enabled: false,
            };
        }

        if st.config.client_id.is_empty() {
            return DiscordHealth {
                status: ConnectionStatus::Unconfigured,
                message: "Discord Client ID not configured".to_string(),
                username: None,
                enabled: true,
            };
        }

        if st.is_connected {
            let message = match st.username.as_deref() {
                Some(name) if !name.is_empty() => format!("Connected as {name}"),
                _ => "Connected to Discord".to_string(),
            };
            return DiscordHealth {
                status: ConnectionStatus::Online,
                message,
                username: st.username.clone(),
                enabled: true,
            };
        }

        DiscordHealth {
            status: ConnectionStatus::Offline,
            message: st
                .last_error
                .clone()
                .unwrap_or_else(|| "Waiting for Discord desktop client...".to_string()),
            username: None,
            enabled: true,
        }
    }
}

pub fn has_activity_changed(prev: Option<&DiscordActivity>, next: &DiscordActivity) -> bool {
    let Some(prev) = prev else {
        return true;
    };

    if prev.details != next.details
        || prev.state != next.state
        || prev.status_display_type != next.status_display_type
        || prev.details_url != next.details_url
        || prev.large_image_key != next.large_image_key
        || prev.large_image_text != next.large_image_text
        || prev.small_image_key != next.small_image_key
        || prev.small_image_text != next.small_image_text
        || prev.buttons.len() != next.buttons.len()
    {
        return true;
    }

    if prev.start_timestamp.is_some() != next.start_timestamp.is_some()
        || prev.end_timestamp.is_some() != next.end_timestamp.is_some()
    {
        return true;
    }

    if let (Some(p_start), Some(n_start)) = (prev.start_timestamp, next.start_timestamp) {
        if (n_start - p_start).abs() > Defaults::DISCORD_SEEK_DRIFT_SECONDS {
            return true;
        }
    }

    if let (Some(p_end), Some(n_end)) = (prev.end_timestamp, next.end_timestamp) {
        if (n_end - p_end).abs() > Defaults::DISCORD_SEEK_DRIFT_SECONDS {
            return true;
        }
    }

    false
}
