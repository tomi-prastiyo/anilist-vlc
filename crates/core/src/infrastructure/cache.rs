use crate::config::{store::atomic_write_json, CacheTtl};
use crate::domain::models::{MediaInfo, UserMediaListEntry};
use crate::error::AppResult;
use serde::{de::DeserializeOwned, Deserialize, Serialize};
use std::collections::{HashMap, VecDeque};
use std::fs;
use std::hash::Hash;
use std::path::{Path, PathBuf};
use std::sync::RwLock;
use std::time::{SystemTime, UNIX_EPOCH};

pub fn now_epoch_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CacheEntry<V> {
    pub value: V,
    pub expires_at_ms: u64,
}

/// Thread-safe, bounded TTL cache with oldest-insertion eviction.
pub struct TtlCache<K, V> {
    default_ttl_ms: u64,
    max_entries: usize,
    inner: RwLock<CacheInner<K, V>>,
}

struct CacheInner<K, V> {
    map: HashMap<K, CacheEntry<V>>,
    order: VecDeque<K>,
}

impl<K, V> TtlCache<K, V>
where
    K: Eq + Hash + Clone,
    V: Clone,
{
    pub fn new(default_ttl_ms: u64, max_entries: usize) -> Self {
        Self {
            default_ttl_ms,
            max_entries: max_entries.max(1),
            inner: RwLock::new(CacheInner {
                map: HashMap::new(),
                order: VecDeque::new(),
            }),
        }
    }

    pub fn get(&self, key: &K) -> Option<V> {
        self.get_at(key, now_epoch_ms())
    }

    pub fn get_at(&self, key: &K, now_ms: u64) -> Option<V> {
        // Fast read check first
        {
            let guard = self.inner.read().expect("cache read lock poisoned");
            let entry = guard.map.get(key)?;
            if now_ms < entry.expires_at_ms {
                return Some(entry.value.clone());
            }
        }

        // Expired: remove under write lock
        let mut guard = self.inner.write().expect("cache write lock poisoned");
        if let Some(entry) = guard.map.get(key) {
            if now_ms >= entry.expires_at_ms {
                guard.map.remove(key);
                guard.order.retain(|k| k != key);
            } else {
                return Some(entry.value.clone());
            }
        }
        None
    }

    pub fn set(&self, key: K, value: V) {
        self.set_with_ttl(key, value, self.default_ttl_ms);
    }

    pub fn set_with_ttl(&self, key: K, value: V, ttl_ms: u64) {
        self.set_at(key, value, now_epoch_ms().saturating_add(ttl_ms));
    }

    pub fn set_at(&self, key: K, value: V, expires_at_ms: u64) {
        let mut guard = self.inner.write().expect("cache write lock poisoned");

        if guard.map.contains_key(&key) {
            guard.order.retain(|k| k != &key);
        } else {
            while guard.map.len() >= self.max_entries {
                if let Some(oldest) = guard.order.pop_front() {
                    guard.map.remove(&oldest);
                } else {
                    break;
                }
            }
        }

        guard.order.push_back(key.clone());
        guard.map.insert(
            key,
            CacheEntry {
                value,
                expires_at_ms,
            },
        );
    }

    pub fn contains(&self, key: &K) -> bool {
        self.get(key).is_some()
    }

    pub fn delete(&self, key: &K) -> bool {
        let mut guard = self.inner.write().expect("cache write lock poisoned");
        let removed = guard.map.remove(key).is_some();
        if removed {
            guard.order.retain(|k| k != key);
        }
        removed
    }

    pub fn clear(&self) {
        let mut guard = self.inner.write().expect("cache write lock poisoned");
        guard.map.clear();
        guard.order.clear();
    }

    /// Exports non-expired entries matching a predicate so persistent disk cache only stores durable items.
    pub fn export_valid<P>(&self, mut predicate: P) -> Vec<(K, CacheEntry<V>)>
    where
        P: FnMut(&V) -> bool,
    {
        let now_ms = now_epoch_ms();
        let guard = self.inner.read().expect("cache read lock poisoned");
        let mut out = Vec::new();
        for key in &guard.order {
            if let Some(entry) = guard.map.get(key) {
                if now_ms < entry.expires_at_ms && predicate(&entry.value) {
                    out.push((key.clone(), entry.clone()));
                }
            }
        }
        out
    }

    /// Imports entries whose expiration timestamp is still in the future.
    pub fn import_valid(&self, entries: Vec<(K, CacheEntry<V>)>) {
        let now_ms = now_epoch_ms();
        for (key, entry) in entries {
            if now_ms < entry.expires_at_ms {
                self.set_at(key, entry.value, entry.expires_at_ms);
            }
        }
    }
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PersistentCacheSnapshot {
    #[serde(default)]
    pub user_lists: Vec<(String, CacheEntry<Vec<UserMediaListEntry>>)>,
    #[serde(default)]
    pub resolved_media: Vec<(String, CacheEntry<MediaInfo>)>,
}

/// Atomic JSON cache persistence on disk (`~/.anilist-vlc/cache.json`) so restarts avoid redundant API calls.
pub struct DiskCacheStore {
    path: PathBuf,
}

impl DiskCacheStore {
    pub fn new(path: PathBuf) -> Self {
        Self { path }
    }

    pub fn default_store() -> AppResult<Self> {
        let dir = crate::config::store::default_config_dir()?;
        Ok(Self::new(
            dir.join(crate::config::defaults::AppInfo::CACHE_FILE),
        ))
    }

    pub fn path(&self) -> &Path {
        &self.path
    }

    pub fn load(&self) -> PersistentCacheSnapshot {
        read_json_or_default(&self.path)
    }

    pub fn save(&self, snapshot: &PersistentCacheSnapshot) -> AppResult<()> {
        atomic_write_json(&self.path, snapshot)
    }
}

fn read_json_or_default<T: DeserializeOwned + Default>(path: &Path) -> T {
    let Ok(content) = fs::read_to_string(path) else {
        return T::default();
    };
    serde_json::from_str::<T>(&content).unwrap_or_default()
}

use tokio::sync::{broadcast, Mutex};

/// Deduplicates concurrent async operations sharing the same key so only one upstream call runs.
pub struct SingleFlight<V: Clone> {
    in_flight: Mutex<HashMap<String, broadcast::Sender<Result<V, String>>>>,
}

impl<V: Clone> Default for SingleFlight<V> {
    fn default() -> Self {
        Self::new()
    }
}

impl<V: Clone> SingleFlight<V> {
    pub fn new() -> Self {
        Self {
            in_flight: Mutex::new(HashMap::new()),
        }
    }

    pub async fn run<F, Fut>(&self, key: String, work: F) -> Result<V, String>
    where
        F: FnOnce() -> Fut,
        Fut: std::future::Future<Output = Result<V, String>>,
    {
        loop {
            let maybe_rx = {
                let mut map = self.in_flight.lock().await;
                if let Some(tx) = map.get(&key) {
                    Some(tx.subscribe())
                } else {
                    let (tx, _rx) = broadcast::channel(1);
                    map.insert(key.clone(), tx);
                    None
                }
            };

            if let Some(mut rx) = maybe_rx {
                match rx.recv().await {
                    Ok(res) => return res,
                    Err(_) => continue,
                }
            }

            let res = work().await;
            let tx = {
                let mut map = self.in_flight.lock().await;
                map.remove(&key)
            };
            if let Some(sender) = tx {
                let _ = sender.send(res.clone());
            }
            return res;
        }
    }
}

pub fn default_resolved_cache<V: Clone>() -> TtlCache<String, V> {
    TtlCache::new(CacheTtl::RESOLVED_MEDIA_MS, CacheTtl::MAX_ENTRIES)
}

pub fn default_user_list_cache<V: Clone>() -> TtlCache<String, V> {
    TtlCache::new(CacheTtl::USER_LIST_MS, CacheTtl::MAX_ENTRIES)
}
