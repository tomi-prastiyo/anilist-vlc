use crate::application::{
    duration_bucket, BuildPresenceInput, BuildPresenceUseCase, MediaResolverService,
    ResolvedMediaResult, SyncProgressInput, SyncProgressUseCase,
};
use crate::config::defaults::ValidationLimits;
use crate::config::{AppSettings, HistoryStore, TitleMappingStore};
use crate::domain::models::{
    AppSnapshot, MediaInfo, NowPlayingState, ParsedTitle, PlaybackStatus, RateLimitInfo,
    ServiceHealth, SyncHistoryItem, SyncProgressResult, SyncStatus, UserIdentifier,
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
    pub mapping_store: Option<Arc<TitleMappingStore>>,
    pub history_store: Option<Arc<HistoryStore>>,
}

struct TrackingState {
    current_episode_key: String,
    current_base_episode_key: String,
    current_alt_titles: Vec<String>,
    current_resolved: Option<ResolvedMediaResult>,
    current_playback: Option<PlaybackStatus>,
    current_raw_episode: Option<u32>,
    current_episode_num: Option<u32>,
    current_episode_offset: i32,
    current_is_custom_mapped: bool,
    manual_override_base_key: Option<String>,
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
            current_raw_episode: None,
            current_episode_num: None,
            current_episode_offset: 0,
            current_is_custom_mapped: false,
            manual_override_base_key: None,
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
        self.current_raw_episode = None;
        self.current_episode_num = None;
        self.current_episode_offset = 0;
        self.current_is_custom_mapped = false;
        self.manual_override_base_key = None;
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
        let loaded_history = deps
            .history_store
            .as_ref()
            .map(|s| s.load())
            .unwrap_or_default();
        let auto_sync_paused = deps.settings_rx.borrow().sync.auto_sync_paused;
        let initial_snapshot = AppSnapshot {
            health: (deps.get_health)(),
            now_playing: None,
            rate_limit: (deps.get_rate_limit)(),
            sync_history: loaded_history.clone(),
            auto_sync_paused,
        };
        let (snapshot_tx, _) = watch::channel(initial_snapshot.clone());
        let tracking = TrackingState {
            sync_history: loaded_history,
            ..TrackingState::default()
        };

        Arc::new(Self {
            deps,
            tracking: StdMutex::new(tracking),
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
        let auto_sync_paused = self.deps.settings_rx.borrow().sync.auto_sync_paused;
        AppSnapshot {
            health: (self.deps.get_health)(),
            now_playing: st.now_playing.clone(),
            rate_limit: (self.deps.get_rate_limit)(),
            sync_history: st.sync_history.clone(),
            auto_sync_paused,
        }
    }

    pub fn notify_health_changed(&self) {
        self.emit_if_changed(false);
    }

    pub async fn override_current_media(
        &self,
        media_id: i64,
        episode_offset: i32,
        remember_mapping: bool,
    ) -> AppResult<AppSnapshot> {
        let clamped_offset = episode_offset.clamp(
            ValidationLimits::MIN_EPISODE_OFFSET,
            ValidationLimits::MAX_EPISODE_OFFSET,
        );
        let (playback, parsed_title, raw_episode, base_episode_key, alt_titles, year) = {
            let st = self.tracking.lock().expect("tracking lock poisoned");
            (
                st.current_playback.clone(),
                st.current_parsed_title.clone(),
                st.current_raw_episode,
                st.current_base_episode_key.clone(),
                st.current_alt_titles.clone(),
                st.current_year,
            )
        };

        let Some(playback) = playback else {
            return Err(AppError::Validation(
                "Nothing is currently playing.".to_string(),
            ));
        };
        if parsed_title.is_empty() {
            return Err(AppError::Validation(
                "No detected anime title is active to override.".to_string(),
            ));
        }

        let settings = self.deps.settings_rx.borrow().clone();
        let profile = settings.anilist.profile();
        let user_key = settings.anilist.user_key();

        let resolved = self
            .deps
            .media_resolver
            .resolve_by_id(media_id, user_key.as_ref())
            .await?
            .ok_or_else(|| {
                AppError::NotFound(format!("Could not load AniList media ID {media_id}."))
            })?;

        if remember_mapping {
            if let Some(ref store) = self.deps.mapping_store {
                store.upsert(
                    &parsed_title,
                    resolved.media.id,
                    &resolved.media.title,
                    resolved.media.cover_image.clone(),
                    clamped_offset,
                )?;
            }
        }

        let map_sig = self
            .deps
            .mapping_store
            .as_ref()
            .and_then(|s| s.find_for_title(&parsed_title))
            .map(|m| format!("{}:{}", m.media_id, m.episode_offset))
            .unwrap_or_default();
        let alt_key = alt_titles
            .iter()
            .map(|s| s.trim().to_lowercase())
            .collect::<Vec<_>>()
            .join("|");
        let synced_episode_key = format!("{base_episode_key}::{alt_key}::{map_sig}");

        let adjusted_ep = apply_episode_offset(raw_episode, clamped_offset);
        let effective_ep = resolve_effective_episode(adjusted_ep, Some(&resolved.media));

        {
            let mut st = self.tracking.lock().expect("tracking lock poisoned");
            if st.current_base_episode_key == base_episode_key {
                st.current_episode_key = synced_episode_key;
            }
            st.current_resolved = Some(resolved.clone());
            st.current_episode_offset = clamped_offset;
            st.current_is_custom_mapped = remember_mapping;
            st.manual_override_base_key = if remember_mapping {
                None
            } else {
                Some(base_episode_key)
            };
            st.current_episode_num = effective_ep;
            st.auto_sync_attempted = false;

            if settings.sync.auto_sync_paused {
                st.current_sync_status = SyncStatus::Idle;
                st.current_sync_message = Some("Auto-sync paused".to_string());
            } else if raw_episode.is_some() && adjusted_ep.is_none() {
                st.current_sync_status = SyncStatus::Idle;
                st.current_sync_message = Some(
                    "Adjusted episode is below 1 — update Episode Offset.".to_string(),
                );
            } else if effective_ep.is_some() && settings.anilist.is_authenticated() {
                st.current_sync_status = SyncStatus::Pending;
                st.current_sync_message = Some("Match updated — ready to sync".to_string());
            } else {
                st.current_sync_status = SyncStatus::Idle;
                st.current_sync_message = Some("Match updated".to_string());
            }

            st.now_playing = Some(NowPlayingState {
                source: playback.source.clone(),
                raw_title: playback.raw_title.clone(),
                parsed_title: parsed_title.clone(),
                episode: effective_ep,
                time: playback.time,
                length: playback.length,
                state: playback.state,
                media: Some(resolved.media.clone()),
                sync_status: st.current_sync_status,
                sync_message: st.current_sync_message.clone(),
                episode_offset: clamped_offset,
                is_custom_mapped: remember_mapping,
            });
        }

        let parsed_for_presence = ParsedTitle {
            title: parsed_title,
            episode: effective_ep,
            season: None,
            year,
        };
        let activity = self.deps.build_presence.build(BuildPresenceInput {
            playback: &playback,
            parsed: &parsed_for_presence,
            media: Some(&resolved.media),
            profile: profile.as_ref(),
        });
        let _ = self.deps.presence_service.set_activity(activity).await;

        self.emit_if_changed(true);
        Ok(self.get_snapshot())
    }

    pub async fn undo_sync(&self, history_id: &str) -> AppResult<SyncProgressResult> {
        let settings = self.deps.settings_rx.borrow().clone();
        let Some(profile) = settings.anilist.profile() else {
            return Err(AppError::NotAuthenticated);
        };
        let user_key = settings
            .anilist
            .user_key()
            .unwrap_or(UserIdentifier::Username(profile.username));

        let item = {
            let st = self.tracking.lock().expect("tracking lock poisoned");
            st.sync_history
                .iter()
                .find(|entry| entry.id == history_id)
                .cloned()
        }
        .ok_or_else(|| AppError::NotFound("Sync history entry not found.".to_string()))?;

        if item.undone {
            return Err(AppError::Validation(
                "This sync entry was already undone.".to_string(),
            ));
        }

        let result = self
            .deps
            .sync_progress
            .undo_sync(
                item.media_id,
                &item.title,
                item.previous_progress,
                item.previous_status,
                &user_key,
            )
            .await?;

        let history_to_save = {
            let mut st = self.tracking.lock().expect("tracking lock poisoned");
            if let Some(entry) = st.sync_history.iter_mut().find(|e| e.id == history_id) {
                entry.undone = true;
            }
            if st
                .now_playing
                .as_ref()
                .is_some_and(|np| {
                    np.media.as_ref().map(|m| m.id) == Some(item.media_id)
                        && np.episode == Some(item.episode)
                })
            {
                let next_status = SyncStatus::Idle;
                let next_message = Some(format!(
                    "Undid sync (restored to Ep {})",
                    result.episode
                ));
                st.current_sync_status = next_status;
                st.current_sync_message = next_message.clone();
                st.auto_sync_attempted = true;
                if let Some(ref mut np) = st.now_playing {
                    np.sync_status = next_status;
                    np.sync_message = next_message;
                }
            }
            st.sync_history.clone()
        };

        self.persist_history(&history_to_save);
        self.emit_if_changed(true);
        Ok(result)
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

        let Some(mut playback) = playback else {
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
        let polled_at = std::time::Instant::now();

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
        let mapping = self
            .deps
            .mapping_store
            .as_ref()
            .and_then(|s| s.find_for_title(&parsed.title));
        let map_sig = mapping
            .as_ref()
            .map(|m| format!("{}:{}", m.media_id, m.episode_offset))
            .unwrap_or_default();

        let alt_key = playback
            .alt_titles
            .iter()
            .map(|s| s.trim().to_lowercase())
            .collect::<Vec<_>>()
            .join("|");
        let full_episode_key = format!("{base_episode_key}::{alt_key}::{map_sig}");

        let (key_changed, base_changed, prev_resolved_id, has_session_override) = {
            let st = self.tracking.lock().expect("tracking lock poisoned");
            (
                full_episode_key != st.current_episode_key,
                base_episode_key != st.current_base_episode_key,
                st.current_resolved.as_ref().map(|r| r.media.id),
                !base_episode_key.is_empty()
                    && st.manual_override_base_key.as_deref() == Some(base_episode_key.as_str()),
            )
        };

        if key_changed {
            {
                let mut st = self.tracking.lock().expect("tracking lock poisoned");
                st.current_episode_key = full_episode_key;
                st.current_base_episode_key = base_episode_key;
                st.current_alt_titles = playback.alt_titles.clone();
                if base_changed {
                    st.manual_override_base_key = None;
                    st.current_resolved = None;
                    st.current_episode_offset = 0;
                    st.current_is_custom_mapped = false;
                    st.auto_sync_attempted = false;
                    st.current_sync_status = if settings.sync.auto_sync_paused {
                        SyncStatus::Idle
                    } else if parsed.episode.is_some() && settings.anilist.is_authenticated() {
                        SyncStatus::Pending
                    } else {
                        SyncStatus::Idle
                    };
                    st.current_sync_message = settings
                        .sync
                        .auto_sync_paused
                        .then(|| "Auto-sync paused".to_string());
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

            if !parsed.title.is_empty() && (base_changed || !has_session_override) {
                let (resolved, next_offset, next_mapped) = if let Some(rule) = mapping {
                    let res = match self
                        .deps
                        .media_resolver
                        .resolve_by_id(rule.media_id, user_key.as_ref())
                        .await
                    {
                        Ok(res) => res,
                        Err(err) => {
                            warn!("[Orchestrator] Custom mapping resolution failed: {err}");
                            None
                        }
                    };
                    (res, rule.episode_offset, true)
                } else {
                    let res = match self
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
                    (res, 0, false)
                };

                let mut st = self.tracking.lock().expect("tracking lock poisoned");
                let new_resolved_id = resolved.as_ref().map(|r| r.media.id);
                let mapping_changed = st.current_episode_offset != next_offset
                    || st.current_is_custom_mapped != next_mapped;
                if !base_changed && (prev_resolved_id != new_resolved_id || mapping_changed) {
                    st.auto_sync_attempted = false;
                    st.current_sync_status = if settings.sync.auto_sync_paused {
                        SyncStatus::Idle
                    } else if parsed.episode.is_some() && settings.anilist.is_authenticated() {
                        SyncStatus::Pending
                    } else {
                        SyncStatus::Idle
                    };
                    st.current_sync_message = settings
                        .sync
                        .auto_sync_paused
                        .then(|| "Auto-sync paused".to_string());
                }
                st.current_resolved = resolved;
                st.current_episode_offset = next_offset;
                st.current_is_custom_mapped = next_mapped;
            }
        }

        if playback.state == crate::domain::models::PlaybackState::Playing {
            let resolve_elapsed = polled_at.elapsed().as_secs_f64();
            if resolve_elapsed > 0.0 {
                playback.time += resolve_elapsed;
                if playback.length > 0.0 {
                    playback.time = playback.time.min(playback.length);
                }
            }
        }

        let (resolved_snapshot, effective_episode, episode_offset, is_custom_mapped, should_sync_now) =
            {
                let mut st = self.tracking.lock().expect("tracking lock poisoned");
                let resolved_media = st.current_resolved.as_ref().map(|r| &r.media);
                let adjusted_ep = apply_episode_offset(parsed.episode, st.current_episode_offset);
                let effective_ep = resolve_effective_episode(adjusted_ep, resolved_media);

                if settings.sync.auto_sync_paused {
                    if matches!(st.current_sync_status, SyncStatus::Idle | SyncStatus::Pending) {
                        st.current_sync_status = SyncStatus::Idle;
                        st.current_sync_message = Some("Auto-sync paused".to_string());
                    }
                } else {
                    if st.current_sync_message.as_deref() == Some("Auto-sync paused") {
                        st.current_sync_status =
                            if effective_ep.is_some() && settings.anilist.is_authenticated() {
                                SyncStatus::Pending
                            } else {
                                SyncStatus::Idle
                            };
                        st.current_sync_message = None;
                    }
                    if parsed.episode.is_some() && adjusted_ep.is_none() {
                        st.current_sync_status = SyncStatus::Idle;
                        st.current_sync_message = Some(
                            "Adjusted episode is below 1 — update Episode Offset.".to_string(),
                        );
                    } else if st.current_sync_status == SyncStatus::Idle
                        && effective_ep.is_some()
                        && settings.anilist.is_authenticated()
                        && !st.auto_sync_attempted
                    {
                        st.current_sync_status = SyncStatus::Pending;
                    }
                }

                st.current_playback = Some(playback.clone());
                st.current_parsed_title = parsed.title.clone();
                st.current_raw_episode = parsed.episode;
                st.current_episode_num = effective_ep;
                st.current_year = parsed.year;

                let can_auto_sync = !settings.sync.auto_sync_paused
                    && !st.auto_sync_attempted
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

                (
                    st.current_resolved.clone(),
                    effective_ep,
                    st.current_episode_offset,
                    st.current_is_custom_mapped,
                    can_auto_sync,
                )
            };

        let presence_parsed = ParsedTitle {
            title: parsed.title.clone(),
            episode: effective_episode,
            season: parsed.season,
            year: parsed.year,
        };
        let activity = self.deps.build_presence.build(BuildPresenceInput {
            playback: &playback,
            parsed: &presence_parsed,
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
                episode_offset,
                is_custom_mapped,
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
        let history_to_save = {
            let mut st = self.tracking.lock().expect("tracking lock poisoned");
            let mut save_items = None;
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
                    previous_progress: result.previous_progress,
                    previous_status: result.previous_status,
                    undone: false,
                };
                st.sync_history.insert(0, item);
                st.sync_history.truncate(self.deps.max_sync_history);
                save_items = Some(st.sync_history.clone());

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
            save_items
        };

        if let Some(items) = history_to_save {
            self.persist_history(&items);
        }
    }

    fn persist_history(&self, items: &[SyncHistoryItem]) {
        if let Some(ref store) = self.deps.history_store {
            if let Err(err) = store.save(items) {
                warn!("[Orchestrator] Failed to persist sync history: {err}");
            }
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

pub fn apply_episode_offset(parsed_episode: Option<u32>, offset: i32) -> Option<u32> {
    let ep = parsed_episode?;
    let adjusted = i64::from(ep) + i64::from(offset);
    if adjusted >= 1 && adjusted <= i64::from(u32::MAX) {
        Some(adjusted as u32)
    } else {
        None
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
