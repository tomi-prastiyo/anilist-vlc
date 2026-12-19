mod commands;

use anilist_vlc_core::config::defaults::AppInfo;
use anilist_vlc_core::config::ConfigStore;
use anilist_vlc_core::domain::models::AppSnapshot;
use anilist_vlc_core::error::AppError;
use anilist_vlc_core::infrastructure::cache::DiskCacheStore;
use anilist_vlc_core::infrastructure::logging::init_logging;
use anilist_vlc_core::orchestrator::ServiceManager;
use commands::{
    complete_token_login, delete_title_mapping, get_app_metadata, get_autostart_enabled,
    get_config, get_snapshot, get_user_library, list_title_mappings, logout, manual_sync,
    open_external_url, override_current_media, quit_app, restart_services, search_anilist_media,
    set_auto_sync_paused, set_autostart_enabled, start_login, test_vlc_connection,
    trigger_graceful_quit, undo_sync, update_config, update_library_entry, DesktopState,
};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use tauri::menu::{Menu, MenuItem, PredefinedMenuItem};
use tauri::tray::{MouseButton, TrayIcon, TrayIconBuilder, TrayIconEvent};
use tauri::{AppHandle, Emitter, Manager, RunEvent, WebviewWindowBuilder, Wry};
use tauri_plugin_notification::NotificationExt;
use tauri_plugin_opener::OpenerExt;
use tracing::{error, warn};

const MENU_STATUS_ID: &str = "status-line";
const MENU_OPEN_ID: &str = "open";
const MENU_SYNC_NOW_ID: &str = "sync-now";
const MENU_PAUSE_SYNC_ID: &str = "toggle-pause";
const MENU_QUIT_ID: &str = "quit";

struct TrayHandles {
    tray: TrayIcon<Wry>,
    status_item: MenuItem<Wry>,
    pause_item: MenuItem<Wry>,
}

fn pause_menu_label(paused: bool) -> &'static str {
    if paused {
        "Resume Auto-Sync"
    } else {
        "Pause Auto-Sync"
    }
}

fn format_tray_status(snapshot: &AppSnapshot) -> String {
    if let Some(ref np) = snapshot.now_playing {
        let raw = np
            .media
            .as_ref()
            .map(|m| m.title.as_str())
            .filter(|s| !s.is_empty())
            .unwrap_or(np.parsed_title.as_str());
        let short: String = if raw.chars().count() > 40 {
            let prefix: String = raw.chars().take(37).collect();
            format!("{prefix}...")
        } else {
            raw.to_string()
        };
        if let Some(ep) = np.episode {
            format!("Watching: {short} (Ep {ep})")
        } else {
            format!("Watching: {short}")
        }
    } else if snapshot.auto_sync_paused {
        "Idle — Auto-Sync Paused".to_string()
    } else {
        "Idle — Waiting for playback".to_string()
    }
}

fn show_or_create_main_window(app: &AppHandle) {
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.unminimize();
        let _ = window.show();
        let _ = window.set_focus();
        return;
    }

    if let Some(win_cfg) = app.config().app.windows.first() {
        match WebviewWindowBuilder::from_config(app, win_cfg).and_then(|b| b.build()) {
            Ok(window) => {
                let _ = window.show();
                let _ = window.set_focus();
            }
            Err(err) => {
                error!("[Desktop] Failed to recreate main window: {err}");
            }
        }
    }
}

fn setup_tray(app: &AppHandle, initial_paused: bool) -> tauri::Result<TrayHandles> {
    let status_item = MenuItem::with_id(
        app,
        MENU_STATUS_ID,
        if initial_paused {
            "Idle — Auto-Sync Paused"
        } else {
            "Idle — Waiting for playback"
        },
        false,
        None::<&str>,
    )?;
    let status_sep = PredefinedMenuItem::separator(app)?;
    let open_item = MenuItem::with_id(app, MENU_OPEN_ID, "Open Dashboard", true, None::<&str>)?;
    let sync_item =
        MenuItem::with_id(app, MENU_SYNC_NOW_ID, "Manual Sync Now", true, None::<&str>)?;
    let pause_item = MenuItem::with_id(
        app,
        MENU_PAUSE_SYNC_ID,
        pause_menu_label(initial_paused),
        true,
        None::<&str>,
    )?;
    let separator = PredefinedMenuItem::separator(app)?;
    let quit_item = MenuItem::with_id(app, MENU_QUIT_ID, "Quit", true, None::<&str>)?;
    let menu = Menu::with_items(
        app,
        &[
            &status_item,
            &status_sep,
            &open_item,
            &sync_item,
            &pause_item,
            &separator,
            &quit_item,
        ],
    )?;

    let mut builder = TrayIconBuilder::with_id("main-tray")
        .menu(&menu)
        .tooltip(AppInfo::NAME)
        .show_menu_on_left_click(false)
        .on_menu_event(|app, event| match event.id().as_ref() {
            MENU_OPEN_ID => show_or_create_main_window(app),
            MENU_SYNC_NOW_ID => {
                let state = app.state::<DesktopState>();
                let mgr = Arc::clone(&state.service_manager);
                tauri::async_runtime::spawn(async move {
                    let _ = mgr.manual_sync().await;
                });
            }
            MENU_PAUSE_SYNC_ID => {
                let state = app.state::<DesktopState>();
                let mgr = Arc::clone(&state.service_manager);
                let next_paused = !mgr.get_settings().sync.auto_sync_paused;
                tauri::async_runtime::spawn(async move {
                    let _ = mgr.set_auto_sync_paused(next_paused).await;
                });
            }
            MENU_QUIT_ID => {
                let state = app.state::<DesktopState>();
                trigger_graceful_quit(app, &state.service_manager, &state.is_quitting);
            }
            _ => {}
        })
        .on_tray_icon_event(|tray, event| {
            if let TrayIconEvent::DoubleClick {
                button: MouseButton::Left,
                ..
            } = event
            {
                show_or_create_main_window(tray.app_handle());
            }
        });

    if let Some(icon) = app.default_window_icon() {
        builder = builder.icon(icon.clone());
    } else {
        warn!("[Desktop] Default window icon unavailable for tray icon");
    }

    let tray = builder.build(app)?;
    Ok(TrayHandles {
        tray,
        status_item,
        pause_item,
    })
}

pub fn run() {
    init_logging();

    let config_store = Arc::new(
        ConfigStore::new_default().expect("failed to initialize ~/.anilist-vlc/config.json"),
    );
    let disk_cache = DiskCacheStore::default_store().ok().map(Arc::new);
    let is_quitting = Arc::new(AtomicBool::new(false));

    let launch_minimized_arg = std::env::args().any(|arg| arg == "--minimized");
    let config_for_setup = Arc::clone(&config_store);

    let app = tauri::Builder::default()
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_notification::init())
        .plugin(tauri_plugin_autostart::init(
            tauri_plugin_autostart::MacosLauncher::LaunchAgent,
            Some(vec!["--minimized"]),
        ))
        .plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| {
            show_or_create_main_window(app);
        }))
        .setup(move |app| {
            let start_minimized =
                launch_minimized_arg || config_for_setup.get_settings().sync.start_minimized;
            if start_minimized {
                if let Some(window) = app.get_webview_window("main") {
                    let _ = window.hide();
                }
            }
            let app_for_open = app.handle().clone();
            let open_external = Arc::new(move |url: &str| {
                app_for_open
                    .opener()
                    .open_url(url, None::<&str>)
                    .map_err(|e| AppError::Auth(format!("Failed to open browser: {e}")))
            });

            let app_for_auth = app.handle().clone();
            let on_auth_completed = Arc::new(move || {
                show_or_create_main_window(&app_for_auth);
            });

            let service_manager = ServiceManager::new(
                Arc::clone(&config_store),
                disk_cache.clone(),
                open_external,
                Some(on_auth_completed),
            )
            .map_err(|e| Box::new(e) as Box<dyn std::error::Error>)?;

            app.manage(DesktopState {
                service_manager: Arc::clone(&service_manager),
                is_quitting: Arc::clone(&is_quitting),
            });

            let initial_paused = service_manager.get_settings().sync.auto_sync_paused;
            let tray_handles = match setup_tray(app.handle(), initial_paused) {
                Ok(handles) => Some(handles),
                Err(err) => {
                    warn!("[Desktop] Tray setup failed: {err}");
                    None
                }
            };

            // Forward snapshots only while the WebView window exists (zero overhead while in tray),
            // while keeping tray status, tooltip, Pause/Resume label, and Toast notifications in sync.
            let mut snap_rx = service_manager.subscribe_snapshots();
            let mut last_notified_id: Option<String> = snap_rx
                .borrow()
                .sync_history
                .first()
                .map(|item| item.id.clone());
            let app_for_events = app.handle().clone();
            let mgr_for_notify = Arc::clone(&service_manager);
            tauri::async_runtime::spawn(async move {
                while snap_rx.changed().await.is_ok() {
                    let snapshot = snap_rx.borrow_and_update().clone();
                    if let Some(ref handles) = tray_handles {
                        let status_line = format_tray_status(&snapshot);
                        let _ = handles.status_item.set_text(&status_line);
                        let _ = handles
                            .pause_item
                            .set_text(pause_menu_label(snapshot.auto_sync_paused));
                        let _ = handles
                            .tray
                            .set_tooltip(Some(format!("{} — {status_line}", AppInfo::NAME)));
                    }

                    if let Some(newest) = snapshot.sync_history.first() {
                        if !newest.undone
                            && last_notified_id.as_deref() != Some(newest.id.as_str())
                        {
                            last_notified_id = Some(newest.id.clone());
                            if mgr_for_notify.get_settings().sync.notify_on_sync {
                                let _ = app_for_events
                                    .notification()
                                    .builder()
                                    .title("AniList Synced")
                                    .body(format!(
                                        "{} — Episode {} ({})",
                                        newest.title, newest.episode, newest.status
                                    ))
                                    .show();
                            }
                        }
                    }

                    if let Some(window) = app_for_events.get_webview_window("main") {
                        let _ = window.emit("state:updated", snapshot);
                    }
                }
            });

            let mgr_for_start = Arc::clone(&service_manager);
            tauri::async_runtime::spawn(async move {
                if let Err(err) = mgr_for_start.start().await {
                    error!("[Desktop] Failed to start ServiceManager: {err}");
                }
            });

            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            get_app_metadata,
            get_config,
            update_config,
            start_login,
            complete_token_login,
            logout,
            get_snapshot,
            manual_sync,
            search_anilist_media,
            override_current_media,
            undo_sync,
            set_auto_sync_paused,
            list_title_mappings,
            delete_title_mapping,
            open_external_url,
            get_user_library,
            update_library_entry,
            get_autostart_enabled,
            set_autostart_enabled,
            test_vlc_connection,
            restart_services,
            quit_app,
        ])
        .build(tauri::generate_context!())
        .expect("error while building Tauri application");

    app.run(|app_handle, event| {
        if let RunEvent::ExitRequested { api, .. } = event {
            let state = app_handle.state::<DesktopState>();
            if !state.is_quitting.load(Ordering::SeqCst) {
                // Keep daemon alive in system tray after WebView window is destroyed on close.
                api.prevent_exit();
            }
        }
    });
}
