use crate::config::defaults::{CacheTtl, Defaults, TRANSLATE_ENDPOINT};
use crate::domain::ports::TitleTranslator;
use crate::infrastructure::cache::TtlCache;
use async_trait::async_trait;
use serde_json::Value;
use std::time::Duration;

/// Translates localized anime titles to English with bounded TTL caching.
pub struct GoogleTranslateAdapter {
    http: reqwest::Client,
    endpoint: String,
    cache: TtlCache<String, String>,
}

impl GoogleTranslateAdapter {
    pub fn new(http: reqwest::Client) -> Self {
        Self::with_endpoint(http, TRANSLATE_ENDPOINT.to_string())
    }

    pub fn with_endpoint(http: reqwest::Client, endpoint: String) -> Self {
        Self {
            http,
            endpoint,
            cache: TtlCache::new(CacheTtl::TRANSLATE_MS, CacheTtl::MAX_ENTRIES),
        }
    }
}

#[async_trait]
impl TitleTranslator for GoogleTranslateAdapter {
    async fn to_english(&self, title: &str) -> String {
        let key = title.trim().to_lowercase();
        if key.is_empty() {
            return title.to_string();
        }

        if let Some(cached) = self.cache.get(&key) {
            return cached;
        }

        let Ok(response) = self
            .http
            .get(&self.endpoint)
            .query(&[
                ("client", "gtx"),
                ("sl", "auto"),
                ("tl", "en"),
                ("dt", "t"),
                ("q", title),
            ])
            .timeout(Duration::from_millis(Defaults::TRANSLATE_TIMEOUT_MS))
            .send()
            .await
        else {
            return title.to_string();
        };

        if !response.status().is_success() {
            return title.to_string();
        }

        let Ok(json) = response.json::<Value>().await else {
            return title.to_string();
        };

        let translated = json
            .get(0)
            .and_then(|arr| arr.get(0))
            .and_then(|arr| arr.get(0))
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty());

        if let Some(result) = translated {
            let owned = result.to_string();
            self.cache.set(key, owned.clone());
            return owned;
        }

        title.to_string()
    }
}
