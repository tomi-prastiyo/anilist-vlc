use crate::application::formatters::{format_clock, format_source_label, truncate_chars};
use crate::config::defaults::{AniListEndpoints, DiscordLimits};
use crate::domain::models::{
    AuthProfile, MediaFormat, MediaInfo, ParsedTitle, PlaybackState, PlaybackStatus,
};
use crate::domain::presence::{DiscordActivity, DiscordButton};
use chrono::Utc;

pub struct BuildPresenceInput<'a> {
    pub playback: &'a PlaybackStatus,
    pub parsed: &'a ParsedTitle,
    pub media: Option<&'a MediaInfo>,
    pub profile: Option<&'a AuthProfile>,
}

/// Pure builder for Discord Rich Presence activity payloads.
#[derive(Debug, Default, Clone, Copy)]
pub struct BuildPresenceUseCase;

impl BuildPresenceUseCase {
    pub fn new() -> Self {
        Self
    }

    pub fn build(&self, input: BuildPresenceInput<'_>) -> DiscordActivity {
        self.build_with_now(input, Utc::now().timestamp())
    }

    pub fn build_with_now(&self, input: BuildPresenceInput<'_>, now_sec: i64) -> DiscordActivity {
        let BuildPresenceInput {
            playback,
            parsed,
            media,
            profile,
        } = input;

        let is_playing = playback.state == PlaybackState::Playing;
        let is_movie = media.and_then(|m| m.format) == Some(MediaFormat::Movie);

        let title = media
            .map(|m| m.title.as_str())
            .filter(|s| !s.is_empty())
            .or_else(|| (!parsed.title.is_empty()).then_some(parsed.title.as_str()))
            .unwrap_or(playback.raw_title.as_str());

        let score_label = media
            .and_then(|m| m.average_score)
            .filter(|&s| s > 0)
            .map(|score| format!("★ {:.1}", f64::from(score) / 10.0));

        let pause_clock = if !is_playing && playback.length > 0.0 {
            format!(
                " ({} / {})",
                format_clock(playback.time),
                format_clock(playback.length)
            )
        } else {
            String::new()
        };

        let primary_state = if is_movie {
            if is_playing {
                join_non_empty(vec![Some("Movie".to_string()), score_label], " · ")
            } else {
                format!("⏸ Movie · Paused{pause_clock}")
            }
        } else if let Some(episode) = parsed.episode {
            let ep_label = match media.and_then(|m| m.episodes) {
                Some(total) if total > 0 => format!("Ep {episode} of {total}"),
                _ => format!("Ep {episode}"),
            };
            if is_playing {
                join_non_empty(vec![Some(ep_label), score_label], " · ")
            } else {
                format!("⏸ {ep_label} · Paused{pause_clock}")
            }
        } else if is_playing {
            join_non_empty(vec![Some("Watching".to_string()), score_label], " · ")
        } else {
            format!("⏸ Paused{pause_clock}")
        };

        let season_year = media.and_then(|m| match (m.season.as_deref(), m.year) {
            (Some(season), Some(year)) if !season.is_empty() => Some(format!("{season} {year}")),
            _ => None,
        });
        let genres = media
            .and_then(|m| m.genres.as_ref())
            .map(|g| g.iter().take(2).cloned().collect::<Vec<_>>().join(", "))
            .filter(|s| !s.is_empty());

        let tooltip_text =
            join_non_empty(vec![Some(title.to_string()), season_year, genres], " · ");

        let profile_url = profile.and_then(|p| {
            (!p.username.is_empty()).then(|| {
                format!(
                    "{}/{}",
                    AniListEndpoints::USER_BASE_URL,
                    urlencoding_segment(&p.username)
                )
            })
        });

        let source_label = format_source_label(&playback.source);
        let small_image_parts = join_non_empty(
            vec![
                (!source_label.is_empty()).then(|| format!("Watching on {source_label}")),
                profile
                    .filter(|p| !p.username.is_empty())
                    .map(|p| format!("AniList: {}", p.username)),
            ],
            " · ",
        );

        let (start_timestamp, end_timestamp) = if is_playing && playback.length > 0.0 {
            let clamped_time = playback.time.clamp(0.0, playback.length);
            let start = now_sec - clamped_time.round() as i64;
            let end = start + playback.length.round() as i64;
            (Some(start), Some(end))
        } else {
            (None, None)
        };

        let mut buttons = Vec::new();
        if let Some(site_url) = media.map(|m| m.site_url.as_str()).filter(|s| !s.is_empty()) {
            buttons.push(DiscordButton {
                label: "View Anime".to_string(),
                url: site_url.to_string(),
            });
        }
        if let Some(url) = profile_url.as_ref() {
            buttons.push(DiscordButton {
                label: "AniList Profile".to_string(),
                url: url.clone(),
            });
        }

        DiscordActivity {
            details: truncate_chars(title, DiscordLimits::MAX_TEXT_LENGTH),
            details_url: media.map(|m| m.site_url.clone()),
            state: truncate_chars(&primary_state, DiscordLimits::MAX_TEXT_LENGTH),
            instance: true,
            large_image_key: media
                .and_then(|m| m.cover_image.clone())
                .filter(|s| !s.is_empty())
                .unwrap_or_else(|| DiscordLimits::FALLBACK_IMAGE_KEY.to_string()),
            large_image_url: media
                .map(|m| m.site_url.clone())
                .filter(|s| !s.is_empty())
                .or_else(|| media.and_then(|m| m.cover_image.clone())),
            large_image_text: truncate_chars(
                if tooltip_text.is_empty() {
                    DiscordLimits::FALLBACK_TEXT
                } else {
                    &tooltip_text
                },
                DiscordLimits::MAX_TEXT_LENGTH,
            ),
            small_image_key: profile
                .and_then(|p| p.avatar_url.clone())
                .filter(|s| !s.is_empty())
                .unwrap_or_else(|| DiscordLimits::FALLBACK_IMAGE_KEY.to_string()),
            small_image_url: profile_url,
            small_image_text: truncate_chars(
                if small_image_parts.is_empty() {
                    DiscordLimits::FALLBACK_TEXT
                } else {
                    &small_image_parts
                },
                DiscordLimits::MAX_TEXT_LENGTH,
            ),
            activity_type: DiscordLimits::ACTIVITY_TYPE_WATCHING,
            status_display_type: DiscordLimits::STATUS_DISPLAY_DETAILS,
            start_timestamp,
            end_timestamp,
            buttons,
        }
    }
}

fn join_non_empty(parts: Vec<Option<String>>, sep: &str) -> String {
    parts
        .into_iter()
        .flatten()
        .filter(|s| !s.is_empty())
        .collect::<Vec<_>>()
        .join(sep)
}

fn urlencoding_segment(input: &str) -> String {
    url::form_urlencoded::byte_serialize(input.as_bytes())
        .collect::<String>()
        .replace('+', "%20")
}
