use crate::application::sync_progress::current_fuzzy_date;
use crate::application::{
    AnimeTitleParser, BuildPresenceUseCase, MediaResolverService, SyncProgressUseCase,
};
use crate::config::defaults::{AppInfo, AppMetadata, Defaults, ScoringConfig};
use crate::config::{
    AppSettings, AppSettingsPatch, ConfigStore, HistoryStore, SyncPreferencesPatch,
    TitleMappingRule, TitleMappingStore, VlcSettings,
};
use crate::domain::models::{
    AniListHealth, AppSnapshot, AuthProfile, ConnectionStatus, DiscordHealth,
    ExternalPlayersHealth, FuzzyDate, HealthSnapshot, MediaInfo, MediaListStatus,
    SaveProgressDates, ServiceHealth, SyncProgressResult, UpdateLibraryEntryInput,
    UserLibraryResponse, UserMediaListEntry, VlcHealth, VlcTestResult, WebHealth,
};
use crate::domain::ports::{
    AnimeClient, AuthCallbackHandler, AuthService, MediaPlayerAdapter, PresenceService,
};
use crate::error::{AppError, AppResult};
use crate::infrastructure::anilist::auth::OpenExternalFn;
use crate::infrastructure::anilist::{AniListAuthService, AniListClient};
use crate::infrastructure::cache::DiskCacheStore;
use crate::infrastructure::discord::DiscordPresenceAdapter;
use crate::infrastructure::http::build_http_client;
use crate::infrastructure::players::mpc::MpcConfig;
use crate::infrastructure::players::mpv::MpvConfig;
use crate::infrastructure::players::{
    DesktopMediaAdapter, MpcPlayerAdapter, MpvPlayerAdapter, MultiMediaPlayerAdapter,
    VlcPlayerAdapter, WebMediaPlayerAdapter,
};
use crate::infrastructure::rate_limit::RateLimitManager;
use crate::infrastructure::translator::GoogleTranslateAdapter;
use crate::orchestrator::controller::{OrchestratorDeps, SnapshotCallback, SyncOrchestrator};
use async_trait::async_trait;
use std::sync::{Arc, RwLock, Weak};
use tokio::sync::{watch, Mutex as AsyncMutex, Notify};
use tokio::task::JoinHandle;
use tracing::info;

pub type AuthCompletedFn = Arc<dyn Fn() + Send + Sync>;

struct RunningServices {
    vlc_adapter: Arc<VlcPlayerAdapter>,
    mpc_adapter: Arc<MpcPlayerAdapter>,
    mpv_adapter: Arc<MpvPlayerAdapter>,
    desktop_adapter: Arc<DesktopMediaAdapter>,
    web_adapter: Arc<WebMediaPlayerAdapter>,
    discord_adapter: Arc<DiscordPresenceAdapter>,
    orchestrator: Arc<SyncOrchestrator>,
    forwarder_tasks: Vec<JoinHandle<()>>,
}

/// Coordinates lifecycle, dependency wiring, and granular hot-reload for all backend services.
pub struct ServiceManager {
    config_store: Arc<ConfigStore>,
    mapping_store: Arc<TitleMappingStore>,
    history_store: Arc<HistoryStore>,
    http: reqwest::Client,
    rate_limit: Arc<RateLimitManager>,
    ani_list_client: Arc<AniListClient>,
    media_resolver: Arc<MediaResolverService>,
    auth_service: Arc<AniListAuthService>,
    sync_progress: Arc<SyncProgressUseCase>,
    build_presence: Arc<BuildPresenceUseCase>,
    title_parser: Arc<AnimeTitleParser>,
    settings_tx: watch::Sender<AppSettings>,
    wake_notify: Arc<Notify>,
    snapshot_tx: watch::Sender<AppSnapshot>,
    on_auth_completed: Option<AuthCompletedFn>,
    running: AsyncMutex<Option<RunningServices>>,
    /// Mirrors active adapter handles for non-blocking `build_health()` calls inside snapshots.
    health_handles: Arc<RwLock<HealthHandles>>,
}

#[derive(Default)]
struct HealthHandles {
    vlc: Option<Arc<VlcPlayerAdapter>>,
    mpc: Option<Arc<MpcPlayerAdapter>>,
    mpv: Option<Arc<MpvPlayerAdapter>>,
    desktop: Option<Arc<DesktopMediaAdapter>>,
    web: Option<Arc<WebMediaPlayerAdapter>>,
    discord: Option<Arc<DiscordPresenceAdapter>>,
}

impl ServiceManager {
    pub fn new(
        config_store: Arc<ConfigStore>,
        disk_cache: Option<Arc<DiskCacheStore>>,
        open_external: OpenExternalFn,
        on_auth_completed: Option<AuthCompletedFn>,
    ) -> AppResult<Arc<Self>> {
        let http = build_http_client()?;
        let settings = config_store.get_settings();
        let rate_limit = Arc::new(RateLimitManager::new());

        let ani_list_client = Arc::new(AniListClient::new(
            http.clone(),
            settings.anilist.access_token.clone(),
            Arc::clone(&rate_limit),
        ));

        let translator = Arc::new(GoogleTranslateAdapter::new(http.clone()));
        let media_resolver = Arc::new(MediaResolverService::with_options(
            ani_list_client.clone(),
            translator,
            ScoringConfig::default(),
            disk_cache,
        ));

        let resolver_for_clear = Arc::clone(&media_resolver);
        let auth_service = Arc::new(AniListAuthService::new(
            Arc::clone(&config_store),
            ani_list_client.clone(),
            open_external,
            Some(Arc::new(move || resolver_for_clear.clear_caches())),
        ));

        let sync_progress = Arc::new(SyncProgressUseCase::new(
            ani_list_client.clone(),
            Arc::clone(&media_resolver),
        ));

        let (settings_tx, _) = watch::channel(settings.clone());
        let wake_notify = Arc::new(Notify::new());
        let health_handles = Arc::new(RwLock::new(HealthHandles::default()));

        let config_dir = config_store
            .path()
            .parent()
            .map(std::path::Path::to_path_buf)
            .unwrap_or_else(|| std::path::PathBuf::from("."));
        let mapping_store = Arc::new(TitleMappingStore::new_at(
            config_dir.join(AppInfo::MAPPINGS_FILE),
        ));
        let history_store = Arc::new(HistoryStore::new_at(
            config_dir.join(AppInfo::HISTORY_FILE),
            Defaults::MAX_SYNC_HISTORY,
        ));
        let loaded_history = history_store.load();

        let initial_snapshot = AppSnapshot {
            health: build_health_from(
                &settings,
                &health_handles.read().expect("health lock"),
                None,
            ),
            now_playing: None,
            rate_limit: rate_limit.get_info(),
            sync_history: loaded_history,
            auto_sync_paused: settings.sync.auto_sync_paused,
        };
        let (snapshot_tx, _) = watch::channel(initial_snapshot);

        Ok(Arc::new(Self {
            config_store,
            mapping_store,
            history_store,
            http,
            rate_limit,
            ani_list_client,
            media_resolver,
            auth_service,
            sync_progress,
            build_presence: Arc::new(BuildPresenceUseCase::new()),
            title_parser: Arc::new(AnimeTitleParser::new()),
            settings_tx,
            wake_notify,
            snapshot_tx,
            on_auth_completed,
            running: AsyncMutex::new(None),
            health_handles,
        }))
    }

    pub fn subscribe_snapshots(&self) -> watch::Receiver<AppSnapshot> {
        self.snapshot_tx.subscribe()
    }

    pub fn get_metadata(&self) -> AppMetadata {
        AppMetadata::default()
    }

    pub fn get_settings(&self) -> AppSettings {
        self.config_store.get_settings()
    }

    pub async fn start(self: &Arc<Self>) -> AppResult<()> {
        self.stop().await;

        let settings = self.config_store.get_settings();
        info!("[ServiceManager] Starting backend services...");
        let _ = self.settings_tx.send(settings.clone());
        self.ani_list_client
            .set_access_token(settings.anilist.access_token.clone());

        if settings.anilist.is_authenticated()
            && (settings.anilist.username.is_empty()
                || settings.anilist.user_id.is_none()
                || settings.anilist.avatar_url.is_none())
        {
            let auth = Arc::clone(&self.auth_service);
            let me = Arc::clone(self);
            tokio::spawn(async move {
                if let Ok(Some(_)) = auth.verify_session().await {
                    let latest = me.config_store.get_settings();
                    let _ = me.settings_tx.send(latest);
                    me.notify_health_changed().await;
                }
            });
        }

        let latest = self.config_store.get_settings();
        let vlc_adapter = Arc::new(VlcPlayerAdapter::new(
            self.http.clone(),
            latest.vlc.clone(),
            latest.sync.poll_interval_ms,
        ));
        let mpc_adapter = Arc::new(MpcPlayerAdapter::new(
            self.http.clone(),
            MpcConfig {
                enabled: latest.players.mpc_enabled,
                host: latest.players.mpc_host.clone(),
                port: latest.players.mpc_port,
            },
            latest.sync.poll_interval_ms,
        ));
        let mpv_adapter = Arc::new(MpvPlayerAdapter::new(
            MpvConfig {
                enabled: latest.players.mpv_enabled,
                ipc_path: latest.players.mpv_ipc_path.clone(),
            },
            latest.sync.poll_interval_ms,
        ));
        let mpc_for_skip = Arc::clone(&mpc_adapter);
        let mpv_for_skip = Arc::clone(&mpv_adapter);
        let desktop_adapter = Arc::new(DesktopMediaAdapter::new(
            latest.players.desktop_players_enabled,
            Arc::new(move || mpc_for_skip.is_connected()),
            Arc::new(move || mpv_for_skip.is_connected()),
        ));
        let auth_bridge = Arc::new(ServiceAuthCallbackBridge {
            manager: Arc::downgrade(self),
        });
        let web_adapter = Arc::new(WebMediaPlayerAdapter::new_with_auth(
            latest.sync.web_port,
            Some(Arc::clone(&self.wake_notify)),
            Some(auth_bridge),
        ));
        let _ = web_adapter.start().await;

        let media_player = Arc::new(MultiMediaPlayerAdapter::new(vec![
            vlc_adapter.clone(),
            mpc_adapter.clone(),
            mpv_adapter.clone(),
            desktop_adapter.clone(),
            web_adapter.clone(),
        ]));

        let me_for_discord = Arc::downgrade(self);
        let discord_adapter = Arc::new(DiscordPresenceAdapter::new(
            latest.discord.clone(),
            Some(Arc::new(move || {
                if let Some(mgr) = me_for_discord.upgrade() {
                    if let Ok(guard) = mgr.running.try_lock() {
                        if let Some(ref rt) = *guard {
                            rt.orchestrator.notify_health_changed();
                        }
                    }
                }
            })),
        ));

        {
            let mut handles = self
                .health_handles
                .write()
                .expect("health handles lock poisoned");
            handles.vlc = Some(Arc::clone(&vlc_adapter));
            handles.mpc = Some(Arc::clone(&mpc_adapter));
            handles.mpv = Some(Arc::clone(&mpv_adapter));
            handles.desktop = Some(Arc::clone(&desktop_adapter));
            handles.web = Some(Arc::clone(&web_adapter));
            handles.discord = Some(Arc::clone(&discord_adapter));
        }

        let config_store = Arc::clone(&self.config_store);
        let health_handles = Arc::clone(&self.health_handles);
        let get_health: Arc<dyn Fn() -> ServiceHealth + Send + Sync> = Arc::new(move || {
            let s = config_store.get_settings();
            let h = health_handles.read().expect("health handles lock poisoned");
            build_health_from(&s, &h, None)
        });

        let rate_limit = Arc::clone(&self.rate_limit);
        let get_rate_limit: Arc<dyn Fn() -> crate::domain::models::RateLimitInfo + Send + Sync> =
            Arc::new(move || rate_limit.get_info());

        let snapshot_tx = self.snapshot_tx.clone();
        let on_snapshot_change: SnapshotCallback = Arc::new(move |snap| {
            let _ = snapshot_tx.send(snap.clone());
        });

        let orchestrator = SyncOrchestrator::new(OrchestratorDeps {
            media_player,
            presence_service: discord_adapter.clone(),
            title_parser: self.title_parser.clone(),
            media_resolver: Arc::clone(&self.media_resolver),
            sync_progress: Arc::clone(&self.sync_progress),
            build_presence: Arc::clone(&self.build_presence),
            settings_rx: self.settings_tx.subscribe(),
            get_health,
            get_rate_limit,
            wake_notify: Arc::clone(&self.wake_notify),
            on_snapshot_change: Some(on_snapshot_change),
            max_sync_history: Defaults::MAX_SYNC_HISTORY,
            mapping_store: Some(Arc::clone(&self.mapping_store)),
            history_store: Some(Arc::clone(&self.history_store)),
        });

        let mut rate_rx = self.rate_limit.subscribe();
        let orch_for_rate = Arc::downgrade(&orchestrator);
        let rate_task = tokio::spawn(async move {
            while rate_rx.changed().await.is_ok() {
                if let Some(orch) = orch_for_rate.upgrade() {
                    orch.notify_health_changed();
                } else {
                    break;
                }
            }
        });

        orchestrator.start(latest.sync.poll_interval_ms).await;

        *self.running.lock().await = Some(RunningServices {
            vlc_adapter,
            mpc_adapter,
            mpv_adapter,
            desktop_adapter,
            web_adapter,
            discord_adapter,
            orchestrator,
            forwarder_tasks: vec![rate_task],
        });

        Ok(())
    }

    pub async fn stop(&self) {
        let maybe_running = self.running.lock().await.take();
        {
            let mut handles = self
                .health_handles
                .write()
                .expect("health handles lock poisoned");
            handles.vlc = None;
            handles.mpc = None;
            handles.mpv = None;
            handles.desktop = None;
            handles.web = None;
            handles.discord = None;
        }

        if let Some(rt) = maybe_running {
            info!("[ServiceManager] Stopping backend services...");
            for task in rt.forwarder_tasks {
                task.abort();
            }
            rt.orchestrator.stop().await;
            rt.web_adapter.stop().await;
            let _ = rt.discord_adapter.disconnect().await;
        }
    }

    pub async fn restart(self: &Arc<Self>) -> AppResult<()> {
        self.stop().await;
        self.start().await
    }

    /// Updates settings and applies granular hot-reload only to subsystems whose configuration changed.
    pub async fn update_settings(&self, patch: AppSettingsPatch) -> AppResult<AppSettings> {
        let prev = self.config_store.get_settings();
        let updated = self.config_store.update_settings(patch)?;
        let _ = self.settings_tx.send(updated.clone());

        if prev.anilist != updated.anilist {
            self.ani_list_client
                .set_access_token(updated.anilist.access_token.clone());
            if prev.anilist.user_key() != updated.anilist.user_key()
                || prev.anilist.access_token != updated.anilist.access_token
            {
                self.media_resolver.clear_caches();
            }
        }

        let (vlc, mpc, mpv, desktop, web, discord, orch) = {
            let guard = self.running.lock().await;
            match guard.as_ref() {
                Some(rt) => (
                    Some(Arc::clone(&rt.vlc_adapter)),
                    Some(Arc::clone(&rt.mpc_adapter)),
                    Some(Arc::clone(&rt.mpv_adapter)),
                    Some(Arc::clone(&rt.desktop_adapter)),
                    Some(Arc::clone(&rt.web_adapter)),
                    Some(Arc::clone(&rt.discord_adapter)),
                    Some(Arc::clone(&rt.orchestrator)),
                ),
                None => (None, None, None, None, None, None, None),
            }
        };

        if prev.vlc != updated.vlc {
            if let Some(ref vlc) = vlc {
                vlc.update_config(updated.vlc.clone(), updated.sync.poll_interval_ms);
            }
        } else if prev.sync.poll_interval_ms != updated.sync.poll_interval_ms {
            if let Some(ref vlc) = vlc {
                vlc.update_poll_base(updated.sync.poll_interval_ms);
            }
        }

        if prev.players != updated.players {
            if let Some(ref mpc) = mpc {
                mpc.update_config(
                    MpcConfig {
                        enabled: updated.players.mpc_enabled,
                        host: updated.players.mpc_host.clone(),
                        port: updated.players.mpc_port,
                    },
                    updated.sync.poll_interval_ms,
                );
            }
            if let Some(ref mpv) = mpv {
                mpv.update_config(
                    MpvConfig {
                        enabled: updated.players.mpv_enabled,
                        ipc_path: updated.players.mpv_ipc_path.clone(),
                    },
                    updated.sync.poll_interval_ms,
                );
            }
            if let Some(ref desktop) = desktop {
                desktop.set_enabled(updated.players.desktop_players_enabled);
            }
        } else if prev.sync.poll_interval_ms != updated.sync.poll_interval_ms {
            if let Some(ref mpc) = mpc {
                mpc.update_poll_base(updated.sync.poll_interval_ms);
            }
            if let Some(ref mpv) = mpv {
                mpv.update_poll_base(updated.sync.poll_interval_ms);
            }
        }

        if prev.sync.web_port != updated.sync.web_port {
            if let Some(ref web) = web {
                web.restart_with_port(updated.sync.web_port).await?;
            }
        }

        if prev.discord != updated.discord {
            if let Some(ref discord) = discord {
                discord.reconfigure(updated.discord.clone()).await;
            }
        }

        if let Some(ref orch) = orch {
            orch.notify_health_changed();
            if prev.vlc != updated.vlc
                || prev.players != updated.players
                || prev.anilist != updated.anilist
                || prev.sync.threshold_percent != updated.sync.threshold_percent
                || prev.sync.auto_sync_paused != updated.sync.auto_sync_paused
            {
                orch.trigger_immediate_poll();
            }
        } else {
            let _ = self.snapshot_tx.send(self.get_snapshot().await);
        }

        Ok(updated)
    }

    pub async fn start_login(&self) -> AppResult<String> {
        self.auth_service.start_login().await
    }

    pub async fn complete_token_login(&self, raw_token_or_url: &str) -> AppResult<AuthProfile> {
        let profile = self
            .auth_service
            .complete_token_login(raw_token_or_url)
            .await?;
        let latest = self.config_store.get_settings();
        let _ = self.settings_tx.send(latest);
        self.notify_health_changed().await;
        if let Some(ref rt) = *self.running.lock().await {
            rt.orchestrator.trigger_immediate_poll();
        }
        if let Some(ref cb) = self.on_auth_completed {
            cb();
        }
        Ok(profile)
    }

    pub async fn logout(&self) -> AppResult<()> {
        self.auth_service.logout()?;
        let latest = self.config_store.get_settings();
        let _ = self.settings_tx.send(latest);
        self.notify_health_changed().await;
        Ok(())
    }

    pub async fn manual_sync(&self) -> AppResult<Option<SyncProgressResult>> {
        let orch = {
            let guard = self.running.lock().await;
            guard.as_ref().map(|rt| Arc::clone(&rt.orchestrator))
        };
        match orch {
            Some(o) => o.manual_sync().await,
            None => Ok(None),
        }
    }

    pub async fn search_media(&self, query: &str) -> AppResult<Vec<MediaInfo>> {
        self.media_resolver.search_media(query).await
    }

    pub async fn override_current_media(
        &self,
        media_id: i64,
        episode_offset: i32,
        remember_mapping: bool,
    ) -> AppResult<AppSnapshot> {
        let orch = {
            let guard = self.running.lock().await;
            guard.as_ref().map(|rt| Arc::clone(&rt.orchestrator))
        }
        .ok_or_else(|| AppError::Validation("Background services are not running.".to_string()))?;
        orch.override_current_media(media_id, episode_offset, remember_mapping)
            .await
    }

    pub async fn undo_sync(&self, history_id: &str) -> AppResult<SyncProgressResult> {
        let orch = {
            let guard = self.running.lock().await;
            guard.as_ref().map(|rt| Arc::clone(&rt.orchestrator))
        }
        .ok_or_else(|| AppError::Validation("Background services are not running.".to_string()))?;
        orch.undo_sync(history_id).await
    }

    pub async fn set_auto_sync_paused(&self, paused: bool) -> AppResult<AppSettings> {
        self.update_settings(AppSettingsPatch {
            sync: Some(SyncPreferencesPatch {
                auto_sync_paused: Some(paused),
                ..Default::default()
            }),
            ..Default::default()
        })
        .await
    }

    pub fn list_title_mappings(&self) -> Vec<TitleMappingRule> {
        self.mapping_store.list()
    }

    pub async fn delete_title_mapping(&self, key: &str) -> AppResult<Vec<TitleMappingRule>> {
        let remaining = self.mapping_store.delete(key)?;
        if let Some(ref rt) = *self.running.lock().await {
            rt.orchestrator.trigger_immediate_poll();
        }
        Ok(remaining)
    }

    pub async fn get_user_library(&self, force_refresh: bool) -> AppResult<UserLibraryResponse> {
        let settings = self.config_store.get_settings();
        if !settings.anilist.is_authenticated() {
            return Err(AppError::NotAuthenticated);
        }
        let user_key = settings
            .anilist
            .user_key()
            .ok_or(AppError::NotAuthenticated)?;
        let mut entries = self
            .media_resolver
            .get_user_list(Some(&user_key), force_refresh)
            .await?;
        entries.sort_by(|a, b| {
            b.updated_at
                .unwrap_or(0)
                .cmp(&a.updated_at.unwrap_or(0))
                .then_with(|| a.media.title.to_lowercase().cmp(&b.media.title.to_lowercase()))
        });
        Ok(UserLibraryResponse {
            entries,
            score_format: self.ani_list_client.score_format(),
        })
    }

    pub async fn update_library_entry(
        &self,
        input: UpdateLibraryEntryInput,
    ) -> AppResult<UserMediaListEntry> {
        let settings = self.config_store.get_settings();
        if !settings.anilist.is_authenticated() {
            return Err(AppError::NotAuthenticated);
        }
        let user_key = settings
            .anilist
            .user_key()
            .ok_or(AppError::NotAuthenticated)?;

        let existing = self
            .media_resolver
            .get_user_list(Some(&user_key), false)
            .await?
            .into_iter()
            .find(|e| e.media_id == input.media_id);

        let media = match existing.as_ref() {
            Some(entry) => entry.media.clone(),
            None => self
                .media_resolver
                .resolve_by_id(input.media_id, Some(&user_key))
                .await?
                .ok_or_else(|| {
                    AppError::NotFound(format!("Could not find media ID {}.", input.media_id))
                })?
                .media,
        };

        let clamped_progress = input.progress.map(|p| match media.episodes {
            Some(total) if total > 0 => p.min(total),
            _ => p,
        });
        let clamped_score = input.score_raw.map(|s| s.min(100));

        let next_status = if let Some(explicit) = input.status {
            Some(explicit)
        } else if let Some(prog) = clamped_progress {
            if media.episodes.is_some_and(|total| total > 0 && prog >= total) {
                Some(MediaListStatus::Completed)
            } else if existing
                .as_ref()
                .is_none_or(|e| e.status == MediaListStatus::Planning && prog > 0)
            {
                Some(MediaListStatus::Current)
            } else {
                None
            }
        } else {
            None
        };

        let today = current_fuzzy_date();
        let has_started = existing
            .as_ref()
            .and_then(|e| e.started_at.as_ref())
            .is_some_and(FuzzyDate::is_populated);
        let has_completed = existing
            .as_ref()
            .and_then(|e| e.completed_at.as_ref())
            .is_some_and(FuzzyDate::is_populated);

        let mut dates = SaveProgressDates::default();
        if clamped_progress.is_some_and(|p| p > 0) && !has_started {
            dates.started_at = Some(today.clone());
        }
        if next_status == Some(MediaListStatus::Completed) && !has_completed {
            dates.completed_at = Some(today);
        }

        let saved = self
            .ani_list_client
            .update_list_entry(
                input.media_id,
                clamped_progress,
                next_status,
                clamped_score,
                (!dates.is_empty()).then_some(dates.clone()),
            )
            .await?;

        let updated_started = saved
            .started_at
            .or(dates.started_at)
            .or_else(|| existing.as_ref().and_then(|e| e.started_at.clone()));
        let updated_completed = saved
            .completed_at
            .or(dates.completed_at)
            .or_else(|| existing.as_ref().and_then(|e| e.completed_at.clone()));
        let effective_score = if input.score_raw.is_some() {
            saved.score_raw.or(clamped_score.filter(|&v| v > 0))
        } else {
            existing.as_ref().and_then(|e| e.score_raw)
        };

        self.media_resolver.update_cached_entry_full(
            Some(&user_key),
            &media,
            saved.progress,
            saved.status,
            effective_score,
            input.score_raw.is_some(),
            updated_started.clone(),
            updated_completed.clone(),
        );

        let now_sec = crate::infrastructure::cache::now_epoch_ms() / 1000;
        Ok(UserMediaListEntry {
            media_id: input.media_id,
            progress: saved.progress,
            status: saved.status,
            score_raw: effective_score,
            updated_at: Some(now_sec),
            started_at: updated_started,
            completed_at: updated_completed,
            media,
        })
    }

    pub async fn test_vlc_connection(&self, vlc: &VlcSettings) -> VlcTestResult {
        if let Some(ref rt) = *self.running.lock().await {
            rt.vlc_adapter.reset_backoff();
        }
        VlcPlayerAdapter::test_connection(&self.http, vlc).await
    }

    pub async fn get_snapshot(&self) -> AppSnapshot {
        let orch = {
            let guard = self.running.lock().await;
            guard.as_ref().map(|rt| Arc::clone(&rt.orchestrator))
        };
        if let Some(o) = orch {
            return o.get_snapshot();
        }

        let settings = self.config_store.get_settings();
        let handles = self
            .health_handles
            .read()
            .expect("health handles lock poisoned");
        AppSnapshot {
            health: build_health_from(&settings, &handles, None),
            now_playing: None,
            rate_limit: self.rate_limit.get_info(),
            sync_history: self.history_store.load(),
            auto_sync_paused: settings.sync.auto_sync_paused,
        }
    }

    async fn notify_health_changed(&self) {
        let orch = {
            let guard = self.running.lock().await;
            guard.as_ref().map(|rt| Arc::clone(&rt.orchestrator))
        };
        if let Some(o) = orch {
            o.notify_health_changed();
        } else {
            let snap = self.get_snapshot().await;
            let _ = self.snapshot_tx.send(snap);
        }
    }
}

struct ServiceAuthCallbackBridge {
    manager: Weak<ServiceManager>,
}

#[async_trait]
impl AuthCallbackHandler for ServiceAuthCallbackBridge {
    fn current_nonce(&self) -> Option<String> {
        let mgr = self.manager.upgrade()?;
        mgr.auth_service.current_nonce()
    }

    async fn complete_callback(&self, nonce: &str, raw_token: &str) -> AppResult<AuthProfile> {
        let mgr = self
            .manager
            .upgrade()
            .ok_or_else(|| AppError::Auth("Service manager is not active.".to_string()))?;
        if !mgr.auth_service.consume_nonce(nonce) {
            return Err(AppError::Auth(
                "Invalid or expired login session. Please start login again from the app."
                    .to_string(),
            ));
        }
        mgr.complete_token_login(raw_token).await
    }
}

fn build_health_from(
    settings: &AppSettings,
    handles: &HealthHandles,
    _unused: Option<()>,
) -> ServiceHealth {
    let vlc_health = handles
        .vlc
        .as_ref()
        .map(|a| a.get_health_status())
        .unwrap_or(HealthSnapshot {
            status: ConnectionStatus::Offline,
            message: "VLC monitor inactive".to_string(),
        });

    let web_health = handles
        .web
        .as_ref()
        .map(|a| a.get_health_status())
        .unwrap_or(HealthSnapshot {
            status: ConnectionStatus::Offline,
            message: "Web server offline".to_string(),
        });

    let discord_health = handles
        .discord
        .as_ref()
        .map(|a| a.get_health_status())
        .unwrap_or(DiscordHealth {
            status: if settings.discord.enabled {
                ConnectionStatus::Offline
            } else {
                ConnectionStatus::Unconfigured
            },
            message: if settings.discord.enabled {
                "Disconnected".to_string()
            } else {
                "Disabled in settings".to_string()
            },
            username: None,
            enabled: settings.discord.enabled,
        });

    let authenticated = settings.anilist.is_authenticated();
    let profile = settings.anilist.profile();

    let enabled_count = u8::from(settings.players.mpc_enabled)
        + u8::from(settings.players.mpv_enabled)
        + u8::from(settings.players.desktop_players_enabled);
    let players_health = build_external_players_health(settings, handles, enabled_count);

    ServiceHealth {
        vlc: VlcHealth {
            status: vlc_health.status,
            message: vlc_health.message,
            host: settings.vlc.host.clone(),
            port: settings.vlc.port,
        },
        players: players_health,
        web: WebHealth {
            status: web_health.status,
            message: web_health.message,
            port: settings.sync.web_port,
            active_source: handles.web.as_ref().and_then(|w| w.get_active_source()),
        },
        discord: discord_health,
        anilist: AniListHealth {
            status: if authenticated {
                ConnectionStatus::Online
            } else {
                ConnectionStatus::Unconfigured
            },
            authenticated,
            profile,
        },
    }
}

fn build_external_players_health(
    settings: &AppSettings,
    handles: &HealthHandles,
    enabled_count: u8,
) -> ExternalPlayersHealth {
    if let Some(ref mpc) = handles.mpc {
        if mpc.is_connected() {
            let label = match mpc.active_source().as_deref() {
                Some("mpcbe") => "MPC-BE",
                _ => "MPC-HC",
            };
            return ExternalPlayersHealth {
                status: ConnectionStatus::Online,
                message: format!(
                    "Connected to {label} ({}:{})",
                    settings.players.mpc_host, settings.players.mpc_port
                ),
                active_player: Some(label.to_string()),
                enabled_count,
            };
        }
    }

    if let Some(ref mpv) = handles.mpv {
        if mpv.is_connected() {
            return ExternalPlayersHealth {
                status: ConnectionStatus::Online,
                message: "Connected to mpv IPC".to_string(),
                active_player: Some("mpv".to_string()),
                enabled_count,
            };
        }
    }

    if let Some(ref desktop) = handles.desktop {
        if let Some(src) = desktop.active_source() {
            let label = crate::application::formatters::format_source_label(&src);
            return ExternalPlayersHealth {
                status: ConnectionStatus::Online,
                message: format!("Tracking {label}"),
                active_player: Some(label),
                enabled_count,
            };
        }
    }

    if enabled_count == 0 {
        return ExternalPlayersHealth {
            status: ConnectionStatus::Unconfigured,
            message: "Disabled in settings".to_string(),
            active_player: None,
            enabled_count: 0,
        };
    }

    ExternalPlayersHealth {
        status: ConnectionStatus::Online,
        message: "Listening for MPC-HC, mpv, PotPlayer & Windows players".to_string(),
        active_player: None,
        enabled_count,
    }
}
