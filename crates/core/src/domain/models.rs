use serde::{Deserialize, Serialize};
use std::fmt;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "SCREAMING_SNAKE_CASE")]
pub enum MediaListStatus {
    Current,
    Planning,
    Completed,
    Dropped,
    Paused,
    Repeating,
}

impl MediaListStatus {
    /// Priority ranking when AniList returns duplicate media entries across custom lists.
    pub fn list_priority(self) -> u8 {
        match self {
            Self::Current => 6,
            Self::Repeating => 5,
            Self::Planning => 4,
            Self::Paused => 3,
            Self::Completed => 2,
            Self::Dropped => 1,
        }
    }

    pub fn is_tier1(self) -> bool {
        matches!(self, Self::Current | Self::Repeating | Self::Planning)
    }

    pub fn is_tier2(self) -> bool {
        matches!(self, Self::Completed | Self::Paused)
    }

    pub fn as_str(self) -> &'static str {
        match self {
            Self::Current => "CURRENT",
            Self::Planning => "PLANNING",
            Self::Completed => "COMPLETED",
            Self::Dropped => "DROPPED",
            Self::Paused => "PAUSED",
            Self::Repeating => "REPEATING",
        }
    }
}

impl fmt::Display for MediaListStatus {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(self.as_str())
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "SCREAMING_SNAKE_CASE")]
pub enum MediaFormat {
    Tv,
    TvShort,
    Movie,
    Special,
    Ova,
    Ona,
    Music,
    #[serde(other)]
    Other,
}

impl MediaFormat {
    pub fn is_tv_like(self) -> bool {
        matches!(self, Self::Tv | Self::Ona | Self::TvShort)
    }

    pub fn is_extra(self) -> bool {
        matches!(self, Self::Ova | Self::Special | Self::Music)
    }
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Hash, Serialize, Deserialize)]
pub enum ScoreFormat {
    #[serde(rename = "POINT_100")]
    Point100,
    #[serde(rename = "POINT_10_DECIMAL")]
    Point10Decimal,
    #[default]
    #[serde(rename = "POINT_10")]
    Point10,
    #[serde(rename = "POINT_5")]
    Point5,
    #[serde(rename = "POINT_3")]
    Point3,
    #[serde(other)]
    Unknown,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NextAiringEpisode {
    pub airing_at: u64,
    pub episode: u32,
    pub time_until_airing: u64,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "SCREAMING_SNAKE_CASE")]
pub enum AnimeReleaseStatus {
    Releasing,
    Finished,
    NotYetReleased,
    Cancelled,
    Hiatus,
    #[serde(other)]
    Other,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum PlaybackState {
    Playing,
    Paused,
    Stopped,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum ConnectionStatus {
    Online,
    Offline,
    Warning,
    Unconfigured,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum SyncStatus {
    Idle,
    Pending,
    Synced,
    Skipped,
    Error,
}

#[derive(Debug, Clone, PartialEq, Eq, Hash, Serialize, Deserialize)]
pub enum UserIdentifier {
    Id(i64),
    Username(String),
}

impl UserIdentifier {
    pub fn cache_key(&self) -> String {
        match self {
            Self::Id(id) => format!("id:{id}"),
            Self::Username(name) => format!("user:{name}"),
        }
    }
}

impl From<i64> for UserIdentifier {
    fn from(value: i64) -> Self {
        Self::Id(value)
    }
}

impl From<&str> for UserIdentifier {
    fn from(value: &str) -> Self {
        Self::Username(value.to_string())
    }
}

impl From<String> for UserIdentifier {
    fn from(value: String) -> Self {
        Self::Username(value)
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ParsedTitle {
    pub title: String,
    pub episode: Option<u32>,
    pub season: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub year: Option<u32>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PlaybackStatus {
    pub source: String,
    pub raw_title: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub episode_hint: Option<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub alt_titles: Vec<String>,
    pub length: f64,
    pub time: f64,
    pub state: PlaybackState,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MediaInfo {
    pub id: i64,
    pub title: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub english_title: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub native_title: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub synonyms: Option<Vec<String>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub cover_image: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub episodes: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub duration: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub format: Option<MediaFormat>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub genres: Option<Vec<String>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub average_score: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub season: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub year: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub status: Option<AnimeReleaseStatus>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub next_airing_episode: Option<NextAiringEpisode>,
    pub site_url: String,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FuzzyDate {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub year: Option<i32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub month: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub day: Option<u32>,
}

impl FuzzyDate {
    pub fn is_populated(&self) -> bool {
        self.year.unwrap_or(0) > 0 || self.month.unwrap_or(0) > 0 || self.day.unwrap_or(0) > 0
    }
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SaveProgressDates {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub started_at: Option<FuzzyDate>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub completed_at: Option<FuzzyDate>,
}

impl SaveProgressDates {
    pub fn is_empty(&self) -> bool {
        self.started_at.is_none() && self.completed_at.is_none()
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SavedProgress {
    pub media_id: i64,
    pub progress: u32,
    pub status: MediaListStatus,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub score_raw: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub started_at: Option<FuzzyDate>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub completed_at: Option<FuzzyDate>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UserMediaListEntry {
    pub media_id: i64,
    pub progress: u32,
    pub status: MediaListStatus,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub score_raw: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub updated_at: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub started_at: Option<FuzzyDate>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub completed_at: Option<FuzzyDate>,
    pub media: MediaInfo,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UserLibraryResponse {
    pub entries: Vec<UserMediaListEntry>,
    pub score_format: ScoreFormat,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateLibraryEntryInput {
    pub media_id: i64,
    #[serde(default)]
    pub progress: Option<u32>,
    #[serde(default)]
    pub status: Option<MediaListStatus>,
    #[serde(default)]
    pub score_raw: Option<u32>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AuthProfile {
    pub user_id: i64,
    pub username: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub avatar_url: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct VlcTestResult {
    pub ok: bool,
    pub status: ConnectionStatus,
    pub message: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RateLimitInfo {
    pub remaining: u32,
    pub limit: u32,
    pub reset_at: u64,
    pub is_warning: bool,
    pub is_critical: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HealthSnapshot {
    pub status: ConnectionStatus,
    pub message: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct VlcHealth {
    pub status: ConnectionStatus,
    pub message: String,
    pub host: String,
    pub port: u16,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WebHealth {
    pub status: ConnectionStatus,
    pub message: String,
    pub port: u16,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub active_source: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DiscordHealth {
    pub status: ConnectionStatus,
    pub message: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub username: Option<String>,
    pub enabled: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AniListHealth {
    pub status: ConnectionStatus,
    pub authenticated: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub profile: Option<AuthProfile>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ExternalPlayersHealth {
    pub status: ConnectionStatus,
    pub message: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub active_player: Option<String>,
    pub enabled_count: u8,
}

impl Default for ExternalPlayersHealth {
    fn default() -> Self {
        Self {
            status: ConnectionStatus::Unconfigured,
            message: "Not started".to_string(),
            active_player: None,
            enabled_count: 0,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ServiceHealth {
    pub vlc: VlcHealth,
    #[serde(default)]
    pub players: ExternalPlayersHealth,
    pub web: WebHealth,
    pub discord: DiscordHealth,
    pub anilist: AniListHealth,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NowPlayingState {
    pub source: String,
    pub raw_title: String,
    pub parsed_title: String,
    pub episode: Option<u32>,
    pub time: f64,
    pub length: f64,
    pub state: PlaybackState,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub media: Option<MediaInfo>,
    pub sync_status: SyncStatus,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub sync_message: Option<String>,
    #[serde(default)]
    pub episode_offset: i32,
    #[serde(default)]
    pub is_custom_mapped: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SyncHistoryItem {
    pub id: String,
    pub media_id: i64,
    pub title: String,
    pub episode: u32,
    pub status: MediaListStatus,
    pub source: String,
    pub synced_at: u64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub cover_image: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub previous_progress: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub previous_status: Option<MediaListStatus>,
    #[serde(default)]
    pub undone: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SyncProgressResult {
    pub synced: bool,
    pub skipped: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub reason: Option<String>,
    pub media_id: i64,
    pub title: String,
    pub episode: u32,
    pub status: MediaListStatus,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub previous_progress: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub previous_status: Option<MediaListStatus>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AppSnapshot {
    pub health: ServiceHealth,
    pub now_playing: Option<NowPlayingState>,
    pub rate_limit: RateLimitInfo,
    pub sync_history: Vec<SyncHistoryItem>,
    #[serde(default)]
    pub auto_sync_paused: bool,
}

/// Sanitizes duration/position values into finite non-negative seconds.
pub fn sanitize_seconds(value: f64) -> f64 {
    if value.is_finite() && value > 0.0 {
        value
    } else {
        0.0
    }
}
