use crate::config::{
    defaults::{AniListEndpoints, Defaults},
    AniListSettingsPatch, AppSettingsPatch, ConfigStore,
};
use crate::domain::models::AuthProfile;
use crate::domain::ports::{AnimeClient, AuthService};
use crate::error::{AppError, AppResult};
use crate::infrastructure::cache::now_epoch_ms;
use async_trait::async_trait;
use std::collections::hash_map::RandomState;
use std::hash::{BuildHasher, Hasher};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex as StdMutex};
use tracing::{info, warn};

pub type OpenExternalFn = Arc<dyn Fn(&str) -> AppResult<()> + Send + Sync>;
pub type SessionClearedFn = Arc<dyn Fn() + Send + Sync>;

static NONCE_COUNTER: AtomicU64 = AtomicU64::new(1);

struct PendingAuthSession {
    nonce: String,
    expires_at_ms: u64,
}

/// Extracts a raw AniList OAuth access token from a pasted token, Bearer string, or full callback URL.
pub fn extract_access_token(raw_input: &str) -> Option<String> {
    let trimmed = raw_input.trim();
    if trimmed.is_empty() {
        return None;
    }

    if trimmed.len() > 7 && trimmed[..7].eq_ignore_ascii_case("bearer ") {
        let token = trimmed[7..].trim();
        return (!token.is_empty() && !token.chars().any(char::is_whitespace))
            .then(|| token.to_string());
    }

    let is_url_or_params = trimmed.contains("://")
        || trimmed.starts_with('#')
        || trimmed.starts_with('?')
        || trimmed.contains("access_token=");

    if is_url_or_params {
        let candidate_slice = trimmed
            .split('#')
            .nth(1)
            .or_else(|| trimmed.split('?').nth(1))
            .unwrap_or(trimmed);

        for (k, v) in url::form_urlencoded::parse(candidate_slice.as_bytes()) {
            if k == "access_token" {
                let token = v.trim();
                if !token.is_empty() {
                    return Some(token.to_string());
                }
            }
        }
        return None;
    }

    (!trimmed.chars().any(char::is_whitespace)).then(|| trimmed.to_string())
}

fn generate_nonce() -> String {
    let mut h1 = RandomState::new().build_hasher();
    let mut h2 = RandomState::new().build_hasher();
    let seq = NONCE_COUNTER.fetch_add(1, Ordering::Relaxed);
    h1.write_u64(now_epoch_ms());
    h1.write_u64(seq);
    h2.write_u64(seq.wrapping_mul(0x9E37_79B9_7F4A_7C15));
    h2.write_u32(std::process::id());
    format!("{:016x}{:016x}", h1.finish(), h2.finish())
}

/// Handles AniList OAuth2 Implicit Grant flow, one-time localhost callback nonces,
/// token verification, and session lifecycle.
pub struct AniListAuthService {
    config_store: Arc<ConfigStore>,
    ani_list_client: Arc<dyn AnimeClient>,
    open_external: OpenExternalFn,
    on_session_cleared: Option<SessionClearedFn>,
    pending_session: StdMutex<Option<PendingAuthSession>>,
}

impl AniListAuthService {
    pub fn new(
        config_store: Arc<ConfigStore>,
        ani_list_client: Arc<dyn AnimeClient>,
        open_external: OpenExternalFn,
        on_session_cleared: Option<SessionClearedFn>,
    ) -> Self {
        Self {
            config_store,
            ani_list_client,
            open_external,
            on_session_cleared,
            pending_session: StdMutex::new(None),
        }
    }

    pub fn build_authorize_url(client_id: &str) -> String {
        let mut parsed = url::Url::parse(AniListEndpoints::OAUTH_AUTHORIZE)
            .expect("static authorize URL must parse");
        parsed
            .query_pairs_mut()
            .append_pair("client_id", client_id)
            .append_pair("response_type", "token");
        parsed.into()
    }

    pub fn issue_nonce(&self) -> String {
        let nonce = generate_nonce();
        let expires_at_ms = now_epoch_ms().saturating_add(Defaults::AUTH_SESSION_TTL_MS);
        let mut guard = self
            .pending_session
            .lock()
            .expect("pending auth lock poisoned");
        *guard = Some(PendingAuthSession {
            nonce: nonce.clone(),
            expires_at_ms,
        });
        nonce
    }

    pub fn current_nonce(&self) -> Option<String> {
        let mut guard = self
            .pending_session
            .lock()
            .expect("pending auth lock poisoned");
        let now = now_epoch_ms();
        match guard.as_ref() {
            Some(session) if now < session.expires_at_ms => Some(session.nonce.clone()),
            _ => {
                *guard = None;
                None
            }
        }
    }

    pub fn consume_nonce(&self, candidate: &str) -> bool {
        let trimmed = candidate.trim();
        if trimmed.is_empty() {
            return false;
        }
        let mut guard = self
            .pending_session
            .lock()
            .expect("pending auth lock poisoned");
        let now = now_epoch_ms();
        let valid = guard
            .as_ref()
            .is_some_and(|session| now < session.expires_at_ms && session.nonce == trimmed);
        if valid {
            *guard = None;
        }
        valid
    }
}

#[async_trait]
impl AuthService for AniListAuthService {
    async fn start_login(&self) -> AppResult<String> {
        let settings = self.config_store.get_settings();
        if settings.anilist.client_id.is_empty() {
            warn!("[Auth] start_login failed: AniList Client ID is empty.");
            return Err(AppError::Auth(
                "AniList Client ID is required. Please enter your Client ID first.".to_string(),
            ));
        }

        let _nonce = self.issue_nonce();
        let url = Self::build_authorize_url(&settings.anilist.client_id);
        if let Err(err) = (self.open_external)(&url) {
            warn!("[Auth] Failed to open browser for AniList login: {err}");
            return Err(err);
        }
        info!(
            "[Auth] Opened AniList Implicit Grant authorization URL (client_id={}).",
            settings.anilist.client_id
        );
        Ok(url)
    }

    async fn complete_token_login(&self, raw_token_or_url: &str) -> AppResult<AuthProfile> {
        let Some(token) = extract_access_token(raw_token_or_url) else {
            return Err(AppError::Auth("Access token cannot be empty.".to_string()));
        };

        let profile = self
            .ani_list_client
            .get_viewer(Some(&token))
            .await
            .map_err(|err| {
                warn!("[Auth] Token verification failed: {err}");
                AppError::Auth(format!("Invalid or expired AniList access token ({err})."))
            })?;

        self.ani_list_client.set_access_token(token.clone());

        self.config_store.update_settings(AppSettingsPatch {
            anilist: Some(AniListSettingsPatch {
                access_token: Some(token),
                user_id: Some(Some(profile.user_id)),
                username: Some(profile.username.clone()),
                avatar_url: Some(profile.avatar_url.clone()),
                ..Default::default()
            }),
            ..Default::default()
        })?;

        *self
            .pending_session
            .lock()
            .expect("pending auth lock poisoned") = None;

        info!("Authenticated with AniList as {}", profile.username);
        Ok(profile)
    }

    async fn verify_session(&self) -> AppResult<Option<AuthProfile>> {
        let settings = self.config_store.get_settings();
        if settings.anilist.access_token.is_empty() {
            return Ok(None);
        }

        if settings.anilist.user_id.is_some()
            && !settings.anilist.username.is_empty()
            && settings.anilist.avatar_url.is_some()
        {
            return Ok(settings.anilist.profile());
        }

        match self
            .ani_list_client
            .get_viewer(Some(&settings.anilist.access_token))
            .await
        {
            Ok(profile) => {
                self.config_store.update_settings(AppSettingsPatch {
                    anilist: Some(AniListSettingsPatch {
                        user_id: Some(Some(profile.user_id)),
                        username: Some(profile.username.clone()),
                        avatar_url: Some(profile.avatar_url.clone()),
                        ..Default::default()
                    }),
                    ..Default::default()
                })?;
                Ok(Some(profile))
            }
            Err(err) => {
                warn!("AniList session verification failed: {err}");
                Ok(None)
            }
        }
    }

    fn logout(&self) -> AppResult<()> {
        self.ani_list_client.set_access_token(String::new());
        self.config_store.update_settings(AppSettingsPatch {
            anilist: Some(AniListSettingsPatch {
                access_token: Some(String::new()),
                user_id: Some(None),
                username: Some(String::new()),
                avatar_url: Some(None),
                ..Default::default()
            }),
            ..Default::default()
        })?;

        *self
            .pending_session
            .lock()
            .expect("pending auth lock poisoned") = None;

        if let Some(ref cb) = self.on_session_cleared {
            cb();
        }
        info!("Logged out of AniList session.");
        Ok(())
    }
}
