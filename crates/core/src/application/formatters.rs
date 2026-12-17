use crate::config::defaults::source_labels;

/// Formats seconds into `MM:SS` or `H:MM:SS`.
pub fn format_clock(total_seconds: f64) -> String {
    let safe = if total_seconds.is_finite() && total_seconds > 0.0 {
        total_seconds.floor() as u64
    } else {
        0
    };
    let hours = safe / 3600;
    let minutes = (safe % 3600) / 60;
    let seconds = safe % 60;

    if hours > 0 {
        format!("{hours}:{minutes:02}:{seconds:02}")
    } else {
        format!("{minutes:02}:{seconds:02}")
    }
}

/// Converts internal playback source slugs (e.g., `"disneyplus"`, `"vlc"`) into display labels.
pub fn format_source_label(source: &str) -> String {
    let clean = source.trim().to_lowercase();
    if clean.is_empty() {
        return String::new();
    }

    let labels = source_labels();
    if let Some(label) = labels.get(&clean) {
        return label.clone();
    }

    clean
        .split(|c: char| c == '-' || c == '_' || c.is_whitespace())
        .filter(|w| !w.is_empty())
        .map(|word| {
            let mut chars = word.chars();
            match chars.next() {
                Some(first) => {
                    let mut out = String::new();
                    out.extend(first.to_uppercase());
                    out.push_str(chars.as_str());
                    out
                }
                None => String::new(),
            }
        })
        .collect::<Vec<_>>()
        .join(" ")
}

/// Truncates a string to at most `max_chars` Unicode scalar values, appending `...` when truncated.
pub fn truncate_chars(text: &str, max_chars: usize) -> String {
    if text.chars().count() <= max_chars {
        return text.to_string();
    }
    if max_chars <= 3 {
        return text.chars().take(max_chars).collect();
    }
    let prefix: String = text.chars().take(max_chars - 3).collect();
    format!("{prefix}...")
}
