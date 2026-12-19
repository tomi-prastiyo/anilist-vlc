use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;

/// Static application metadata and filesystem layout constants.
pub struct AppInfo;

impl AppInfo {
    pub const NAME: &'static str = "AniList VLC Sync";
    pub const IDENTIFIER: &'static str = "com.pdbear.anilistvlc";
    pub const CONFIG_DIR: &'static str = ".anilist-vlc";
    pub const CONFIG_FILE: &'static str = "config.json";
    pub const CACHE_FILE: &'static str = "cache.json";
    pub const MAPPINGS_FILE: &'static str = "mappings.json";
    pub const HISTORY_FILE: &'static str = "history.json";
    pub const LOG_DIR: &'static str = "logs";
}

/// AniList API and OAuth2 endpoint constants.
pub struct AniListEndpoints;

impl AniListEndpoints {
    pub const GRAPHQL: &'static str = "https://graphql.anilist.co";
    pub const OAUTH_AUTHORIZE: &'static str = "https://anilist.co/api/v2/oauth/authorize";
    pub const OAUTH_TOKEN: &'static str = "https://anilist.co/api/v2/oauth/token";
    pub const DEFAULT_REDIRECT_URI: &'static str = "https://anilist.co/api/v2/oauth/pin";
    pub const DEFAULT_CLIENT_ID: &'static str = "60403";
    pub const AUTH_CALLBACK_PATH: &'static str = "/auth/callback";
    pub const AUTH_TOKEN_PATH: &'static str = "/api/auth/token";
    pub const ANIME_BASE_URL: &'static str = "https://anilist.co/anime";
    pub const USER_BASE_URL: &'static str = "https://anilist.co/user";
}

/// Builds the localhost OAuth callback URL for a given local web server port.
pub fn build_local_callback_uri(web_port: u16) -> String {
    format!(
        "http://{}:{web_port}{}",
        Defaults::WEB_SYNC_HOST,
        AniListEndpoints::AUTH_CALLBACK_PATH
    )
}

pub const TRANSLATE_ENDPOINT: &str = "https://translate.googleapis.com/translate_a/single";

/// Centralized default configuration values.
pub struct Defaults;

impl Defaults {
    pub const VLC_HOST: &'static str = "127.0.0.1";
    pub const VLC_PORT: u16 = 8080;
    pub const VLC_TIMEOUT_MS: u64 = 2_000;
    pub const VLC_MAX_OFFLINE_BACKOFF_MS: u64 = 20_000;
    pub const MPC_HOST: &'static str = "127.0.0.1";
    pub const MPC_PORT: u16 = 13_579;
    pub const MPC_TIMEOUT_MS: u64 = 1_500;
    #[cfg(windows)]
    pub const MPV_IPC_PATH: &'static str = r"\\.\pipe\mpvsocket";
    #[cfg(not(windows))]
    pub const MPV_IPC_PATH: &'static str = "/tmp/mpvsocket";
    pub const MPV_TIMEOUT_MS: u64 = 1_500;
    pub const WEB_SYNC_HOST: &'static str = "127.0.0.1";
    pub const WEB_SYNC_PORT: u16 = 47_392;
    pub const WEB_STALE_TIMEOUT_MS: u64 = 15_000;
    pub const WEB_MAX_BODY_BYTES: usize = 65_536;
    pub const AUTH_SESSION_TTL_MS: u64 = 300_000;
    pub const POLL_INTERVAL_MS: u64 = 5_000;
    pub const SYNC_THRESHOLD_PERCENT: u8 = 80;
    pub const MIN_SYNC_DURATION_SECONDS: u64 = 60;
    pub const SHORT_VIDEO_MAX_SECONDS: u64 = 2_400;
    pub const MOVIE_DURATION_THRESHOLD_SECONDS: u64 = 3_300;
    pub const MOVIE_DURATION_TOLERANCE_MINUTES: u64 = 15;
    pub const EPISODE_DURATION_TOLERANCE_MINUTES: u64 = 10;
    pub const MIN_MOVIE_DURATION_MINUTES: u64 = 50;
    pub const DURATION_BUCKET_STEP_SECONDS: f64 = 900.0;
    pub const MAX_SYNC_HISTORY: usize = 50;
    pub const DISCORD_SEEK_DRIFT_SECONDS: i64 = 3;
    pub const DISCORD_RECONNECT_BASE_MS: u64 = 5_000;
    pub const DISCORD_RECONNECT_MAX_MS: u64 = 60_000;
    pub const DISCORD_IO_TIMEOUT_MS: u64 = 3_000;
    pub const TRANSLATE_TIMEOUT_MS: u64 = 3_000;
    pub const WINDOW_WIDTH: f64 = 920.0;
    pub const WINDOW_HEIGHT: f64 = 700.0;
    pub const WINDOW_MIN_WIDTH: f64 = 760.0;
    pub const WINDOW_MIN_HEIGHT: f64 = 580.0;
}

/// Centralized validation bounds shared between backend and UI.
pub struct ValidationLimits;

impl ValidationLimits {
    pub const PORT_MIN: u16 = 1;
    pub const PORT_MAX: u16 = 65_535;
    pub const MIN_POLL_INTERVAL_MS: u64 = 2_000;
    pub const MAX_POLL_INTERVAL_MS: u64 = 60_000;
    pub const MIN_SYNC_THRESHOLD_PERCENT: u8 = 10;
    pub const MAX_SYNC_THRESHOLD_PERCENT: u8 = 100;
    pub const MIN_EPISODE_OFFSET: i32 = -2000;
    pub const MAX_EPISODE_OFFSET: i32 = 2000;
}

/// Cache TTLs and capacity limits.
pub struct CacheTtl;

impl CacheTtl {
    pub const USER_LIST_MS: u64 = 10 * 60 * 1_000;
    pub const RESOLVED_MEDIA_MS: u64 = 30 * 60 * 1_000;
    pub const NEGATIVE_LOOKUP_MS: u64 = 5 * 60 * 1_000;
    pub const TRANSLATE_MS: u64 = 60 * 60 * 1_000;
    pub const MAX_ENTRIES: usize = 200;
}

/// AniList GraphQL API rate limiting defaults.
pub struct RateLimitDefaults;

impl RateLimitDefaults {
    pub const REQUESTS_PER_MINUTE: u32 = 90;
    pub const WINDOW_MS: u64 = 60_000;
    pub const MIN_INTERVAL_MS: u64 = 120;
    pub const MAX_RETRIES: u32 = 3;
    pub const WARNING_RATIO: f64 = 0.2;
    pub const CRITICAL_RATIO: f64 = 0.1;
}

/// Discord Rich Presence field limits and fallbacks.
pub struct DiscordLimits;

impl DiscordLimits {
    pub const MAX_TEXT_LENGTH: usize = 128;
    pub const ACTIVITY_TYPE_WATCHING: u8 = 3;
    pub const STATUS_DISPLAY_DETAILS: u8 = 2;
    pub const FALLBACK_IMAGE_KEY: &'static str = "anilist_default";
    pub const FALLBACK_TEXT: &'static str = "AniList VLC Sync";
}

/// Configurable scoring weights for candidate anime disambiguation.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct ScoringConfig {
    pub incompatible_episode_penalty: i32,
    pub year_match_bonus: i32,
    pub year_mismatch_penalty: i32,
    pub explicit_format_bonus: i32,
    pub tv_format_bonus: i32,
    pub extra_format_penalty: i32,
    pub movie_multi_episode_penalty: i32,
    pub movie_duration_match_bonus: i32,
    pub movie_short_video_penalty: i32,
    pub movie_default_penalty: i32,
    pub episode_duration_match_bonus: i32,
    pub exact_title_bonus: i32,
    pub year_stripped_title_bonus: i32,
    pub subtitle_exact_bonus: i32,
    pub word_overlap_max_bonus: i32,
    pub season_match_bonus: i32,
    pub season_mismatch_penalty: i32,
    pub part_match_bonus: i32,
    pub part_mismatch_penalty: i32,
    pub releasing_boost: i32,
    pub tier1_user_bonus: i32,
    pub tier2_user_bonus: i32,
    pub fallback_score_threshold: i32,
}

impl Default for ScoringConfig {
    fn default() -> Self {
        Self {
            incompatible_episode_penalty: -100,
            year_match_bonus: 60,
            year_mismatch_penalty: -60,
            explicit_format_bonus: 40,
            tv_format_bonus: 30,
            extra_format_penalty: -40,
            movie_multi_episode_penalty: -30,
            movie_duration_match_bonus: 55,
            movie_short_video_penalty: -35,
            movie_default_penalty: -10,
            episode_duration_match_bonus: 10,
            exact_title_bonus: 40,
            year_stripped_title_bonus: 35,
            subtitle_exact_bonus: 30,
            word_overlap_max_bonus: 25,
            season_match_bonus: 35,
            season_mismatch_penalty: -25,
            part_match_bonus: 25,
            part_mismatch_penalty: -20,
            releasing_boost: 10,
            tier1_user_bonus: 45,
            tier2_user_bonus: 15,
            fallback_score_threshold: 25,
        }
    }
}

/// Centralized map of playback source slugs to display labels.
pub fn source_labels() -> BTreeMap<String, String> {
    BTreeMap::from([
        ("vlc".to_string(), "VLC".to_string()),
        ("mpchc".to_string(), "MPC-HC".to_string()),
        ("mpcbe".to_string(), "MPC-BE".to_string()),
        ("mpcqt".to_string(), "MPC-QT".to_string()),
        ("mpv".to_string(), "mpv".to_string()),
        ("potplayer".to_string(), "PotPlayer".to_string()),
        ("wmp".to_string(), "Media Player".to_string()),
        ("movies_tv".to_string(), "Movies & TV".to_string()),
        ("kodi".to_string(), "Kodi".to_string()),
        ("jellyfin".to_string(), "Jellyfin".to_string()),
        ("plex".to_string(), "Plex".to_string()),
        ("screenbox".to_string(), "Screenbox".to_string()),
        ("gom".to_string(), "GOM Player".to_string()),
        ("kmplayer".to_string(), "KMPlayer".to_string()),
        ("smplayer".to_string(), "SMPlayer".to_string()),
        ("bsplayer".to_string(), "BS.Player".to_string()),
        ("haruna".to_string(), "Haruna".to_string()),
        ("desktop".to_string(), "Desktop Player".to_string()),
        ("bilibili".to_string(), "Bilibili".to_string()),
        ("crunchyroll".to_string(), "Crunchyroll".to_string()),
        ("youtube".to_string(), "YouTube".to_string()),
        ("disneyplus".to_string(), "Disney+".to_string()),
        ("animepahe".to_string(), "AnimePahe".to_string()),
        ("web".to_string(), "Web".to_string()),
    ])
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct MetadataDefaults {
    pub vlc_host: String,
    pub vlc_port: u16,
    pub mpc_host: String,
    pub mpc_port: u16,
    pub mpv_ipc_path: String,
    pub web_sync_port: u16,
    pub poll_interval_ms: u64,
    pub sync_threshold_percent: u8,
    pub default_client_id: String,
    pub auth_callback_path: String,
    pub default_redirect_uri: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct MetadataLimits {
    pub port_min: u16,
    pub port_max: u16,
    pub min_poll_interval_ms: u64,
    pub max_poll_interval_ms: u64,
    pub min_sync_threshold_percent: u8,
    pub max_sync_threshold_percent: u8,
}

/// Runtime metadata exposed to the desktop frontend so defaults and limits live in one place.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct AppMetadata {
    pub app_name: String,
    pub defaults: MetadataDefaults,
    pub limits: MetadataLimits,
    pub source_labels: BTreeMap<String, String>,
}

impl Default for AppMetadata {
    fn default() -> Self {
        Self {
            app_name: AppInfo::NAME.to_string(),
            defaults: MetadataDefaults {
                vlc_host: Defaults::VLC_HOST.to_string(),
                vlc_port: Defaults::VLC_PORT,
                mpc_host: Defaults::MPC_HOST.to_string(),
                mpc_port: Defaults::MPC_PORT,
                mpv_ipc_path: Defaults::MPV_IPC_PATH.to_string(),
                web_sync_port: Defaults::WEB_SYNC_PORT,
                poll_interval_ms: Defaults::POLL_INTERVAL_MS,
                sync_threshold_percent: Defaults::SYNC_THRESHOLD_PERCENT,
                default_client_id: AniListEndpoints::DEFAULT_CLIENT_ID.to_string(),
                auth_callback_path: AniListEndpoints::AUTH_CALLBACK_PATH.to_string(),
                default_redirect_uri: AniListEndpoints::DEFAULT_REDIRECT_URI.to_string(),
            },
            limits: MetadataLimits {
                port_min: ValidationLimits::PORT_MIN,
                port_max: ValidationLimits::PORT_MAX,
                min_poll_interval_ms: ValidationLimits::MIN_POLL_INTERVAL_MS,
                max_poll_interval_ms: ValidationLimits::MAX_POLL_INTERVAL_MS,
                min_sync_threshold_percent: ValidationLimits::MIN_SYNC_THRESHOLD_PERCENT,
                max_sync_threshold_percent: ValidationLimits::MAX_SYNC_THRESHOLD_PERCENT,
            },
            source_labels: source_labels(),
        }
    }
}
