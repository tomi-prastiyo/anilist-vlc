use crate::domain::models::{
    AuthProfile, DiscordHealth, HealthSnapshot, MediaInfo, MediaListStatus, ParsedTitle,
    PlaybackStatus, SaveProgressDates, SavedProgress, ScoreFormat, UserIdentifier,
    UserMediaListEntry,
};
use crate::domain::presence::DiscordActivity;
use crate::error::AppResult;
use async_trait::async_trait;
use std::collections::HashMap;

#[async_trait]
pub trait AnimeClient: Send + Sync {
    fn set_access_token(&self, token: String);
    async fn get_viewer(&self, token_override: Option<&str>) -> AppResult<AuthProfile>;
    async fn get_user_anime_list(
        &self,
        user: &UserIdentifier,
    ) -> AppResult<Vec<UserMediaListEntry>>;
    async fn search_anime(&self, query: &str) -> AppResult<Vec<MediaInfo>>;

    async fn get_media_by_id(&self, _media_id: i64) -> AppResult<Option<MediaInfo>> {
        Ok(None)
    }

    /// Executes multiple search queries; implementations can override this to batch via GraphQL aliases.
    async fn search_anime_batch(&self, queries: &[String]) -> AppResult<Vec<MediaInfo>> {
        let mut seen = HashMap::new();
        let mut out = Vec::new();
        for query in queries {
            for item in self.search_anime(query).await? {
                if seen.insert(item.id, ()).is_none() {
                    out.push(item);
                }
            }
        }
        Ok(out)
    }

    async fn save_progress(
        &self,
        media_id: i64,
        progress: u32,
        status: Option<MediaListStatus>,
        dates: Option<SaveProgressDates>,
    ) -> AppResult<SavedProgress>;

    fn score_format(&self) -> ScoreFormat {
        ScoreFormat::Point10
    }

    async fn update_list_entry(
        &self,
        media_id: i64,
        progress: Option<u32>,
        status: Option<MediaListStatus>,
        _score_raw: Option<u32>,
        dates: Option<SaveProgressDates>,
    ) -> AppResult<SavedProgress> {
        self.save_progress(media_id, progress.unwrap_or(0), status, dates)
            .await
    }
}

#[async_trait]
pub trait AuthService: Send + Sync {
    async fn start_login(&self) -> AppResult<String>;
    async fn complete_token_login(&self, raw_token_or_url: &str) -> AppResult<AuthProfile>;
    async fn verify_session(&self) -> AppResult<Option<AuthProfile>>;
    fn logout(&self) -> AppResult<()>;
}

#[async_trait]
pub trait AuthCallbackHandler: Send + Sync {
    fn current_nonce(&self) -> Option<String>;
    async fn complete_callback(&self, nonce: &str, raw_token: &str) -> AppResult<AuthProfile>;
}

#[async_trait]
pub trait MediaPlayerAdapter: Send + Sync {
    async fn get_playback_status(&self) -> AppResult<Option<PlaybackStatus>>;
    fn get_health_status(&self) -> HealthSnapshot;
}

#[async_trait]
pub trait PresenceService: Send + Sync {
    async fn connect(&self) -> AppResult<()>;
    async fn disconnect(&self) -> AppResult<()>;
    async fn set_activity(&self, activity: DiscordActivity) -> AppResult<()>;
    async fn clear_activity(&self) -> AppResult<()>;
    fn get_health_status(&self) -> DiscordHealth;
}

pub trait TitleParser: Send + Sync {
    fn parse(&self, raw_title: &str, episode_hint: Option<&str>) -> ParsedTitle;
}

#[async_trait]
pub trait TitleTranslator: Send + Sync {
    async fn to_english(&self, title: &str) -> String;
}
