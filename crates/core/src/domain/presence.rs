use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DiscordButton {
    pub label: String,
    pub url: String,
}

/// Rich Presence payload aligned with Discord desktop IPC fields (`type = 3`, `status_display_type = 2`).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DiscordActivity {
    pub details: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub details_url: Option<String>,
    pub state: String,
    pub instance: bool,
    pub large_image_key: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub large_image_url: Option<String>,
    pub large_image_text: String,
    pub small_image_key: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub small_image_url: Option<String>,
    pub small_image_text: String,
    pub activity_type: u8,
    pub status_display_type: u8,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub start_timestamp: Option<i64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub end_timestamp: Option<i64>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub buttons: Vec<DiscordButton>,
}
