use crate::domain::models::{ConnectionStatus, HealthSnapshot, PlaybackState, PlaybackStatus};
use crate::domain::ports::MediaPlayerAdapter;
use crate::error::AppResult;
use async_trait::async_trait;
use std::sync::Arc;

/// Aggregates multiple media player adapters, prioritizing active `Playing` state over `Paused`.
pub struct MultiMediaPlayerAdapter {
    adapters: Vec<Arc<dyn MediaPlayerAdapter>>,
}

impl MultiMediaPlayerAdapter {
    pub fn new(adapters: Vec<Arc<dyn MediaPlayerAdapter>>) -> Self {
        Self { adapters }
    }
}

#[async_trait]
impl MediaPlayerAdapter for MultiMediaPlayerAdapter {
    async fn get_playback_status(&self) -> AppResult<Option<PlaybackStatus>> {
        let mut playing_no_duration: Option<PlaybackStatus> = None;
        let mut paused_status: Option<PlaybackStatus> = None;

        for adapter in &self.adapters {
            if let Ok(Some(status)) = adapter.get_playback_status().await {
                if status.state == PlaybackState::Playing {
                    if status.length > 0.0 {
                        return Ok(Some(status));
                    }
                    if playing_no_duration.is_none() {
                        playing_no_duration = Some(status);
                    }
                } else if status.state == PlaybackState::Paused && paused_status.is_none() {
                    paused_status = Some(status);
                }
            }
        }

        Ok(playing_no_duration.or(paused_status))
    }

    fn get_health_status(&self) -> HealthSnapshot {
        let statuses: Vec<HealthSnapshot> = self
            .adapters
            .iter()
            .map(|a| a.get_health_status())
            .collect();

        if let Some(online) = statuses
            .iter()
            .find(|s| s.status == ConnectionStatus::Online)
        {
            return online.clone();
        }
        if let Some(warning) = statuses
            .iter()
            .find(|s| s.status == ConnectionStatus::Warning)
        {
            return warning.clone();
        }
        HealthSnapshot {
            status: ConnectionStatus::Offline,
            message: "No active media source".to_string(),
        }
    }
}
