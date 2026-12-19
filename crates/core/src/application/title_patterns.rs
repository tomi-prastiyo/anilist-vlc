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

pub fn season_glued_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    compiled(&RE, r"(?i)\b(Season|Musim)(\d{1,2})\b")
}

pub fn cjk_season_digits_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    compiled(&RE, r"第\s*([0-9０-９]{1,2})\s*(?:期|シリーズ)")
}

pub fn cjk_season_katakana_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    compiled(&RE, r"シーズン\s*([0-9０-９]{1,2})")
}

pub fn cjk_season_kanji_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    compiled(&RE, r"第([二三四五六七八九])(?:期|シリーズ)")
}

pub fn cjk_season_circled_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    compiled(&RE, r"([②③④⑤⑥⑦⑧⑨])\s*$")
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

const STOPWORDS: &[&str] = &[
    "the", "and", "for", "with", "from", "that", "this", "into", "does", "not", "was", "were",
    "are", "been", "has", "have", "had", "will", "would", "could", "should", "can", "your",
    "his", "her", "its", "our", "their", "who", "which", "what", "where", "when", "why", "how",
    "but", "nor", "yet", "than", "then", "there", "here", "very", "just", "also", "only",
    "about", "most", "some", "such", "more", "other", "all", "any", "out", "off",
];

fn is_cjk_char(ch: char) -> bool {
    matches!(
        ch,
        '\u{3040}'..='\u{309F}'
            | '\u{30A0}'..='\u{30FF}'
            | '\u{31F0}'..='\u{31FF}'
            | '\u{3400}'..='\u{4DBF}'
            | '\u{4E00}'..='\u{9FFF}'
            | '\u{AC00}'..='\u{D7AF}'
            | '\u{1100}'..='\u{11FF}'
            | '\u{FF66}'..='\u{FF9F}'
    )
}

fn fold_latin_diacritics(ch: char, out: &mut String) {
    if ('\u{00C0}'..='\u{024F}').contains(&ch) || ('\u{1E00}'..='\u{1EFF}').contains(&ch) {
        for decomposed in ch.nfkd() {
            if !('\u{0300}'..='\u{036F}').contains(&decomposed) {
                out.push(decomposed);
            }
        }
    } else {
        out.push(ch);
    }
}

fn parse_cjk_season_num(token: &str) -> Option<u32> {
    let ascii: String = token
        .chars()
        .map(|c| match c {
            '０'..='９' => char::from_u32(('0' as u32) + (c as u32 - '０' as u32)).unwrap_or(c),
            _ => c,
        })
        .collect();
    if let Ok(n) = ascii.parse::<u32>() {
        return (n > 0).then_some(n);
    }
    match token {
        "二" | "②" => Some(2),
        "三" | "③" => Some(3),
        "四" | "④" => Some(4),
        "五" | "⑤" => Some(5),
        "六" | "⑥" => Some(6),
        "七" | "⑦" => Some(7),
        "八" | "⑧" => Some(8),
        "九" | "⑨" => Some(9),
        _ => None,
    }
}

/// Normalizes a title via NFKC + Latin diacritic folding + lowercase + Unicode non-alphanumeric cleanup.
pub fn normalize_title(title: &str) -> String {
    let mut folded = String::with_capacity(title.len());
    for ch in title.nfkc() {
        fold_latin_diacritics(ch, &mut folded);
    }
    let lower = folded.to_lowercase();
    let cleaned = non_word_unicode_re().replace_all(&lower, " ");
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
    let expanded_short = season_short_re().replace_all(title, "Season $1");
    let expanded_glued = season_glued_re().replace_all(&expanded_short, "$1 $2");
    expanded_glued.trim().to_string()
}

pub fn strip_season_suffix(text: &str) -> String {
    let s = season_word_re().replace_all(text, " ");
    let s = season_ordinal_re().replace_all(&s, " ");
    let s = season_short_re().replace_all(&s, " ");
    let s = cjk_season_digits_re().replace_all(&s, " ");
    let s = cjk_season_kanji_re().replace_all(&s, " ");
    let s = cjk_season_katakana_re().replace_all(&s, " ");
    let s = cjk_season_circled_re().replace_all(&s, "");
    let s = trailing_punct_re().replace(s.trim(), "");
    whitespace_re().replace_all(&s, " ").trim().to_string()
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
        .or_else(|| cjk_season_digits_re().captures(text))
        .or_else(|| cjk_season_katakana_re().captures(text))
        .or_else(|| cjk_season_kanji_re().captures(text))
        .or_else(|| cjk_season_circled_re().captures(text))
        .and_then(|caps| caps.get(1))
        .and_then(|m| parse_cjk_season_num(m.as_str()));

    let part = part_word_re()
        .captures(text)
        .and_then(|caps| caps.get(1))
        .and_then(|m| m.as_str().parse::<u32>().ok())
        .filter(|&n| n > 0);

    SeasonPart { season, part }
}

pub fn extract_significant_words(text: &str) -> Vec<String> {
    let normalized = normalize_title(text);
    let mut seen_all = HashSet::new();
    let mut all_valid = Vec::new();
    let mut filtered = Vec::new();

    for token in normalized.split(' ') {
        if token.is_empty() {
            continue;
        }
        let char_count = token.chars().count();
        let keep_len = char_count > 2 || (char_count >= 2 && token.chars().any(is_cjk_char));
        if !keep_len || !seen_all.insert(token) {
            continue;
        }
        all_valid.push(token.to_string());
        if !STOPWORDS.contains(&token) {
            filtered.push(token.to_string());
        }
    }

    if filtered.is_empty() {
        all_valid
    } else {
        filtered
    }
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
