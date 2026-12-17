use crate::application::{
    duration_bucket, BuildPresenceInput, BuildPresenceUseCase, MediaResolverService,
    ResolvedMediaResult, SyncProgressInput, SyncProgressUseCase,
};
use crate::config::AppSettings;
use crate::domain::models::{
    AppSnapshot, MediaInfo, NowPlayingState, PlaybackStatus, RateLimitInfo, ServiceHealth,
    SyncHistoryItem, SyncProgressResult, SyncStatus, UserIdentifier,
};
use crate::domain::ports::{MediaPlayerAdapter, PresenceService, TitleParser};
use crate::error::{AppError, AppResult};
use crate::infrastructure::cache::now_epoch_ms;
use std::sync::{Arc, Mutex as StdMutex};
use std::time::Duration;
use tokio::sync::{oneshot, watch, Mutex as AsyncMutex, Notify};
use tokio::task::JoinHandle;
use tracing::{error, info, warn};

pub type SnapshotCallback = Arc<dyn Fn(&AppSnapshot) + Send + Sync>;

pub struct OrchestratorDeps {
    pub media_player: Arc<dyn MediaPlayerAdapter>,
    pub presence_service: Arc<dyn PresenceService>,
    pub title_parser: Arc<dyn TitleParser>,
    pub media_resolver: Arc<MediaResolverService>,
    pub sync_progress: Arc<SyncProgressUseCase>,
    pub build_presence: Arc<BuildPresenceUseCase>,
    pub settings_rx: watch::Receiver<AppSettings>,
    pub get_health: Arc<dyn Fn() -> ServiceHealth + Send + Sync>,
    pub get_rate_limit: Arc<dyn Fn() -> RateLimitInfo + Send + Sync>,
    pub wake_notify: Arc<Notify>,
    pub on_snapshot_change: Option<SnapshotCallback>,
    pub max_sync_history: usize,
}

struct TrackingState {
    current_episode_key: String,
    current_base_episode_key: String,
    current_alt_titles: Vec<String>,
    current_resolved: Option<ResolvedMediaResult>,
    current_playback: Option<PlaybackStatus>,
    current_episode_num: Option<u32>,
    current_parsed_title: String,
    current_year: Option<u32>,
    current_sync_status: SyncStatus,
    current_sync_message: Option<String>,
    auto_sync_attempted: bool,
    sync_history: Vec<SyncHistoryItem>,
    now_playing: Option<NowPlayingState>,
}

impl Default for TrackingState {
    fn default() -> Self {
        Self {
            current_episode_key: String::new(),
            current_base_episode_key: String::new(),
            current_alt_titles: Vec::new(),
            current_resolved: None,
            current_playback: None,
            current_episode_num: None,
            current_parsed_title: String::new(),
            current_year: None,
            current_sync_status: SyncStatus::Idle,
            current_sync_message: None,
            auto_sync_attempted: false,
            sync_history: Vec::new(),
            now_playing: None,
        }
    }
}

impl TrackingState {
    fn reset_playback(&mut self) {
        self.now_playing = None;
        self.current_playback = None;
        self.current_episode_key.clear();
        self.current_base_episode_key.clear();
        self.current_alt_titles.clear();
        self.current_resolved = None;
        self.current_episode_num = None;
        self.current_parsed_title.clear();
        self.current_year = None;
        self.current_sync_status = SyncStatus::Idle;
        self.current_sync_message = None;
        self.auto_sync_attempted = false;
    }
}

struct LoopHandle {
    shutdown_tx: Option<oneshot::Sender<()>>,
    join_handle: JoinHandle<()>,
}

/// Event-driven playback polling and sync/presence orchestrator.
pub struct SyncOrchestrator {
    deps: OrchestratorDeps,
    tracking: StdMutex<TrackingState>,
    tick_lock: AsyncMutex<()>,
    last_snapshot: StdMutex<Option<AppSnapshot>>,
    snapshot_tx: watch::Sender<AppSnapshot>,
    loop_handle: AsyncMutex<Option<LoopHandle>>,
}

impl SyncOrchestrator {
    pub fn new(deps: OrchestratorDeps) -> Arc<Self> {
        let initial_snapshot = AppSnapshot {
            health: (deps.get_health)(),
            now_playing: None,
            rate_limit: (deps.get_rate_limit)(),
            sync_history: Vec::new(),
        };
        let (snapshot_tx, _) = watch::channel(initial_snapshot.clone());

        Arc::new(Self {
            deps,
            tracking: StdMutex::new(TrackingState::default()),
            tick_lock: AsyncMutex::new(()),
            last_snapshot: StdMutex::new(Some(initial_snapshot)),
            snapshot_tx,
            loop_handle: AsyncMutex::new(None),
        })
    }

    pub fn subscribe_snapshots(&self) -> watch::Receiver<AppSnapshot> {
        self.snapshot_tx.subscribe()
    }

    pub async fn start(self: &Arc<Self>, poll_interval_ms: u64) {
        self.stop().await;

        let presence = Arc::clone(&self.deps.presence_service);
        let me_for_presence = Arc::clone(self);
        tokio::spawn(async move {
            let _ = presence.connect().await;
            me_for_presence.emit_if_changed(false);
        });

        self.tick().await;

        let (shutdown_tx, mut shutdown_rx) = oneshot::channel::<()>();
        let me = Arc::clone(self);
        let mut settings_rx = self.deps.settings_rx.clone();
        let wake_notify = Arc::clone(&self.deps.wake_notify);

        let join_handle = tokio::spawn(async move {
            let mut active_ms = poll_interval_ms.max(1000);
            let mut interval = tokio::time::interval(Duration::from_millis(active_ms));
            interval.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);
            // Consume the immediate initial tick since `self.tick()` already ran above.
            interval.tick().await;

            loop {
                tokio::select! {
                    _ = &mut shutdown_rx => break,
                    _ = interval.tick() => {
                        me.tick().await;
                    }
                    _ = wake_notify.notified() => {
                        me.tick().await;
                    }
                    changed = settings_rx.changed() => {
                        if changed.is_err() {
                            break;
                        }
                        let new_ms = settings_rx.borrow().sync.poll_interval_ms.max(1000);
                        if new_ms != active_ms {
                            active_ms = new_ms;
                            interval = tokio::time::interval(Duration::from_millis(active_ms));
                            interval.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);
                            interval.tick().await;
                        }
                        me.tick().await;
                    }
                }
            }
        });

        *self.loop_handle.lock().await = Some(LoopHandle {
            shutdown_tx: Some(shutdown_tx),
            join_handle,
        });
    }

    pub async fn stop(&self) {
        if let Some(mut handle) = self.loop_handle.lock().await.take() {
            if let Some(tx) = handle.shutdown_tx.take() {
                let _ = tx.send(());
            }
            let _ = tokio::time::timeout(Duration::from_secs(2), handle.join_handle).await;
        }

        {
            let mut st = self.tracking.lock().expect("tracking lock poisoned");
            st.now_playing = None;
            st.current_playback = None;
        }
        self.emit_if_changed(true);
    }

    pub fn trigger_immediate_poll(&self) {
        self.deps.wake_notify.notify_one();
    }

    pub fn get_snapshot(&self) -> AppSnapshot {
        let st = self.tracking.lock().expect("tracking lock poisoned");
        AppSnapshot {
            health: (self.deps.get_health)(),
            now_playing: st.now_playing.clone(),
            rate_limit: (self.deps.get_rate_limit)(),
            sync_history: st.sync_history.clone(),
        }
    }

    pub fn notify_health_changed(&self) {
        self.emit_if_changed(false);
    }

    pub async fn manual_sync(&self) -> AppResult<Option<SyncProgressResult>> {
        let (playback, parsed_title, alt_titles, existing_resolved, existing_episode, year) = {
            let st = self.tracking.lock().expect("tracking lock poisoned");
            (
                st.current_playback.clone(),
                st.current_parsed_title.clone(),
                st.current_alt_titles.clone(),
                st.current_resolved.clone(),
                st.current_episode_num,
                st.current_year,
            )
        };

        let Some(playback) = playback else {
            return Ok(None);
        };
        if parsed_title.is_empty() {
            return Ok(None);
        }

        let settings = self.deps.settings_rx.borrow().clone();
        let Some(profile) = settings.anilist.profile() else {
            return Err(AppError::NotAuthenticated);
        };
        let user_key = settings
            .anilist
            .user_key()
            .unwrap_or(UserIdentifier::Username(profile.username.clone()));

        let resolved = match existing_resolved {
            Some(r) => r,
            None => self
                .deps
                .media_resolver
                .resolve_with_alternatives(
                    &parsed_title,
                    &alt_titles,
                    Some(&user_key),
                    existing_episode,
                    Some(playback.length),
                    year,
                )
                .await?
                .ok_or_else(|| {
                    AppError::NotFound(format!("Could not find \"{parsed_title}\" on AniList."))
                })?,
        };

        let Some(effective_episode) =
            resolve_effective_episode(existing_episode, Some(&resolved.media))
        else {
            return Err(AppError::Validation(
                "Could not detect an episode number for this title.".to_string(),
            ));
        };

        {
            let mut st = self.tracking.lock().expect("tracking lock poisoned");
            st.current_resolved = Some(resolved.clone());
            st.current_episode_num = Some(effective_episode);
        }

        let result = self
            .deps
            .sync_progress
            .execute(SyncProgressInput {
                media: &resolved.media,
                episode: effective_episode,
                user: &user_key,
                list_entry: resolved.list_entry,
                force: true,
            })
            .await?;

        self.apply_sync_result(
            &result,
            &playback.source,
            resolved.media.cover_image.as_deref(),
        );
        self.emit_if_changed(true);
        Ok(Some(result))
    }

    pub async fn tick(&self) {
        let Ok(_poll_guard) = self.tick_lock.try_lock() else {
            return;
        };

        let playback = match self.deps.media_player.get_playback_status().await {
            Ok(pb) => pb,
            Err(err) => {
                error!("[Orchestrator] Poll playback error: {err}");
                return;
            }
        };

        let Some(playback) = playback else {
            let had_now_playing = {
                let mut st = self.tracking.lock().expect("tracking lock poisoned");
                if st.now_playing.is_some() {
                    st.reset_playback();
                    true
                } else {
                    false
                }
            };
            if had_now_playing {
                let _ = self.deps.presence_service.clear_activity().await;
            }
            self.emit_if_changed(false);
            return;
        };

        let parsed = self
            .deps
            .title_parser
            .parse(&playback.raw_title, playback.episode_hint.as_deref());
        let settings = self.deps.settings_rx.borrow().clone();
        let profile = settings.anilist.profile();
        let user_key = settings.anilist.user_key();
        let auth_key = user_key
            .as_ref()
            .map(UserIdentifier::cache_key)
            .unwrap_or_default();

        let bucket = duration_bucket(parsed.episode, Some(playback.length));
        let base_episode_key = format!(
            "{}::{}::{}::{}::{}",
            parsed.title.to_lowercase(),
            parsed.episode.map_or_else(String::new, |e| e.to_string()),
            bucket,
            parsed.year.map_or_else(String::new, |y| y.to_string()),
            auth_key
        );
        let alt_key = playback
            .alt_titles
            .iter()
            .map(|s| s.trim().to_lowercase())
            .collect::<Vec<_>>()
            .join("|");
        let full_episode_key = format!("{base_episode_key}::{alt_key}");

        let (key_changed, base_changed, prev_resolved_id) = {
            let st = self.tracking.lock().expect("tracking lock poisoned");
            (
                full_episode_key != st.current_episode_key,
                base_episode_key != st.current_base_episode_key,
                st.current_resolved.as_ref().map(|r| r.media.id),
            )
        };

        if key_changed {
            {
                let mut st = self.tracking.lock().expect("tracking lock poisoned");
                st.current_episode_key = full_episode_key;
                st.current_base_episode_key = base_episode_key;
                st.current_alt_titles = playback.alt_titles.clone();
                if base_changed {
                    st.current_resolved = None;
                    st.auto_sync_attempted = false;
                    st.current_sync_status =
                        if parsed.episode.is_some() && settings.anilist.is_authenticated() {
                            SyncStatus::Pending
                        } else {
                            SyncStatus::Idle
                        };
                    st.current_sync_message = None;
                }
            }

            if base_changed {
                let year_label = parsed.year.map_or_else(String::new, |y| format!(" ({y})"));
                let ep_label = parsed
                    .episode
                    .map_or_else(String::new, |e| format!(" Ep {e}"));
                info!(
                    "[Orchestrator] Detected ({}): \"{}\"{}{}",
                    playback.source, parsed.title, year_label, ep_label
                );
            }

            if !parsed.title.is_empty() {
                let resolved = match self
                    .deps
                    .media_resolver
                    .resolve_with_alternatives(
                        &parsed.title,
                        &playback.alt_titles,
                        user_key.as_ref(),
                        parsed.episode,
                        Some(playback.length),
                        parsed.year,
                    )
                    .await
                {
                    Ok(res) => res,
                    Err(err) => {
                        warn!("[Orchestrator] Media resolution failed: {err}");
                        None
                    }
                };

                let mut st = self.tracking.lock().expect("tracking lock poisoned");
                let new_resolved_id = resolved.as_ref().map(|r| r.media.id);
                if !base_changed && prev_resolved_id != new_resolved_id {
                    st.auto_sync_attempted = false;
                    st.current_sync_status =
                        if parsed.episode.is_some() && settings.anilist.is_authenticated() {
                            SyncStatus::Pending
                        } else {
                            SyncStatus::Idle
                        };
                    st.current_sync_message = None;
                }
                st.current_resolved = resolved;
            }
        }

        let (resolved_snapshot, effective_episode, should_sync_now) = {
            let mut st = self.tracking.lock().expect("tracking lock poisoned");
            let resolved_media = st.current_resolved.as_ref().map(|r| &r.media);
            let effective_ep = resolve_effective_episode(parsed.episode, resolved_media);

            if st.current_sync_status == SyncStatus::Idle
                && effective_ep.is_some()
                && settings.anilist.is_authenticated()
            {
                st.current_sync_status = SyncStatus::Pending;
            }

            st.current_playback = Some(playback.clone());
            st.current_parsed_title = parsed.title.clone();
            st.current_episode_num = effective_ep;
            st.current_year = parsed.year;

            let can_auto_sync = !st.auto_sync_attempted
                && effective_ep.is_some()
                && st.current_resolved.is_some()
                && settings.anilist.is_authenticated()
                && profile.is_some()
                && SyncProgressUseCase::should_auto_sync(
                    playback.time,
                    playback.length,
                    settings.sync.threshold_percent,
                );

            if can_auto_sync {
                st.auto_sync_attempted = true;
            }

            (st.current_resolved.clone(), effective_ep, can_auto_sync)
        };

        let activity = self.deps.build_presence.build(BuildPresenceInput {
            playback: &playback,
            parsed: &parsed,
            media: resolved_snapshot.as_ref().map(|r| &r.media),
            profile: profile.as_ref(),
        });
        let _ = self.deps.presence_service.set_activity(activity).await;

        if should_sync_now {
            if let (Some(resolved), Some(ep), Some(user)) = (
                resolved_snapshot.as_ref(),
                effective_episode,
                user_key.as_ref(),
            ) {
                match self
                    .deps
                    .sync_progress
                    .execute(SyncProgressInput {
                        media: &resolved.media,
                        episode: ep,
                        user,
                        list_entry: resolved.list_entry.clone(),
                        force: false,
                    })
                    .await
                {
                    Ok(result) => {
                        self.apply_sync_result(
                            &result,
                            &playback.source,
                            resolved.media.cover_image.as_deref(),
                        );
                    }
                    Err(err) => {
                        let msg = err.to_string();
                        error!("[Orchestrator] Sync error: {msg}");
                        let mut st = self.tracking.lock().expect("tracking lock poisoned");
                        st.current_sync_status = SyncStatus::Error;
                        st.current_sync_message = Some(msg);
                    }
                }
            }
        }

        {
            let mut st = self.tracking.lock().expect("tracking lock poisoned");
            st.now_playing = Some(NowPlayingState {
                source: playback.source,
                raw_title: playback.raw_title,
                parsed_title: parsed.title,
                episode: effective_episode,
                time: playback.time,
                length: playback.length,
                state: playback.state,
                media: resolved_snapshot.map(|r| r.media),
                sync_status: st.current_sync_status,
                sync_message: st.current_sync_message.clone(),
            });
        }

        self.emit_if_changed(false);
    }

    fn apply_sync_result(
        &self,
        result: &SyncProgressResult,
        source: &str,
        cover_image: Option<&str>,
    ) {
        let mut st = self.tracking.lock().expect("tracking lock poisoned");
        if result.synced {
            st.current_sync_status = SyncStatus::Synced;
            st.current_sync_message = Some(format!(
                "Synced Episode {} ({})",
                result.episode, result.status
            ));

            let now_ms = now_epoch_ms();
            let item = SyncHistoryItem {
                id: format!("{}-{}-{now_ms}", result.media_id, result.episode),
                media_id: result.media_id,
                title: result.title.clone(),
                episode: result.episode,
                status: result.status,
                source: source.to_string(),
                synced_at: now_ms,
                cover_image: cover_image.map(ToString::to_string),
            };
            st.sync_history.insert(0, item);
            st.sync_history.truncate(self.deps.max_sync_history);

            info!(
                "[Orchestrator] Synced \"{}\" Ep {} ({})",
                result.title, result.episode, result.status
            );
        } else if result.skipped {
            st.current_sync_status = SyncStatus::Skipped;
            st.current_sync_message = result.reason.clone();
            info!(
                "[Orchestrator] Skipped \"{}\" Ep {}: {}",
                result.title,
                result.episode,
                result.reason.as_deref().unwrap_or("Already up to date")
            );
        }

        let sync_status = st.current_sync_status;
        let sync_message = st.current_sync_message.clone();
        if let Some(ref mut np) = st.now_playing {
            np.sync_status = sync_status;
            np.sync_message = sync_message;
        }
    }

    fn emit_if_changed(&self, force: bool) {
        let snapshot = self.get_snapshot();
        {
            let mut prev = self
                .last_snapshot
                .lock()
                .expect("last snapshot lock poisoned");
            if !force && prev.as_ref() == Some(&snapshot) {
                return;
            }
            *prev = Some(snapshot.clone());
        }

        let _ = self.snapshot_tx.send(snapshot.clone());
        if let Some(ref cb) = self.deps.on_snapshot_change {
            cb(&snapshot);
        }
    }
}

fn resolve_effective_episode(
    parsed_episode: Option<u32>,
    media: Option<&MediaInfo>,
) -> Option<u32> {
    if parsed_episode.is_some() {
        return parsed_episode;
    }
    if let Some(m) = media {
        if m.format == Some(crate::domain::models::MediaFormat::Movie) || m.episodes == Some(1) {
            return Some(1);
        }
    }
    None
}
