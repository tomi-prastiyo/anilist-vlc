use crate::config::defaults::RateLimitDefaults;
use crate::domain::models::RateLimitInfo;
use crate::infrastructure::cache::now_epoch_ms;
use reqwest::header::HeaderMap;
use std::sync::Mutex as StdMutex;
use std::time::Duration;
use tokio::sync::{watch, Mutex as AsyncMutex};
use tracing::warn;

struct RateLimitState {
    limit: u32,
    remaining: u32,
    reset_at_ms: u64,
    last_request_ms: u64,
}

impl RateLimitState {
    fn build_info(&mut self, now_ms: u64) -> RateLimitInfo {
        if now_ms >= self.reset_at_ms {
            self.reset_at_ms = now_ms + RateLimitDefaults::WINDOW_MS;
            self.remaining = self.limit;
        }
        RateLimitInfo {
            remaining: self.remaining,
            limit: self.limit,
            reset_at: self.reset_at_ms,
            is_warning: f64::from(self.remaining)
                < f64::from(self.limit) * RateLimitDefaults::WARNING_RATIO,
            is_critical: f64::from(self.remaining)
                < f64::from(self.limit) * RateLimitDefaults::CRITICAL_RATIO,
        }
    }
}

/// Coordinates serialized AniList API requests, burst spacing, and header quota tracking.
pub struct RateLimitManager {
    queue_gate: AsyncMutex<()>,
    state: StdMutex<RateLimitState>,
    tx: watch::Sender<RateLimitInfo>,
}

impl Default for RateLimitManager {
    fn default() -> Self {
        Self::new()
    }
}

impl RateLimitManager {
    pub fn new() -> Self {
        let now_ms = now_epoch_ms();
        let mut initial = RateLimitState {
            limit: RateLimitDefaults::REQUESTS_PER_MINUTE,
            remaining: RateLimitDefaults::REQUESTS_PER_MINUTE,
            reset_at_ms: now_ms + RateLimitDefaults::WINDOW_MS,
            last_request_ms: 0,
        };
        let info = initial.build_info(now_ms);
        let (tx, _) = watch::channel(info);

        Self {
            queue_gate: AsyncMutex::new(()),
            state: StdMutex::new(initial),
            tx,
        }
    }

    pub fn subscribe(&self) -> watch::Receiver<RateLimitInfo> {
        self.tx.subscribe()
    }

    pub fn get_info(&self) -> RateLimitInfo {
        let now_ms = now_epoch_ms();
        let mut guard = self.state.lock().expect("rate limit state poisoned");
        guard.build_info(now_ms)
    }

    pub fn update_from_headers(&self, headers: &HeaderMap) {
        let info = {
            let mut guard = self.state.lock().expect("rate limit state poisoned");

            if let Some(limit) = parse_header_u64(headers, "X-RateLimit-Limit") {
                if limit > 0 {
                    guard.limit = limit as u32;
                }
            }
            if let Some(remaining) = parse_header_u64(headers, "X-RateLimit-Remaining") {
                guard.remaining = remaining as u32;
            }
            if let Some(reset_sec) = parse_header_u64(headers, "X-RateLimit-Reset") {
                guard.reset_at_ms = reset_sec.saturating_mul(1000);
            }

            let now_ms = now_epoch_ms();
            guard.last_request_ms = now_ms;
            guard.build_info(now_ms)
        };
        let _ = self.tx.send(info);
    }

    pub async fn handle_rate_limit_error(&self, headers: &HeaderMap) {
        let now_ms = now_epoch_ms();
        let mut wait_seconds: u64 = 60;

        if let Some(retry_after) = parse_header_u64(headers, "Retry-After") {
            if retry_after > 0 {
                wait_seconds = retry_after;
            }
        } else if let Some(reset_sec) = parse_header_u64(headers, "X-RateLimit-Reset") {
            let now_sec = now_ms / 1000;
            wait_seconds = reset_sec.saturating_sub(now_sec).max(1);
        }

        let info = {
            let mut guard = self.state.lock().expect("rate limit state poisoned");
            guard.remaining = 0;
            guard.reset_at_ms = now_ms + wait_seconds.saturating_mul(1000);
            guard.build_info(now_ms)
        };
        let _ = self.tx.send(info);

        warn!("[RateLimit] Limit exceeded. Waiting {wait_seconds}s before retrying.");
        tokio::time::sleep(Duration::from_secs(wait_seconds)).await;
    }

    /// Acquires the serialized request slot and waits for burst/quota readiness.
    pub async fn acquire_slot(&self) -> tokio::sync::MutexGuard<'_, ()> {
        let lock = self.queue_gate.lock().await;
        self.wait_for_available_slot().await;
        lock
    }

    async fn wait_for_available_slot(&self) {
        let wait_duration = {
            let now_ms = now_epoch_ms();
            let mut guard = self.state.lock().expect("rate limit state poisoned");
            if now_ms >= guard.reset_at_ms {
                guard.reset_at_ms = now_ms + RateLimitDefaults::WINDOW_MS;
                guard.remaining = guard.limit;
            }

            if guard.remaining > 0 {
                let elapsed = now_ms.saturating_sub(guard.last_request_ms);
                if elapsed < RateLimitDefaults::MIN_INTERVAL_MS {
                    Some((
                        Duration::from_millis(RateLimitDefaults::MIN_INTERVAL_MS - elapsed),
                        None,
                    ))
                } else {
                    None
                }
            } else {
                let wait_ms = guard
                    .reset_at_ms
                    .saturating_sub(now_ms)
                    .saturating_add(100)
                    .max(100);
                Some((Duration::from_millis(wait_ms), Some(wait_ms.div_ceil(1000))))
            }
        };

        if let Some((duration, exhausted_secs)) = wait_duration {
            if let Some(secs) = exhausted_secs {
                warn!("[RateLimit] Quota exhausted. Waiting {secs}s until reset.");
            }
            tokio::time::sleep(duration).await;
        }
    }
}

fn parse_header_u64(headers: &HeaderMap, name: &str) -> Option<u64> {
    headers.get(name)?.to_str().ok()?.trim().parse::<u64>().ok()
}
