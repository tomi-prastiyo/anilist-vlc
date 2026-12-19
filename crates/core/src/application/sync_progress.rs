use crate::application::resolver::MediaResolverService;
use crate::config::defaults::Defaults;
use crate::domain::models::{
    FuzzyDate, MediaInfo, MediaListStatus, SaveProgressDates, SyncProgressResult, UserIdentifier,
    UserMediaListEntry,
};
use crate::domain::ports::AnimeClient;
use crate::error::AppResult;
use chrono::{Datelike, Local};
use std::sync::Arc;

pub struct SyncProgressInput<'a> {
    pub media: &'a MediaInfo,
    pub episode: u32,
    pub user: &'a UserIdentifier,
    pub list_entry: Option<UserMediaListEntry>,
    pub force: bool,
}

/// Updates AniList episode progress with downgrade protection, status transitions, and date tracking.
pub struct SyncProgressUseCase {
    ani_list_client: Arc<dyn AnimeClient>,
    media_resolver: Arc<MediaResolverService>,
}

impl SyncProgressUseCase {
    pub fn new(
        ani_list_client: Arc<dyn AnimeClient>,
        media_resolver: Arc<MediaResolverService>,
    ) -> Self {
        Self {
            ani_list_client,
            media_resolver,
        }
    }

    pub fn should_auto_sync(time_seconds: f64, length_seconds: f64, threshold_percent: u8) -> bool {
        if length_seconds < Defaults::MIN_SYNC_DURATION_SECONDS as f64 {
            return false;
        }
        let percent = (time_seconds / length_seconds) * 100.0;
        percent >= f64::from(threshold_percent)
    }

    pub async fn execute(&self, input: SyncProgressInput<'_>) -> AppResult<SyncProgressResult> {
        let today = current_fuzzy_date();
        self.execute_with_date(input, today).await
    }

    pub async fn execute_with_date(
        &self,
        input: SyncProgressInput<'_>,
        today: FuzzyDate,
    ) -> AppResult<SyncProgressResult> {
        let SyncProgressInput {
            media,
            episode,
            user,
            list_entry,
            force,
        } = input;

        let existing = match list_entry {
            Some(entry) => Some(entry),
            None => self
                .media_resolver
                .get_user_list(Some(user), false)
                .await?
                .into_iter()
                .find(|entry| entry.media_id == media.id),
        };

        let previous_progress = existing.as_ref().map(|e| e.progress);
        let previous_status = existing.as_ref().map(|e| e.status);

        if let Some(total_eps) = media.episodes.filter(|&e| e > 0) {
            if episode > total_eps {
                return Ok(SyncProgressResult {
                    synced: false,
                    skipped: true,
                    reason: Some(format!(
                        "Episode {episode} exceeds total episodes ({total_eps}) for \"{}\".",
                        media.title
                    )),
                    media_id: media.id,
                    title: media.title.clone(),
                    episode,
                    status: existing
                        .as_ref()
                        .map(|e| e.status)
                        .unwrap_or(MediaListStatus::Current),
                    previous_progress,
                    previous_status,
                });
            }
        }

        if !force && existing.as_ref().map(|e| e.status) == Some(MediaListStatus::Completed) {
            return Ok(SyncProgressResult {
                synced: false,
                skipped: true,
                reason: Some(
                    "Already marked as Completed on AniList (set status to Repeating to re-track)."
                        .to_string(),
                ),
                media_id: media.id,
                title: media.title.clone(),
                episode,
                status: MediaListStatus::Completed,
                previous_progress,
                previous_status,
            });
        }

        if let Some(ref entry) = existing {
            if !force && entry.status != MediaListStatus::Repeating && episode <= entry.progress {
                return Ok(SyncProgressResult {
                    synced: false,
                    skipped: true,
                    reason: Some(format!(
                        "Episode {episode} is already recorded on AniList ({}).",
                        entry.progress
                    )),
                    media_id: media.id,
                    title: media.title.clone(),
                    episode,
                    status: entry.status,
                    previous_progress,
                    previous_status,
                });
            }
        }

        let next_status = if media
            .episodes
            .is_some_and(|total| total > 0 && episode >= total)
        {
            Some(MediaListStatus::Completed)
        } else if existing
            .as_ref()
            .is_none_or(|e| e.status == MediaListStatus::Planning)
        {
            Some(MediaListStatus::Current)
        } else {
            None
        };

        let is_repeating = existing
            .as_ref()
            .is_some_and(|e| e.status == MediaListStatus::Repeating);
        let has_started_at = existing
            .as_ref()
            .and_then(|e| e.started_at.as_ref())
            .is_some_and(FuzzyDate::is_populated);
        let has_completed_at = existing
            .as_ref()
            .and_then(|e| e.completed_at.as_ref())
            .is_some_and(FuzzyDate::is_populated);

        let mut dates = SaveProgressDates::default();
        if is_repeating {
            let prev_progress = existing.as_ref().map(|e| e.progress).unwrap_or(0);
            if episode == 1 || prev_progress == 0 || !has_started_at {
                dates.started_at = Some(today.clone());
            }
        } else if !has_started_at {
            dates.started_at = Some(today.clone());
        }

        if next_status == Some(MediaListStatus::Completed) && (is_repeating || !has_completed_at) {
            dates.completed_at = Some(today);
        }

        let saved = self
            .ani_list_client
            .save_progress(
                media.id,
                episode,
                next_status,
                (!dates.is_empty()).then_some(dates.clone()),
            )
            .await?;

        let updated_started_at = saved
            .started_at
            .or(dates.started_at)
            .or_else(|| existing.as_ref().and_then(|e| e.started_at.clone()));
        let updated_completed_at = saved
            .completed_at
            .or(dates.completed_at)
            .or_else(|| existing.as_ref().and_then(|e| e.completed_at.clone()));

        self.media_resolver.update_cached_progress(
            Some(user),
            media,
            saved.progress,
            saved.status,
            updated_started_at,
            updated_completed_at,
        );

        Ok(SyncProgressResult {
            synced: true,
            skipped: false,
            reason: None,
            media_id: media.id,
            title: media.title.clone(),
            episode: saved.progress,
            status: saved.status,
            previous_progress,
            previous_status,
        })
    }

    pub async fn undo_sync(
        &self,
        media_id: i64,
        title: &str,
        previous_progress: Option<u32>,
        previous_status: Option<MediaListStatus>,
        user: &UserIdentifier,
    ) -> AppResult<SyncProgressResult> {
        let restore_progress = previous_progress.unwrap_or(0);
        let restore_status = previous_status.unwrap_or(MediaListStatus::Planning);

        let saved = self
            .ani_list_client
            .save_progress(media_id, restore_progress, Some(restore_status), None)
            .await?;

        if let Ok(Some(resolved)) = self.media_resolver.resolve_by_id(media_id, Some(user)).await {
            self.media_resolver.update_cached_progress(
                Some(user),
                &resolved.media,
                saved.progress,
                saved.status,
                saved.started_at,
                saved.completed_at,
            );
        }

        Ok(SyncProgressResult {
            synced: true,
            skipped: false,
            reason: None,
            media_id,
            title: title.to_string(),
            episode: saved.progress,
            status: saved.status,
            previous_progress,
            previous_status,
        })
    }
}

pub fn current_fuzzy_date() -> FuzzyDate {
    let now = Local::now();
    FuzzyDate {
        year: Some(now.year()),
        month: Some(now.month()),
        day: Some(now.day()),
    }
}
