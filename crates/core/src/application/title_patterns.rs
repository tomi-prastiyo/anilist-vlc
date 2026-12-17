use crate::config::defaults::Defaults;
use regex::Regex;
use std::collections::HashSet;
use std::sync::OnceLock;
use unicode_normalization::UnicodeNormalization;

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct SeasonPart {
    pub season: Option<u32>,
    pub part: Option<u32>,
}

fn compiled(cell: &'static OnceLock<Regex>, pattern: &str) -> &'static Regex {
    cell.get_or_init(|| Regex::new(pattern).expect("static regex must be valid"))
}

pub fn video_ext_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    compiled(&RE, r"(?i)\.(mkv|mp4|avi|webm|mov|flv|m4v)$")
}

pub fn square_brackets_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    compiled(&RE, r"[\s_.]*\[[^\]]*\][\s_.]*")
}

pub fn cjk_brackets_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    compiled(&RE, r"[\s_.]*【[^】]*】[\s_.]*")
}

pub fn parens_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    compiled(&RE, r"\s*\([^)]*\)\s*")
}

pub fn quality_tags_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    compiled(
        &RE,
        r"(?i)\b(1080p|720p|480p|2160p|4K|HEVC|x264|x265|10bit|WEB-DL|BluRay|BD|Subbed|Dubbed|END)\b",
    )
}

pub fn paren_year_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    compiled(&RE, r"\((19\d{2}|20\d{2})\)")
}

pub fn inline_year_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    compiled(
        &RE,
        r"(?i)\s+\b(19\d{2}|20\d{2})\b(?:\s+-|\s+(?:Episode|Ep\.?|E)\s*\d|\s*$)",
    )
}

pub fn year_suffix_paren_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    compiled(&RE, r"\s*\((?:19|20)\d{2}\)\s*")
}

pub fn year_suffix_end_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    compiled(&RE, r"\s+(?:19|20)\d{2}$")
}

pub fn season_word_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    compiled(&RE, r"(?i)\b(?:Season|Musim)\s*(\d{1,2})\b")
}

pub fn season_ordinal_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    compiled(&RE, r"(?i)\b(\d{1,2})(?:st|nd|rd|th)\s+Season\b")
}

pub fn season_short_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    compiled(&RE, r"(?i)\bS(\d{1,2})\b")
}

pub fn part_word_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    compiled(&RE, r"(?i)\b(?:Part|Cour)\s*(\d{1,2})\b")
}

pub fn part_strip_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    compiled(&RE, r"(?i)\bPart\s*\d+\b")
}

pub fn sxe_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    compiled(&RE, r"(?i)\b(\d{1,2})x(\d{1,4})\b")
}

pub fn compact_se_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    compiled(
        &RE,
        r"(?i)(?:\s*[-|]\s*)?\b[SM](\d{1,2})\s*[:.\-\s]*E(\d{1,4})\b",
    )
}

pub fn explicit_ep_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    compiled(
        &RE,
        r"(?i)(?:\s*[-|]\s*)?\b(?:episode|ep\.?|e)\s*[:.]?\s*(\d{1,4})\b",
    )
}

pub fn dash_ep_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    compiled(&RE, r"(?i)\s+-\s+(\d{1,4})(?:v\d+)?(?:\s*$|\s+-\s+.*$)")
}

pub fn version_ep_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    compiled(&RE, r"(?i)\s(\d{1,4})v\d+\b")
}

pub fn trailing_num_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    compiled(&RE, r"\s(\d{1,4})$")
}

pub fn season_part_prefix_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    compiled(&RE, r"(?i)\b(?:Season|Part|Cour|Musim|Vol\.?)$")
}

pub fn episode_movie_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    compiled(&RE, r"(?i)\bEpisode\s+Movie\b")
}

pub fn episode_ova_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    compiled(&RE, r"(?i)\bEpisode\s+OVA\b")
}

pub fn trailing_punct_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    compiled(&RE, r"[\s\-|:.]+$")
}

pub fn whitespace_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    compiled(&RE, r"\s+")
}

pub fn non_word_unicode_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    compiled(&RE, r"[^\p{L}\p{N}\s]")
}

pub fn wants_ova_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    compiled(&RE, r"(?i)\b(ova|oad)\b")
}

pub fn wants_special_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    compiled(&RE, r"(?i)\bspecial\b")
}

pub fn wants_movie_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    compiled(&RE, r"(?i)\b(movie|film)\b")
}

pub fn wants_music_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    compiled(&RE, r"(?i)\bmusic\b")
}

/// Normalizes a title via NFKD + lowercase + Unicode non-alphanumeric cleanup.
pub fn normalize_title(title: &str) -> String {
    let nfkd: String = title.to_lowercase().nfkd().collect();
    let cleaned = non_word_unicode_re().replace_all(&nfkd, " ");
    whitespace_re()
        .replace_all(&cleaned, " ")
        .trim()
        .to_string()
}

pub fn strip_year_suffix(title: &str) -> String {
    let no_paren = year_suffix_paren_re().replace_all(title, " ");
    let no_end = year_suffix_end_re().replace(&no_paren, "");
    whitespace_re().replace_all(&no_end, " ").trim().to_string()
}

pub fn expand_season_shorthand(title: &str) -> String {
    season_short_re()
        .replace_all(title, "Season $1")
        .trim()
        .to_string()
}

pub fn extract_sub_titles(title: &str) -> Vec<String> {
    let full_norm = normalize_title(title);
    let mut seen = HashSet::new();
    let mut unique = Vec::new();

    for part in title.split(['!', ':', '|', '/']) {
        let trimmed = part.trim();
        if trimmed.chars().count() < 3 {
            continue;
        }
        let key = normalize_title(trimmed);
        if !key.is_empty() && key != full_norm && seen.insert(key) {
            unique.push(trimmed.to_string());
        }
    }

    unique
}

pub fn extract_season_part(text: &str) -> SeasonPart {
    let season = season_word_re()
        .captures(text)
        .or_else(|| season_ordinal_re().captures(text))
        .or_else(|| season_short_re().captures(text))
        .and_then(|caps| caps.get(1))
        .and_then(|m| m.as_str().parse::<u32>().ok())
        .filter(|&n| n > 0);

    let part = part_word_re()
        .captures(text)
        .and_then(|caps| caps.get(1))
        .and_then(|m| m.as_str().parse::<u32>().ok())
        .filter(|&n| n > 0);

    SeasonPart { season, part }
}

pub fn extract_significant_words(text: &str) -> Vec<String> {
    normalize_title(text)
        .split(' ')
        .filter(|w| w.chars().count() > 2)
        .map(ToString::to_string)
        .collect()
}

pub fn is_long_single_video(episode: Option<u32>, playback_length_seconds: Option<f64>) -> bool {
    let Some(length) = playback_length_seconds else {
        return false;
    };
    if length < Defaults::MOVIE_DURATION_THRESHOLD_SECONDS as f64 {
        return false;
    }
    episode.is_none_or(|ep| ep == 1)
}

/// Shared duration bucket key used by both `MediaResolverService` and `SyncOrchestrator`.
pub fn duration_bucket(episode: Option<u32>, playback_length_seconds: Option<f64>) -> String {
    if !is_long_single_video(episode, playback_length_seconds) {
        return "std".to_string();
    }
    let step = Defaults::DURATION_BUCKET_STEP_SECONDS;
    let bucket = ((playback_length_seconds.unwrap_or(0.0)) / step).round() as u64;
    format!("long-{bucket}")
}
