use crate::config::defaults::AppInfo;
use crate::error::AppResult;
use std::time::Duration;

/// Builds a shared HTTP client with keep-alive pooling and rustls TLS.
pub fn build_http_client() -> AppResult<reqwest::Client> {
    Ok(reqwest::Client::builder()
        .user_agent(format!("{}/2.0", AppInfo::NAME))
        .pool_max_idle_per_host(8)
        .connect_timeout(Duration::from_secs(5))
        .timeout(Duration::from_secs(15))
        .build()?)
}
