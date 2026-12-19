pub mod defaults;
pub mod history;
pub mod mappings;
pub mod store;

use crate::config::defaults::{AniListEndpoints, Defaults, ValidationLimits};
use crate::domain::models::{AuthProfile, UserIdentifier};
use serde::{Deserialize, Serialize};
use serde_json::Value;

pub use defaults::{
    source_labels, AniListEndpoints as Endpoints, AppInfo, AppMetadata, CacheTtl,
    Defaults as ConfigDefaults, DiscordLimits, RateLimitDefaults, ScoringConfig,
    ValidationLimits as Limits,
};
pub use history::HistoryStore;
pub use mappings::{normalize_mapping_key, TitleMappingRule, TitleMappingStore};
pub use store::ConfigStore;

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct VlcSettings {
    pub host: String,
    pub port: u16,
    pub password: String,
}

impl Default for VlcSettings {
    fn default() -> Self {
        Self {
            host: Defaults::VLC_HOST.to_string(),
            port: Defaults::VLC_PORT,
            password: String::new(),
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct AniListSettings {
    pub client_id: String,
    pub client_secret: String,
    pub redirect_uri: String,
    pub access_token: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub user_id: Option<i64>,
    pub username: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub avatar_url: Option<String>,
}

impl Default for AniListSettings {
    fn default() -> Self {
        Self {
            client_id: AniListEndpoints::DEFAULT_CLIENT_ID.to_string(),
            client_secret: String::new(),
            redirect_uri: AniListEndpoints::DEFAULT_REDIRECT_URI.to_string(),
            access_token: String::new(),
            user_id: None,
            username: String::new(),
            avatar_url: None,
        }
    }
}

impl AniListSettings {
    /// Returns true when an access token is configured.
    pub fn is_authenticated(&self) -> bool {
        !self.access_token.is_empty()
    }

    /// Builds the active `AuthProfile` when both token and username are present.
    pub fn profile(&self) -> Option<AuthProfile> {
        if self.access_token.is_empty() || self.username.is_empty() {
            return None;
        }
        Some(AuthProfile {
            user_id: self.user_id.unwrap_or(0),
            username: self.username.clone(),
            avatar_url: self.avatar_url.clone(),
        })
    }

    /// Resolves the canonical AniList user lookup identifier (`userId` preferred over `username`).
    pub fn user_key(&self) -> Option<UserIdentifier> {
        if let Some(id) = self.user_id.filter(|&id| id > 0) {
            return Some(UserIdentifier::Id(id));
        }
        if !self.username.is_empty() {
            return Some(UserIdentifier::Username(self.username.clone()));
        }
        None
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct DiscordSettings {
    pub enabled: bool,
    pub client_id: String,
}

impl Default for DiscordSettings {
    fn default() -> Self {
        Self {
            enabled: true,
            client_id: String::new(),
        }
    }
}

fn default_true() -> bool {
    true
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct SyncPreferences {
    pub threshold_percent: u8,
    pub poll_interval_ms: u64,
    pub web_port: u16,
    #[serde(default)]
    pub auto_sync_paused: bool,
    #[serde(default = "default_true")]
    pub notify_on_sync: bool,
    #[serde(default)]
    pub start_minimized: bool,
}

impl Default for SyncPreferences {
    fn default() -> Self {
        Self {
            threshold_percent: Defaults::SYNC_THRESHOLD_PERCENT,
            poll_interval_ms: Defaults::POLL_INTERVAL_MS,
            web_port: Defaults::WEB_SYNC_PORT,
            auto_sync_paused: false,
            notify_on_sync: true,
            start_minimized: false,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct PlayersSettings {
    #[serde(default = "default_true")]
    pub mpc_enabled: bool,
    pub mpc_host: String,
    pub mpc_port: u16,
    #[serde(default = "default_true")]
    pub mpv_enabled: bool,
    pub mpv_ipc_path: String,
    #[serde(default = "default_true")]
    pub desktop_players_enabled: bool,
}

impl Default for PlayersSettings {
    fn default() -> Self {
        Self {
            mpc_enabled: true,
            mpc_host: Defaults::MPC_HOST.to_string(),
            mpc_port: Defaults::MPC_PORT,
            mpv_enabled: true,
            mpv_ipc_path: Defaults::MPV_IPC_PATH.to_string(),
            desktop_players_enabled: true,
        }
    }
}

#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct AppSettings {
    pub vlc: VlcSettings,
    #[serde(default)]
    pub players: PlayersSettings,
    pub anilist: AniListSettings,
    pub discord: DiscordSettings,
    pub sync: SyncPreferences,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PlayersSettingsPatch {
    pub mpc_enabled: Option<bool>,
    pub mpc_host: Option<String>,
    pub mpc_port: Option<u16>,
    pub mpv_enabled: Option<bool>,
    pub mpv_ipc_path: Option<String>,
    pub desktop_players_enabled: Option<bool>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct VlcSettingsPatch {
    pub host: Option<String>,
    pub port: Option<u16>,
    pub password: Option<String>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AniListSettingsPatch {
    pub client_id: Option<String>,
    pub client_secret: Option<String>,
    pub redirect_uri: Option<String>,
    pub access_token: Option<String>,
    /// Outer `Option` determines whether to update; inner `Option` allows explicitly clearing to `None`.
    #[serde(default, deserialize_with = "deserialize_double_option")]
    pub user_id: Option<Option<i64>>,
    pub username: Option<String>,
    #[serde(default, deserialize_with = "deserialize_double_option")]
    pub avatar_url: Option<Option<String>>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DiscordSettingsPatch {
    pub enabled: Option<bool>,
    pub client_id: Option<String>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SyncPreferencesPatch {
    pub threshold_percent: Option<u8>,
    pub poll_interval_ms: Option<u64>,
    pub web_port: Option<u16>,
    pub auto_sync_paused: Option<bool>,
    pub notify_on_sync: Option<bool>,
    pub start_minimized: Option<bool>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AppSettingsPatch {
    pub vlc: Option<VlcSettingsPatch>,
    pub players: Option<PlayersSettingsPatch>,
    pub anilist: Option<AniListSettingsPatch>,
    pub discord: Option<DiscordSettingsPatch>,
    pub sync: Option<SyncPreferencesPatch>,
}

fn deserialize_double_option<'de, T, D>(deserializer: D) -> Result<Option<Option<T>>, D::Error>
where
    T: Deserialize<'de>,
    D: serde::Deserializer<'de>,
{
    Deserialize::deserialize(deserializer).map(Some)
}

#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct RawVlcConfig {
    pub host: Option<Value>,
    pub port: Option<Value>,
    pub password: Option<Value>,
}

#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct RawAniListConfig {
    pub client_id: Option<Value>,
    pub client_secret: Option<Value>,
    pub redirect_uri: Option<Value>,
    pub access_token: Option<Value>,
    pub user_id: Option<Value>,
    pub username: Option<Value>,
    pub avatar_url: Option<Value>,
}

#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct RawDiscordConfig {
    pub enabled: Option<Value>,
    pub client_id: Option<Value>,
}

#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct RawSyncConfig {
    pub threshold_percent: Option<Value>,
    pub poll_interval_ms: Option<Value>,
    pub web_port: Option<Value>,
    pub auto_sync_paused: Option<Value>,
    pub notify_on_sync: Option<Value>,
    pub start_minimized: Option<Value>,
}

#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct RawPlayersConfig {
    pub mpc_enabled: Option<Value>,
    pub mpc_host: Option<Value>,
    pub mpc_port: Option<Value>,
    pub mpv_enabled: Option<Value>,
    pub mpv_ipc_path: Option<Value>,
    pub desktop_players_enabled: Option<Value>,
}

#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct RawConfig {
    pub vlc: Option<RawVlcConfig>,
    pub players: Option<RawPlayersConfig>,
    pub anilist: Option<RawAniListConfig>,
    pub discord: Option<RawDiscordConfig>,
    pub sync: Option<RawSyncConfig>,
}

fn clean_string_value(val: Option<&Value>) -> String {
    match val {
        Some(Value::String(s)) => s.trim().to_string(),
        _ => String::new(),
    }
}

fn env_var(key: &str) -> String {
    std::env::var(key)
        .map(|v| v.trim().to_string())
        .unwrap_or_default()
}

fn resolve_string_with_env(val: Option<&Value>, env_key: &str, use_env: bool) -> String {
    match val {
        Some(Value::String(s)) => s.trim().to_string(),
        _ if use_env => env_var(env_key),
        _ => String::new(),
    }
}

fn first_non_empty(candidates: Vec<String>) -> String {
    candidates
        .into_iter()
        .find(|s| !s.is_empty())
        .unwrap_or_default()
}

fn parse_json_num(val: Option<&Value>) -> Option<f64> {
    match val {
        Some(Value::Number(n)) => n.as_f64(),
        Some(Value::String(s)) => s.trim().parse::<f64>().ok(),
        _ => None,
    }
}

fn clamp_int<T>(
    val: Option<&Value>,
    env_key: Option<&str>,
    use_env: bool,
    fallback: T,
    min: T,
    max: T,
) -> T
where
    T: Copy + Ord + TryFrom<i64>,
    i64: TryFrom<T>,
{
    let env_val = if use_env && val.is_none_or(Value::is_null) {
        env_key
            .and_then(|k| std::env::var(k).ok())
            .and_then(|s| s.trim().parse::<f64>().ok())
    } else {
        None
    };
    let num = parse_json_num(val).or(env_val);
    let Some(n) = num.filter(|n| n.is_finite()) else {
        return fallback;
    };
    let min_i64 = i64::try_from(min).unwrap_or(i64::MIN);
    let max_i64 = i64::try_from(max).unwrap_or(i64::MAX);
    let rounded = n.round() as i64;
    let clamped = rounded.clamp(min_i64, max_i64);
    T::try_from(clamped).unwrap_or(fallback)
}

pub(crate) fn normalize_raw_config_with_env(raw: RawConfig, use_env: bool) -> AppSettings {
    let vlc_raw = raw.vlc.unwrap_or_default();
    let players_raw = raw.players.unwrap_or_default();
    let anilist_raw = raw.anilist.unwrap_or_default();
    let discord_raw = raw.discord.unwrap_or_default();
    let sync_raw = raw.sync.unwrap_or_default();

    let vlc_password = match vlc_raw.password.as_ref() {
        Some(Value::String(s)) => s.clone(),
        _ if use_env => env_var("VLC_PW"),
        _ => String::new(),
    };

    let user_id = parse_json_num(anilist_raw.user_id.as_ref())
        .filter(|n| n.is_finite())
        .map(|n| n.round() as i64);

    let avatar_url = {
        let s = clean_string_value(anilist_raw.avatar_url.as_ref());
        if s.is_empty() {
            None
        } else {
            Some(s)
        }
    };

    let discord_enabled = !matches!(discord_raw.enabled, Some(Value::Bool(false)));

    AppSettings {
        vlc: VlcSettings {
            host: first_non_empty(vec![
                resolve_string_with_env(vlc_raw.host.as_ref(), "VLC_HOST", use_env),
                Defaults::VLC_HOST.to_string(),
            ]),
            port: clamp_int(
                vlc_raw.port.as_ref(),
                Some("VLC_PORT"),
                use_env,
                Defaults::VLC_PORT,
                ValidationLimits::PORT_MIN,
                ValidationLimits::PORT_MAX,
            ),
            password: vlc_password,
        },
        players: PlayersSettings {
            mpc_enabled: !matches!(players_raw.mpc_enabled, Some(Value::Bool(false))),
            mpc_host: first_non_empty(vec![
                clean_string_value(players_raw.mpc_host.as_ref()),
                Defaults::MPC_HOST.to_string(),
            ]),
            mpc_port: clamp_int(
                players_raw.mpc_port.as_ref(),
                None,
                false,
                Defaults::MPC_PORT,
                ValidationLimits::PORT_MIN,
                ValidationLimits::PORT_MAX,
            ),
            mpv_enabled: !matches!(players_raw.mpv_enabled, Some(Value::Bool(false))),
            mpv_ipc_path: first_non_empty(vec![
                clean_string_value(players_raw.mpv_ipc_path.as_ref()),
                Defaults::MPV_IPC_PATH.to_string(),
            ]),
            desktop_players_enabled: !matches!(
                players_raw.desktop_players_enabled,
                Some(Value::Bool(false))
            ),
        },
        anilist: AniListSettings {
            client_id: first_non_empty(vec![
                resolve_string_with_env(anilist_raw.client_id.as_ref(), "ANILIST_CLIENT_ID", use_env),
                AniListEndpoints::DEFAULT_CLIENT_ID.to_string(),
            ]),
            client_secret: resolve_string_with_env(
                anilist_raw.client_secret.as_ref(),
                "ANILIST_CLIENT_SECRET",
                use_env,
            ),
            redirect_uri: first_non_empty(vec![
                resolve_string_with_env(
                    anilist_raw.redirect_uri.as_ref(),
                    "ANILIST_REDIRECT",
                    use_env,
                ),
                AniListEndpoints::DEFAULT_REDIRECT_URI.to_string(),
            ]),
            access_token: resolve_string_with_env(
                anilist_raw.access_token.as_ref(),
                "ANILIST_JWT",
                use_env,
            ),
            user_id,
            username: resolve_string_with_env(
                anilist_raw.username.as_ref(),
                "ANILIST_USERNAME",
                use_env,
            ),
            avatar_url,
        },
        discord: DiscordSettings {
            enabled: discord_enabled,
            client_id: resolve_string_with_env(
                discord_raw.client_id.as_ref(),
                "DISCORD_CLIENT",
                use_env,
            ),
        },
        sync: SyncPreferences {
            threshold_percent: clamp_int(
                sync_raw.threshold_percent.as_ref(),
                None,
                false,
                Defaults::SYNC_THRESHOLD_PERCENT,
                ValidationLimits::MIN_SYNC_THRESHOLD_PERCENT,
                ValidationLimits::MAX_SYNC_THRESHOLD_PERCENT,
            ),
            poll_interval_ms: clamp_int(
                sync_raw.poll_interval_ms.as_ref(),
                None,
                false,
                Defaults::POLL_INTERVAL_MS,
                ValidationLimits::MIN_POLL_INTERVAL_MS,
                ValidationLimits::MAX_POLL_INTERVAL_MS,
            ),
            web_port: clamp_int(
                sync_raw.web_port.as_ref(),
                None,
                false,
                Defaults::WEB_SYNC_PORT,
                ValidationLimits::PORT_MIN,
                ValidationLimits::PORT_MAX,
            ),
            auto_sync_paused: matches!(sync_raw.auto_sync_paused, Some(Value::Bool(true))),
            notify_on_sync: !matches!(sync_raw.notify_on_sync, Some(Value::Bool(false))),
            start_minimized: matches!(sync_raw.start_minimized, Some(Value::Bool(true))),
        },
    }
}

pub(crate) fn apply_patch(current: &AppSettings, patch: AppSettingsPatch) -> AppSettings {
    let mut next = current.clone();

    if let Some(vlc) = patch.vlc {
        if let Some(host) = vlc.host {
            next.vlc.host = host;
        }
        if let Some(port) = vlc.port {
            next.vlc.port = port;
        }
        if let Some(password) = vlc.password {
            next.vlc.password = password;
        }
    }

    if let Some(players) = patch.players {
        if let Some(mpc_enabled) = players.mpc_enabled {
            next.players.mpc_enabled = mpc_enabled;
        }
        if let Some(mpc_host) = players.mpc_host {
            next.players.mpc_host = mpc_host;
        }
        if let Some(mpc_port) = players.mpc_port {
            next.players.mpc_port = mpc_port;
        }
        if let Some(mpv_enabled) = players.mpv_enabled {
            next.players.mpv_enabled = mpv_enabled;
        }
        if let Some(mpv_ipc_path) = players.mpv_ipc_path {
            next.players.mpv_ipc_path = mpv_ipc_path;
        }
        if let Some(desktop_players_enabled) = players.desktop_players_enabled {
            next.players.desktop_players_enabled = desktop_players_enabled;
        }
    }

    if let Some(anilist) = patch.anilist {
        if let Some(client_id) = anilist.client_id {
            next.anilist.client_id = client_id;
        }
        if let Some(client_secret) = anilist.client_secret {
            next.anilist.client_secret = client_secret;
        }
        if let Some(redirect_uri) = anilist.redirect_uri {
            next.anilist.redirect_uri = redirect_uri;
        }
        if let Some(access_token) = anilist.access_token {
            next.anilist.access_token = access_token;
        }
        if let Some(user_id) = anilist.user_id {
            next.anilist.user_id = user_id;
        }
        if let Some(username) = anilist.username {
            next.anilist.username = username;
        }
        if let Some(avatar_url) = anilist.avatar_url {
            next.anilist.avatar_url = avatar_url;
        }
    }

    if let Some(discord) = patch.discord {
        if let Some(enabled) = discord.enabled {
            next.discord.enabled = enabled;
        }
        if let Some(client_id) = discord.client_id {
            next.discord.client_id = client_id;
        }
    }

    if let Some(sync) = patch.sync {
        if let Some(threshold_percent) = sync.threshold_percent {
            next.sync.threshold_percent = threshold_percent;
        }
        if let Some(poll_interval_ms) = sync.poll_interval_ms {
            next.sync.poll_interval_ms = poll_interval_ms;
        }
        if let Some(web_port) = sync.web_port {
            next.sync.web_port = web_port;
        }
        if let Some(auto_sync_paused) = sync.auto_sync_paused {
            next.sync.auto_sync_paused = auto_sync_paused;
        }
        if let Some(notify_on_sync) = sync.notify_on_sync {
            next.sync.notify_on_sync = notify_on_sync;
        }
        if let Some(start_minimized) = sync.start_minimized {
            next.sync.start_minimized = start_minimized;
        }
    }

    // Re-run normalization through RawConfig serialization so defaults, trimming, and clamping are uniform.
    let raw: RawConfig = serde_json::to_value(&next)
        .and_then(serde_json::from_value)
        .unwrap_or_default();
    normalize_raw_config_with_env(raw, false)
}
