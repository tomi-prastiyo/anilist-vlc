use crate::config::{
    apply_patch, defaults::AppInfo, normalize_raw_config_with_env, AppSettings, AppSettingsPatch,
    RawConfig,
};
use crate::error::{AppError, AppResult};
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::{Once, RwLock};

static DOTENV_INIT: Once = Once::new();

/// Resolves the default `~/.anilist-vlc` directory.
pub fn default_config_dir() -> AppResult<PathBuf> {
    let home = dirs::home_dir()
        .ok_or_else(|| AppError::Config("Unable to resolve user home directory".to_string()))?;
    Ok(home.join(AppInfo::CONFIG_DIR))
}

/// Atomically writes serialized JSON content to `path` via a sibling `.tmp` file rename.
pub fn atomic_write_json<T: serde::Serialize>(path: &Path, value: &T) -> AppResult<()> {
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent)?;
    }

    let tmp_path = PathBuf::from(format!("{}.tmp", path.display()));
    let json = serde_json::to_string_pretty(value)?;
    fs::write(&tmp_path, json)?;

    // On Windows, fs::rename replaces existing target atomically on NTFS in std::fs (MoveFileExW MOVEFILE_REPLACE_EXISTING).
    fs::rename(&tmp_path, path)?;
    Ok(())
}

/// Persistent configuration store backed by `~/.anilist-vlc/config.json` with an in-memory cache.
/// Eliminates repeated disk reads on every polling tick while preserving `.env` fallback behavior.
pub struct ConfigStore {
    config_path: PathBuf,
    settings: RwLock<AppSettings>,
}

impl ConfigStore {
    /// Creates a store backed by the default `~/.anilist-vlc/config.json`, loading `.env` fallbacks.
    pub fn new_default() -> AppResult<Self> {
        DOTENV_INIT.call_once(|| {
            let _ = dotenvy::dotenv();
        });
        let dir = default_config_dir()?;
        Self::new_at_with_env(dir.join(AppInfo::CONFIG_FILE), true)
    }

    /// Creates a store backed by an explicit file path (isolated from `.env` and shell env vars).
    pub fn new_at(config_path: PathBuf) -> AppResult<Self> {
        Self::new_at_with_env(config_path, false)
    }

    /// Creates a store backed by an explicit file path with configurable `.env` / shell env fallback.
    pub fn new_at_with_env(config_path: PathBuf, use_env: bool) -> AppResult<Self> {
        if let Some(parent) = config_path.parent() {
            fs::create_dir_all(parent)?;
        }

        if !config_path.exists() {
            atomic_write_json(&config_path, &serde_json::json!({}))?;
        }

        let raw = read_raw_config(&config_path);
        let normalized = normalize_raw_config_with_env(raw, use_env);

        Ok(Self {
            config_path,
            settings: RwLock::new(normalized),
        })
    }

    pub fn path(&self) -> &Path {
        &self.config_path
    }

    pub fn get_settings(&self) -> AppSettings {
        self.settings.read().expect("config lock poisoned").clone()
    }

    pub fn update_settings(&self, patch: AppSettingsPatch) -> AppResult<AppSettings> {
        let mut guard = self.settings.write().expect("config lock poisoned");
        let updated = apply_patch(&guard, patch);
        atomic_write_json(&self.config_path, &updated)?;
        *guard = updated.clone();
        Ok(updated)
    }
}

fn read_raw_config(path: &Path) -> RawConfig {
    let Ok(content) = fs::read_to_string(path) else {
        return RawConfig::default();
    };
    serde_json::from_str::<RawConfig>(&content).unwrap_or_default()
}
