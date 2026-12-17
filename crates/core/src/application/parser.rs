use crate::application::title_patterns::*;
use crate::domain::models::ParsedTitle;
use crate::domain::ports::TitleParser;

/// Rule-based anime filename and stream title parser.
/// Preserves numeric titles (e.g. "86", "Mob Psycho 100", "Steins;Gate 0")
/// while cleanly extracting season, release year, and episode numbers.
#[derive(Debug, Default, Clone, Copy)]
pub struct AnimeTitleParser;

impl AnimeTitleParser {
    pub fn new() -> Self {
        Self
    }

    pub fn parse_title(&self, raw_title: &str, episode_hint: Option<&str>) -> ParsedTitle {
        let year = extract_year(raw_title);
        let cleaned = sanitize(raw_title);
        let season = extract_season(&cleaned);

        if let Some(hint) = episode_hint.map(str::trim).filter(|s| !s.is_empty()) {
            if let Ok(hint_num) = hint.parse::<u32>() {
                if hint_num > 0 {
                    return ParsedTitle {
                        title: final_cleanup(&cleaned),
                        episode: Some(hint_num),
                        season,
                        year,
                    };
                }
            }
        }

        let (title, episode, detected_season) = extract_episode(&cleaned);
        ParsedTitle {
            title: final_cleanup(&title),
            episode,
            season: season.or(detected_season),
            year,
        }
    }
}

impl TitleParser for AnimeTitleParser {
    fn parse(&self, raw_title: &str, episode_hint: Option<&str>) -> ParsedTitle {
        self.parse_title(raw_title, episode_hint)
    }
}

fn extract_year(raw: &str) -> Option<u32> {
    if let Some(caps) = paren_year_re().captures(raw) {
        if let Some(m) = caps.get(1) {
            return m.as_str().parse::<u32>().ok();
        }
    }
    if let Some(caps) = inline_year_re().captures(raw) {
        if let Some(m) = caps.get(1) {
            return m.as_str().parse::<u32>().ok();
        }
    }
    None
}

fn sanitize(raw: &str) -> String {
    let mut result = raw
        .trim()
        .replace("&#39;", "'")
        .replace("&amp;", "&")
        .replace("&quot;", "\"")
        .replace("&lt;", "<")
        .replace("&gt;", ">");

    result = video_ext_re().replace(&result, "").into_owned();
    result = square_brackets_re().replace_all(&result, " ").into_owned();
    result = cjk_brackets_re().replace_all(&result, " ").into_owned();
    result = parens_re().replace_all(&result, " ").into_owned();

    if !result.contains(' ') {
        result = result.replace(['.', '_'], " ");
    }

    result = quality_tags_re().replace_all(&result, " ").into_owned();
    whitespace_re().replace_all(&result, " ").trim().to_string()
}

fn extract_season(text: &str) -> Option<u32> {
    season_word_re()
        .captures(text)
        .or_else(|| compact_se_re().captures(text))
        .or_else(|| season_short_re().captures(text))
        .or_else(|| sxe_re().captures(text))
        .and_then(|caps| caps.get(1))
        .and_then(|m| m.as_str().parse::<u32>().ok())
        .filter(|&n| n > 0)
}

fn extract_episode(text: &str) -> (String, Option<u32>, Option<u32>) {
    if episode_movie_re().is_match(text) {
        let title = episode_movie_re().replace(text, "").into_owned();
        return (title, Some(1), None);
    }

    if episode_ova_re().is_match(text) {
        let title = episode_ova_re().replace(text, "").into_owned();
        return (title, None, None);
    }

    // 1. Season x Episode (e.g., "Attack on Titan 2x05")
    if let Some(caps) = sxe_re().captures(text) {
        let whole = caps.get(0).expect("group 0 always exists");
        let season_num = caps
            .get(1)
            .and_then(|m| m.as_str().parse::<u32>().ok())
            .filter(|&n| n > 0);
        let ep_num = caps
            .get(2)
            .and_then(|m| m.as_str().parse::<u32>().ok())
            .unwrap_or(0);
        if ep_num > 0 {
            return (
                text[..whole.start()].trim().to_string(),
                Some(ep_num),
                season_num,
            );
        }
    }

    // 1b. Compact Season+Episode format (e.g., "S1:E5", "S02E04", "M1 E12")
    if let Some(caps) = compact_se_re().captures(text) {
        let whole = caps.get(0).expect("group 0 always exists");
        let season_num = caps
            .get(1)
            .and_then(|m| m.as_str().parse::<u32>().ok())
            .filter(|&n| n > 0);
        let ep_num = caps
            .get(2)
            .and_then(|m| m.as_str().parse::<u32>().ok())
            .unwrap_or(0);
        if ep_num > 0 {
            return (
                text[..whole.start()].trim().to_string(),
                Some(ep_num),
                season_num,
            );
        }
    }

    // 2. Explicit episode keyword ("Episode 12", "Ep. 04", "E12")
    if let Some(caps) = explicit_ep_re().captures(text) {
        let whole = caps.get(0).expect("group 0 always exists");
        let ep_num = caps
            .get(1)
            .and_then(|m| m.as_str().parse::<u32>().ok())
            .unwrap_or(0);
        if ep_num > 0 {
            return (text[..whole.start()].trim().to_string(), Some(ep_num), None);
        }
    }

    // 3. Dash-separated episode ("86 - Eighty Six - 01" or "Mob Psycho 100 - 05")
    if let Some(caps) = dash_ep_re().captures(text) {
        let whole = caps.get(0).expect("group 0 always exists");
        let ep_num = caps
            .get(1)
            .and_then(|m| m.as_str().parse::<u32>().ok())
            .unwrap_or(0);
        if ep_num > 0 {
            return (text[..whole.start()].trim().to_string(), Some(ep_num), None);
        }
    }

    // 4. Versioned episode ("Some Anime Name 08v2")
    if let Some(caps) = version_ep_re().captures(text) {
        let whole = caps.get(0).expect("group 0 always exists");
        let ep_num = caps
            .get(1)
            .and_then(|m| m.as_str().parse::<u32>().ok())
            .unwrap_or(0);
        if ep_num > 0 {
            return (text[..whole.start()].trim().to_string(), Some(ep_num), None);
        }
    }

    // 5. Trailing standalone positive number not part of Season/Part/Cour
    if let Some(caps) = trailing_num_re().captures(text) {
        let whole = caps.get(0).expect("group 0 always exists");
        let prefix = &text[..whole.start()];
        let is_season_or_part = season_part_prefix_re().is_match(prefix.trim());
        let ep_num = caps
            .get(1)
            .and_then(|m| m.as_str().parse::<u32>().ok())
            .unwrap_or(0);
        if !is_season_or_part && ep_num > 0 {
            return (prefix.trim().to_string(), Some(ep_num), None);
        }
    }

    (text.to_string(), None, None)
}

fn final_cleanup(title: &str) -> String {
    let stripped = trailing_punct_re().replace(title, "");
    whitespace_re()
        .replace_all(&stripped, " ")
        .trim()
        .to_string()
}
