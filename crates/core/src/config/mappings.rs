use crate::application::title_patterns::normalize_title;
use crate::config::defaults::ValidationLimits;
use crate::config::store::atomic_write_json;
use crate::error::{AppError, AppResult};
use crate::infrastructure::cache::now_epoch_ms;
use serde::{Deserialize, Serialize};
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::RwLock;

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TitleMappingRule {
    pub key: String,
    pub display_title: String,
    pub media_id: i64,
    pub media_title: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub cover_image: Option<String>,
    #[serde(default)]
    pub episode_offset: i32,
    pub updated_at: u64,
}

pub fn normalize_mapping_key(title: &str) -> String {
    normalize_title(title)
}

/// Persistent store for manual anime title overrides and episode offsets (`~/.anilist-vlc/mappings.json`).
pub struct TitleMappingStore {
    path: PathBuf,
    rules: RwLock<Vec<TitleMappingRule>>,
}

impl TitleMappingStore {
    pub fn new_at(path: PathBuf) -> Self {
        let mut rules = load_rules(&path);
        rules.sort_by_key(|a| std::cmp::Reverse(a.updated_at));
        Self {
            path,
            rules: RwLock::new(rules),
        }
    }

    pub fn path(&self) -> &Path {
        &self.path
    }

    pub fn list(&self) -> Vec<TitleMappingRule> {
        let mut rules = self.rules.read().expect("mappings lock poisoned").clone();
        rules.sort_by_key(|a| std::cmp::Reverse(a.updated_at));
        rules
    }

    pub fn find_for_title(&self, title: &str) -> Option<TitleMappingRule> {
        let key = normalize_mapping_key(title);
        if key.is_empty() {
            return None;
        }
        self.rules
            .read()
            .expect("mappings lock poisoned")
            .iter()
            .find(|r| r.key == key)
            .cloned()
    }

    pub fn upsert(
        &self,
        display_title: &str,
        media_id: i64,
        media_title: &str,
        cover_image: Option<String>,
        episode_offset: i32,
    ) -> AppResult<TitleMappingRule> {
        let key = normalize_mapping_key(display_title);
        if key.is_empty() {
            return Err(AppError::Validation(
                "Cannot save a custom mapping for an empty title.".to_string(),
            ));
        }

        let clamped_offset = episode_offset.clamp(
            ValidationLimits::MIN_EPISODE_OFFSET,
            ValidationLimits::MAX_EPISODE_OFFSET,
        );
        let rule = TitleMappingRule {
            key: key.clone(),
            display_title: display_title.trim().to_string(),
            media_id,
            media_title: media_title.trim().to_string(),
            cover_image,
            episode_offset: clamped_offset,
            updated_at: now_epoch_ms(),
        };

        let mut guard = self.rules.write().expect("mappings lock poisoned");
        guard.retain(|r| r.key != key);
        guard.insert(0, rule.clone());
        guard.sort_by_key(|a| std::cmp::Reverse(a.updated_at));
        atomic_write_json(&self.path, &*guard)?;
        Ok(rule)
    }

    pub fn delete(&self, key: &str) -> AppResult<Vec<TitleMappingRule>> {
        let mut guard = self.rules.write().expect("mappings lock poisoned");
        guard.retain(|r| r.key != key);
        guard.sort_by_key(|a| std::cmp::Reverse(a.updated_at));
        atomic_write_json(&self.path, &*guard)?;
        Ok(guard.clone())
    }
}

fn load_rules(path: &Path) -> Vec<TitleMappingRule> {
    let Ok(content) = fs::read_to_string(path) else {
        return Vec::new();
    };
    serde_json::from_str::<Vec<TitleMappingRule>>(&content).unwrap_or_default()
}
