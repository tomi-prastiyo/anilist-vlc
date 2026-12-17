mod commands;

use anilist_vlc_core::config::defaults::AppInfo;
use anilist_vlc_core::config::ConfigStore;
use anilist_vlc_core::error::AppError;
use anilist_vlc_core::infrastructure::cache::DiskCacheStore;
use anilist_vlc_core::infrastructure::logging::init_logging;
use anilist_vlc_core::orchestrator::ServiceManager;
use commands::{
    complete_token_login, get_app_metadata, get_config, get_snapshot, logout, manual_sync,
    quit_app, restart_services, start_login, test_vlc_connection, trigger_graceful_quit,
    update_config, DesktopState,
};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use tauri::menu::{Menu, MenuItem, PredefinedMenuItem};
use tauri::tray::{MouseButton, TrayIconBuilder, TrayIconEvent};
use tauri::{AppHandle, Emitter, Manager, RunEvent, WebviewWindowBuilder};
use tauri_plugin_opener::OpenerExt;
use tracing::{error, warn};

const MENU_OPEN_ID: &str = "open";
const MENU_QUIT_ID: &str = "quit";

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

fn setup_tray(app: &AppHandle) -> tauri::Result<()> {
    let open_item = MenuItem::with_id(app, MENU_OPEN_ID, "Open Dashboard", true, None::<&str>)?;
    let separator = PredefinedMenuItem::separator(app)?;
    let quit_item = MenuItem::with_id(app, MENU_QUIT_ID, "Quit", true, None::<&str>)?;
    let menu = Menu::with_items(app, &[&open_item, &separator, &quit_item])?;

    let mut builder = TrayIconBuilder::with_id("main-tray")
        .menu(&menu)
        .tooltip(AppInfo::NAME)
        .show_menu_on_left_click(false)
        .on_menu_event(|app, event| match event.id().as_ref() {
            MENU_OPEN_ID => show_or_create_main_window(app),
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

    builder.build(app)?;
    Ok(())
}

pub fn run() {
    init_logging();

    let config_store = Arc::new(
        ConfigStore::new_default().expect("failed to initialize ~/.anilist-vlc/config.json"),
    );
    let disk_cache = DiskCacheStore::default_store().ok().map(Arc::new);
    let is_quitting = Arc::new(AtomicBool::new(false));

    let app = tauri::Builder::default()
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| {
            show_or_create_main_window(app);
        }))
        .setup(move |app| {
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

            if let Err(err) = setup_tray(app.handle()) {
                warn!("[Desktop] Tray setup failed: {err}");
            }

            // Forward snapshots only while the WebView window exists (zero overhead while in tray).
            let mut snap_rx = service_manager.subscribe_snapshots();
            let app_for_events = app.handle().clone();
            tauri::async_runtime::spawn(async move {
                while snap_rx.changed().await.is_ok() {
                    if let Some(window) = app_for_events.get_webview_window("main") {
                        let snapshot = snap_rx.borrow_and_update().clone();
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
