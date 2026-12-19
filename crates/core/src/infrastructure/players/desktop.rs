use crate::domain::models::{ConnectionStatus, HealthSnapshot, PlaybackStatus};
use crate::domain::ports::MediaPlayerAdapter;
use crate::error::AppResult;
use async_trait::async_trait;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};

const SMTC_DENY_TOKENS: &[&str] = &[
    "chrome",
    "msedge",
    "edge",
    "firefox",
    "brave",
    "opera",
    "vivaldi",
    "arc",
    "waterfox",
    "floorp",
    "zen",
    "iexplore",
    "spotify",
    "applemusic",
    "itunes",
    "foobar2000",
    "musicbee",
    "aimp",
    "winamp",
    "ytmusic",
    "tidal",
    "deezer",
    "soundcloud",
    "discord",
    "teams",
    "zoom",
    "slack",
    "whatsapp",
    "vlc",
];

const PLAYER_SUFFIXES: &[&str] = &[
    " - Media Player Classic Home Cinema",
    " - Media Player Classic - Home Cinema",
    " - Media Player Classic",
    " - MPC-HC",
    " - MPC-BE",
    " - PotPlayer Mini 64",
    " - PotPlayer Mini",
    " - Daum PotPlayer",
    " - PotPlayer",
    " - mpv.net",
    " - mpv",
    " - KMPlayer 64X",
    " - KMPlayer",
    " - GOM Player",
    " - SMPlayer",
    " - Windows Media Player",
    " - Media Player",
    " - BS.Player",
    " - Kodi",
    " - Jellyfin Media Player",
    " - Plex",
];

const IDLE_TITLES: &[&str] = &[
    "",
    "potplayer",
    "potplayer mini",
    "daum potplayer",
    "potplayer mini 64",
    "media player classic",
    "media player classic home cinema",
    "media player classic - home cinema",
    "mpc-hc",
    "mpc-hc x64",
    "mpc-be",
    "mpc-be x64",
    "mpv",
    "mpv.net",
    "kmplayer",
    "kmplayer 64x",
    "gom player",
    "smplayer",
    "windows media player",
    "media player",
    "bs.player",
    "kodi",
    "jellyfin media player",
    "jellyfin",
    "plex",
    "open file",
    "options",
    "preferences",
    "settings",
    "about",
];

/// Classifies a Windows SMTC session AUMID into a canonical source slug.
/// Explicitly rejects browsers, music/chat apps, and VLC to prevent duplicate or false tracking.
pub fn classify_smtc_source(aumid: &str, is_video: bool) -> Option<&'static str> {
    let lower = aumid.trim().to_ascii_lowercase();
    if lower.is_empty() {
        return None;
    }

    if SMTC_DENY_TOKENS.iter().any(|tok| lower.contains(tok)) {
        return None;
    }

    if lower.contains("zunevideo") {
        Some("movies_tv")
    } else if lower.contains("windowsmediaplayer")
        || lower.contains("media.player")
        || lower.contains("mediaplayer")
        || lower.contains("wmplayer")
    {
        Some("wmp")
    } else if lower.contains("potplayer") {
        Some("potplayer")
    } else if lower.contains("mpc-hc") || lower.contains("mpchc") {
        Some("mpchc")
    } else if lower.contains("mpc-be") || lower.contains("mpcbe") {
        Some("mpcbe")
    } else if lower.contains("mpc-qt") {
        Some("mpcqt")
    } else if lower.contains("mpv") {
        Some("mpv")
    } else if lower.contains("kodi") {
        Some("kodi")
    } else if lower.contains("jellyfin") {
        Some("jellyfin")
    } else if lower.contains("plex") {
        Some("plex")
    } else if lower.contains("screenbox") {
        Some("screenbox")
    } else if lower.contains("gom") {
        Some("gom")
    } else if lower.contains("kmplayer") {
        Some("kmplayer")
    } else if lower.contains("smplayer") {
        Some("smplayer")
    } else if lower.contains("haruna") {
        Some("haruna")
    } else if is_video {
        Some("desktop")
    } else {
        None
    }
}

const WINRT_UNIX_EPOCH_TICKS: i64 = 116_444_736_000_000_000;
const TICKS_PER_SECOND: f64 = 10_000_000.0;
const MAX_SMTC_EXTRAPOLATION_TICKS: i64 = 24 * 3600 * 10_000_000;

/// Computes `(length_secs, live_position_secs)` from Windows SMTC timeline properties,
/// extrapolating elapsed wall-clock time since `LastUpdatedTime` while playing.
pub fn compute_smtc_timeline(
    start_ticks: i64,
    end_ticks: i64,
    pos_ticks: i64,
    last_updated_universal_ticks: i64,
    now_unix_ms: u64,
    is_playing: bool,
    playback_rate: f64,
) -> (f64, f64) {
    let len_secs = if end_ticks > start_ticks {
        crate::domain::models::sanitize_seconds(
            (end_ticks - start_ticks) as f64 / TICKS_PER_SECOND,
        )
    } else {
        0.0
    };
    let base_pos = if pos_ticks > start_ticks {
        crate::domain::models::sanitize_seconds(
            (pos_ticks - start_ticks) as f64 / TICKS_PER_SECOND,
        )
    } else {
        0.0
    };

    let mut live_pos = base_pos;
    if is_playing && last_updated_universal_ticks > WINRT_UNIX_EPOCH_TICKS {
        let now_winrt_ticks = (now_unix_ms as i64)
            .saturating_mul(10_000)
            .saturating_add(WINRT_UNIX_EPOCH_TICKS);
        let elapsed_ticks = now_winrt_ticks.saturating_sub(last_updated_universal_ticks);
        if elapsed_ticks > 0 && elapsed_ticks < MAX_SMTC_EXTRAPOLATION_TICKS {
            let rate = if playback_rate.is_finite() && (0.25..=4.0).contains(&playback_rate) {
                playback_rate
            } else {
                1.0
            };
            live_pos = base_pos + (elapsed_ticks as f64 / TICKS_PER_SECOND) * rate;
        }
    }

    if len_secs > 0.0 {
        live_pos = live_pos.min(len_secs);
    }

    (len_secs, crate::domain::models::sanitize_seconds(live_pos))
}

/// Identifies a supported desktop video player window and extracts its cleaned media title.
pub fn extract_title_from_window(
    exe_name: &str,
    class_name: &str,
    window_title: &str,
) -> Option<(&'static str, String)> {
    let exe = exe_name.trim().to_ascii_lowercase();
    let cls = class_name.trim().to_ascii_lowercase();

    if exe == "vlc.exe" {
        return None;
    }

    let source = match exe.as_str() {
        "potplayermini64.exe" | "potplayermini.exe" | "potplayer64.exe" | "potplayer.exe" => {
            "potplayer"
        }
        "mpc-hc64.exe" | "mpc-hc.exe" => "mpchc",
        "mpc-be64.exe" | "mpc-be.exe" => "mpcbe",
        "mpv.exe" | "mpvnet.exe" => "mpv",
        "kmplayer.exe" | "kmplayer64.exe" => "kmplayer",
        "gom.exe" | "gom64.exe" => "gom",
        "smplayer.exe" => "smplayer",
        "wmplayer.exe" => "wmp",
        "bsplayer.exe" => "bsplayer",
        "kodi.exe" => "kodi",
        "jellyfinmediaplayer.exe" => "jellyfin",
        "plex.exe" | "plexhtpc.exe" => "plex",
        _ => match cls.as_str() {
            "potplayer" | "potplayer64" => "potplayer",
            _ => return None,
        },
    };

    let cleaned = strip_player_suffix(window_title);
    if is_idle_window_title(&cleaned) {
        return None;
    }

    Some((source, cleaned))
}

fn strip_player_suffix(raw: &str) -> String {
    let mut title = raw.trim().to_string();
    let lower = title.to_ascii_lowercase();
    for suffix in PLAYER_SUFFIXES {
        let suf_lower = suffix.to_ascii_lowercase();
        if lower.ends_with(&suf_lower) {
            let cut = title.len().saturating_sub(suffix.len());
            title = title[..cut].trim().to_string();
            break;
        }
    }
    title
}

fn is_idle_window_title(title: &str) -> bool {
    let lower = title.trim().to_ascii_lowercase();
    IDLE_TITLES.contains(&lower.as_str())
}

/// Zero-config desktop media detector combining PotPlayer native IPC, Windows SMTC,
/// and Win32 window-title fallback for common desktop video players.
pub struct DesktopMediaAdapter {
    enabled: AtomicBool,
    last_active_source: Mutex<Option<String>>,
    skip_mpc: Arc<dyn Fn() -> bool + Send + Sync>,
    skip_mpv: Arc<dyn Fn() -> bool + Send + Sync>,
}

impl DesktopMediaAdapter {
    pub fn new(
        enabled: bool,
        skip_mpc: Arc<dyn Fn() -> bool + Send + Sync>,
        skip_mpv: Arc<dyn Fn() -> bool + Send + Sync>,
    ) -> Self {
        Self {
            enabled: AtomicBool::new(enabled),
            last_active_source: Mutex::new(None),
            skip_mpc,
            skip_mpv,
        }
    }

    pub fn set_enabled(&self, enabled: bool) {
        self.enabled.store(enabled, Ordering::SeqCst);
        if !enabled {
            *self
                .last_active_source
                .lock()
                .expect("desktop source lock poisoned") = None;
        }
    }

    pub fn is_enabled(&self) -> bool {
        self.enabled.load(Ordering::SeqCst)
    }

    pub fn active_source(&self) -> Option<String> {
        self.last_active_source
            .lock()
            .expect("desktop source lock poisoned")
            .clone()
    }
}

#[async_trait]
impl MediaPlayerAdapter for DesktopMediaAdapter {
    async fn get_playback_status(&self) -> AppResult<Option<PlaybackStatus>> {
        if !self.enabled.load(Ordering::SeqCst) {
            return Ok(None);
        }

        let skip_mpc = (self.skip_mpc)();
        let skip_mpv = (self.skip_mpv)();

        let status = poll_platform_desktop(skip_mpc, skip_mpv).await;
        *self
            .last_active_source
            .lock()
            .expect("desktop source lock poisoned") = status.as_ref().map(|s| s.source.clone());

        Ok(status)
    }

    fn get_health_status(&self) -> HealthSnapshot {
        if !self.enabled.load(Ordering::SeqCst) {
            return HealthSnapshot {
                status: ConnectionStatus::Unconfigured,
                message: "Disabled in settings".to_string(),
            };
        }
        let active = self.active_source();
        HealthSnapshot {
            status: ConnectionStatus::Online,
            message: match active {
                Some(src) => format!("Tracking {src}"),
                None => "Listening for desktop video players".to_string(),
            },
        }
    }
}

#[cfg(windows)]
async fn poll_platform_desktop(skip_mpc: bool, skip_mpv: bool) -> Option<PlaybackStatus> {
    use std::time::Duration;

    tokio::time::timeout(
        Duration::from_millis(1_500),
        tokio::task::spawn_blocking(move || win32::poll_windows_media(skip_mpc, skip_mpv)),
    )
    .await
    .ok()
    .and_then(Result::ok)
    .flatten()
}

#[cfg(not(windows))]
async fn poll_platform_desktop(_skip_mpc: bool, _skip_mpv: bool) -> Option<PlaybackStatus> {
    None
}

#[cfg(windows)]
mod win32 {
    use super::{extract_title_from_window, strip_player_suffix, classify_smtc_source};
    use crate::domain::models::{sanitize_seconds, PlaybackState, PlaybackStatus};
    use windows::core::BOOL;
    use windows::Media::Control::{
        GlobalSystemMediaTransportControlsSessionManager,
        GlobalSystemMediaTransportControlsSessionPlaybackStatus,
    };
    use windows::Media::MediaPlaybackType;
    use windows::Win32::Foundation::{CloseHandle, HWND, LPARAM, WPARAM};
    use windows::Win32::System::Threading::{
        OpenProcess, QueryFullProcessImageNameW, PROCESS_NAME_WIN32,
        PROCESS_QUERY_LIMITED_INFORMATION,
    };
    use windows::Win32::UI::WindowsAndMessaging::{
        EnumWindows, GetClassNameW, GetWindowTextLengthW, GetWindowTextW,
        GetWindowThreadProcessId, IsWindowVisible, SendMessageTimeoutW, SMTO_ABORTIFHUNG,
        WM_USER,
    };

    const POTPLAYER_GET_TOTAL_TIME: usize = 0x5002;
    const POTPLAYER_GET_CURRENT_TIME: usize = 0x5004;
    const POTPLAYER_GET_PLAY_STATUS: usize = 0x5006;

    enum PotPlayerIpc {
        Active(PlaybackStatus),
        Stopped,
        Unavailable,
    }

    struct ScanContext {
        skip_mpc: bool,
        skip_mpv: bool,
        potplayer_playing: Option<PlaybackStatus>,
        potplayer_paused: Option<PlaybackStatus>,
        window_fallback: Option<PlaybackStatus>,
    }

    pub fn poll_windows_media(skip_mpc: bool, skip_mpv: bool) -> Option<PlaybackStatus> {
        let mut ctx = ScanContext {
            skip_mpc,
            skip_mpv,
            potplayer_playing: None,
            potplayer_paused: None,
            window_fallback: None,
        };

        unsafe {
            let lparam = LPARAM(&mut ctx as *mut ScanContext as isize);
            let _ = EnumWindows(Some(enum_window_proc), lparam);
        }

        if let Some(playing) = ctx.potplayer_playing {
            return Some(playing);
        }

        let (smtc_playing, smtc_paused) = poll_smtc(skip_mpc, skip_mpv);
        if let Some(playing) = smtc_playing {
            return Some(playing);
        }
        if let Some(paused) = ctx.potplayer_paused {
            return Some(paused);
        }
        if let Some(paused) = smtc_paused {
            return Some(paused);
        }
        ctx.window_fallback
    }

    unsafe extern "system" fn enum_window_proc(hwnd: HWND, lparam: LPARAM) -> BOOL {
        if !IsWindowVisible(hwnd).as_bool() {
            return BOOL(1);
        }

        let title_len = GetWindowTextLengthW(hwnd);
        if title_len <= 0 {
            return BOOL(1);
        }

        let mut title_buf = vec![0u16; (title_len as usize) + 1];
        let copied = GetWindowTextW(hwnd, &mut title_buf);
        if copied <= 0 {
            return BOOL(1);
        }
        let window_title = String::from_utf16_lossy(&title_buf[..copied as usize]);

        let mut class_buf = [0u16; 128];
        let class_len = GetClassNameW(hwnd, &mut class_buf);
        let class_name = if class_len > 0 {
            String::from_utf16_lossy(&class_buf[..class_len as usize])
        } else {
            String::new()
        };

        let mut pid = 0u32;
        GetWindowThreadProcessId(hwnd, Some(&mut pid));
        let exe_name = if pid != 0 {
            query_process_exe_name(pid).unwrap_or_default()
        } else {
            String::new()
        };

        let Some((source, cleaned_title)) =
            extract_title_from_window(&exe_name, &class_name, &window_title)
        else {
            return BOOL(1);
        };

        let ctx = &mut *(lparam.0 as *mut ScanContext);

        if (source == "mpchc" || source == "mpcbe") && ctx.skip_mpc {
            return BOOL(1);
        }
        if source == "mpv" && ctx.skip_mpv {
            return BOOL(1);
        }

        if source == "potplayer" {
            match query_potplayer_ipc(hwnd, &cleaned_title) {
                PotPlayerIpc::Active(status) => {
                    match status.state {
                        PlaybackState::Playing if ctx.potplayer_playing.is_none() => {
                            ctx.potplayer_playing = Some(status);
                        }
                        PlaybackState::Paused if ctx.potplayer_paused.is_none() => {
                            ctx.potplayer_paused = Some(status);
                        }
                        _ => {}
                    }
                    return BOOL(1);
                }
                PotPlayerIpc::Stopped => return BOOL(1),
                PotPlayerIpc::Unavailable => {}
            }
        }

        if ctx.window_fallback.is_none() {
            ctx.window_fallback = Some(PlaybackStatus {
                source: source.to_string(),
                raw_title: cleaned_title,
                episode_hint: None,
                alt_titles: Vec::new(),
                length: 0.0,
                time: 0.0,
                state: PlaybackState::Playing,
            });
        }

        BOOL(1)
    }

    unsafe fn query_process_exe_name(pid: u32) -> Option<String> {
        let handle = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, pid).ok()?;
        let mut buf = vec![0u16; 512];
        let mut len = buf.len() as u32;
        let ok = QueryFullProcessImageNameW(
            handle,
            PROCESS_NAME_WIN32,
            windows::core::PWSTR(buf.as_mut_ptr()),
            &mut len,
        )
        .is_ok();
        let _ = CloseHandle(handle);

        if !ok || len == 0 {
            return None;
        }
        let full_path = String::from_utf16_lossy(&buf[..len as usize]);
        full_path
            .rsplit(['\\', '/'])
            .next()
            .map(ToString::to_string)
    }

    unsafe fn query_potplayer_ipc(hwnd: HWND, cleaned_title: &str) -> PotPlayerIpc {
        let mut play_status: usize = 0;
        let ok_status = SendMessageTimeoutW(
            hwnd,
            WM_USER,
            WPARAM(POTPLAYER_GET_PLAY_STATUS),
            LPARAM(0),
            SMTO_ABORTIFHUNG,
            250,
            Some(&mut play_status),
        );
        if ok_status.0 == 0 {
            return PotPlayerIpc::Unavailable;
        }
        if play_status == 0 || play_status == usize::MAX {
            return PotPlayerIpc::Stopped;
        }

        let state = match play_status {
            2 => PlaybackState::Playing,
            1 => PlaybackState::Paused,
            _ => return PotPlayerIpc::Stopped,
        };

        let mut total_ms: usize = 0;
        let ok_total = SendMessageTimeoutW(
            hwnd,
            WM_USER,
            WPARAM(POTPLAYER_GET_TOTAL_TIME),
            LPARAM(0),
            SMTO_ABORTIFHUNG,
            250,
            Some(&mut total_ms),
        );
        if ok_total.0 == 0 || total_ms == 0 || total_ms == usize::MAX {
            return PotPlayerIpc::Unavailable;
        }

        let mut pos_ms: usize = 0;
        let ok_pos = SendMessageTimeoutW(
            hwnd,
            WM_USER,
            WPARAM(POTPLAYER_GET_CURRENT_TIME),
            LPARAM(0),
            SMTO_ABORTIFHUNG,
            250,
            Some(&mut pos_ms),
        );
        let length = sanitize_seconds((total_ms as f64) / 1000.0);
        let mut time = if ok_pos.0 != 0 && pos_ms != usize::MAX {
            sanitize_seconds((pos_ms as f64) / 1000.0)
        } else {
            0.0
        };
        if length > 0.0 {
            time = time.min(length);
        }

        PotPlayerIpc::Active(PlaybackStatus {
            source: "potplayer".to_string(),
            raw_title: cleaned_title.to_string(),
            episode_hint: None,
            alt_titles: Vec::new(),
            length,
            time,
            state,
        })
    }

    fn poll_smtc(skip_mpc: bool, skip_mpv: bool) -> (Option<PlaybackStatus>, Option<PlaybackStatus>) {
        let Ok(manager_op) = GlobalSystemMediaTransportControlsSessionManager::RequestAsync()
        else {
            return (None, None);
        };
        let Ok(manager) = manager_op.join() else {
            return (None, None);
        };
        let Ok(sessions) = manager.GetSessions() else {
            return (None, None);
        };

        let mut best_playing: Option<PlaybackStatus> = None;
        let mut best_paused: Option<PlaybackStatus> = None;

        for session in sessions {
            let Ok(aumid_h) = session.SourceAppUserModelId() else {
                continue;
            };
            let aumid = aumid_h.to_string_lossy();

            let Ok(info) = session.GetPlaybackInfo() else {
                continue;
            };
            let Ok(pb_status) = info.PlaybackStatus() else {
                continue;
            };
            let state = match pb_status {
                GlobalSystemMediaTransportControlsSessionPlaybackStatus::Playing => {
                    PlaybackState::Playing
                }
                GlobalSystemMediaTransportControlsSessionPlaybackStatus::Paused => {
                    PlaybackState::Paused
                }
                _ => continue,
            };

            let Ok(props_op) = session.TryGetMediaPropertiesAsync() else {
                continue;
            };
            let Ok(props) = props_op.join() else {
                continue;
            };

            let is_video = props
                .PlaybackType()
                .ok()
                .and_then(|r| r.Value().ok())
                .is_some_and(|t| t == MediaPlaybackType::Video);

            let Some(source) = classify_smtc_source(&aumid, is_video) else {
                continue;
            };
            if (source == "mpchc" || source == "mpcbe") && skip_mpc {
                continue;
            }
            if source == "mpv" && skip_mpv {
                continue;
            }

            let raw_title = props
                .Title()
                .map(|t| t.to_string_lossy())
                .unwrap_or_default();
            let title = strip_player_suffix(&raw_title);
            if title.is_empty() {
                continue;
            }

            let playback_rate = info
                .PlaybackRate()
                .ok()
                .and_then(|r| r.Value().ok())
                .unwrap_or(1.0);
            let (length, time) = match session.GetTimelineProperties() {
                Ok(tl) => {
                    let start = tl.StartTime().map(|t| t.Duration).unwrap_or(0);
                    let end = tl.EndTime().map(|t| t.Duration).unwrap_or(0);
                    let pos = tl.Position().map(|t| t.Duration).unwrap_or(0);
                    let last_updated = tl.LastUpdatedTime().map(|dt| dt.UniversalTime).unwrap_or(0);
                    super::compute_smtc_timeline(
                        start,
                        end,
                        pos,
                        last_updated,
                        crate::infrastructure::cache::now_epoch_ms(),
                        state == PlaybackState::Playing,
                        playback_rate,
                    )
                }
                Err(_) => (0.0, 0.0),
            };

            let candidate = PlaybackStatus {
                source: source.to_string(),
                raw_title: title,
                episode_hint: None,
                alt_titles: Vec::new(),
                length,
                time,
                state,
            };

            match state {
                PlaybackState::Playing if best_playing.is_none() => {
                    best_playing = Some(candidate);
                }
                PlaybackState::Paused if best_paused.is_none() => {
                    best_paused = Some(candidate);
                }
                _ => {}
            }
        }

        (best_playing, best_paused)
    }
}
