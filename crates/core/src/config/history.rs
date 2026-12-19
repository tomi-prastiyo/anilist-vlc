use crate::config::store::atomic_write_json;
use crate::domain::models::SyncHistoryItem;
use crate::error::AppResult;
use std::fs;
use std::path::{Path, PathBuf};

/// Persistent bounded store for recent AniList sync activity (`~/.anilist-vlc/history.json`).
pub struct HistoryStore {
    path: PathBuf,
    max_entries: usize,
}

impl HistoryStore {
    pub fn new_at(path: PathBuf, max_entries: usize) -> Self {
        Self {
            path,
            max_entries: max_entries.max(1),
        }
    }

    pub fn path(&self) -> &Path {
        &self.path
    }

    pub fn load(&self) -> Vec<SyncHistoryItem> {
        let Ok(content) = fs::read_to_string(&self.path) else {
            return Vec::new();
        };
        let mut items = serde_json::from_str::<Vec<SyncHistoryItem>>(&content).unwrap_or_default();
        items.truncate(self.max_entries);
        items
    }

    pub fn save(&self, items: &[SyncHistoryItem]) -> AppResult<()> {
        let bounded: Vec<SyncHistoryItem> = items.iter().take(self.max_entries).cloned().collect();
        atomic_write_json(&self.path, &bounded)
    }
}
