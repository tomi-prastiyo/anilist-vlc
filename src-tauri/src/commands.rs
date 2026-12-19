use anilist_vlc_core::config::defaults::AppMetadata;
use anilist_vlc_core::config::{AppSettings, AppSettingsPatch, TitleMappingRule, VlcSettings};
use anilist_vlc_core::domain::models::{
    AppSnapshot, AuthProfile, MediaInfo, SyncProgressResult, UpdateLibraryEntryInput,
    UserLibraryResponse, UserMediaListEntry, VlcTestResult,
};
use anilist_vlc_core::orchestrator::ServiceManager;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use tauri::{AppHandle, State};
use tauri_plugin_autostart::ManagerExt as AutostartExt;
use tauri_plugin_opener::OpenerExt;

pub struct DesktopState {
    pub service_manager: Arc<ServiceManager>,
    pub is_quitting: Arc<AtomicBool>,
}

pub fn trigger_graceful_quit(
    app: &AppHandle,
    service_manager: &Arc<ServiceManager>,
    is_quitting: &Arc<AtomicBool>,
) {
    if is_quitting.swap(true, Ordering::SeqCst) {
        return;
    }

    let mgr = Arc::clone(service_manager);
    let app_handle = app.clone();
    tauri::async_runtime::spawn(async move {
        mgr.stop().await;
        app_handle.exit(0);
    });
}

#[tauri::command]
pub fn get_app_metadata(state: State<'_, DesktopState>) -> AppMetadata {
    state.service_manager.get_metadata()
}

#[tauri::command]
pub fn get_config(state: State<'_, DesktopState>) -> AppSettings {
    state.service_manager.get_settings()
}

#[tauri::command]
pub async fn update_config(
    state: State<'_, DesktopState>,
    patch: AppSettingsPatch,
) -> Result<AppSettings, String> {
    state
        .service_manager
        .update_settings(patch)
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn start_login(state: State<'_, DesktopState>) -> Result<String, String> {
    state
        .service_manager
        .start_login()
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn complete_token_login(
    state: State<'_, DesktopState>,
    token: String,
) -> Result<AuthProfile, String> {
    state
        .service_manager
        .complete_token_login(&token)
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn logout(state: State<'_, DesktopState>) -> Result<(), String> {
    state
        .service_manager
        .logout()
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn get_snapshot(state: State<'_, DesktopState>) -> Result<AppSnapshot, String> {
    Ok(state.service_manager.get_snapshot().await)
}

#[tauri::command]
pub async fn manual_sync(
    state: State<'_, DesktopState>,
) -> Result<Option<SyncProgressResult>, String> {
    state
        .service_manager
        .manual_sync()
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn search_anilist_media(
    state: State<'_, DesktopState>,
    query: String,
) -> Result<Vec<MediaInfo>, String> {
    state
        .service_manager
        .search_media(&query)
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn override_current_media(
    state: State<'_, DesktopState>,
    media_id: i64,
    episode_offset: i32,
    remember_mapping: bool,
) -> Result<AppSnapshot, String> {
    state
        .service_manager
        .override_current_media(media_id, episode_offset, remember_mapping)
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn undo_sync(
    state: State<'_, DesktopState>,
    history_id: String,
) -> Result<SyncProgressResult, String> {
    state
        .service_manager
        .undo_sync(&history_id)
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn set_auto_sync_paused(
    state: State<'_, DesktopState>,
    paused: bool,
) -> Result<AppSettings, String> {
    state
        .service_manager
        .set_auto_sync_paused(paused)
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub fn list_title_mappings(state: State<'_, DesktopState>) -> Vec<TitleMappingRule> {
    state.service_manager.list_title_mappings()
}

#[tauri::command]
pub async fn delete_title_mapping(
    state: State<'_, DesktopState>,
    key: String,
) -> Result<Vec<TitleMappingRule>, String> {
    state
        .service_manager
        .delete_title_mapping(&key)
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub fn open_external_url(app: AppHandle, url: String) -> Result<(), String> {
    if !url.starts_with("https://anilist.co/") {
        return Err("Only AniList URLs can be opened from this action.".to_string());
    }
    app.opener()
        .open_url(&url, None::<&str>)
        .map_err(|e| format!("Failed to open browser: {e}"))
}

#[tauri::command]
pub async fn get_user_library(
    state: State<'_, DesktopState>,
    force_refresh: bool,
) -> Result<UserLibraryResponse, String> {
    state
        .service_manager
        .get_user_library(force_refresh)
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn update_library_entry(
    state: State<'_, DesktopState>,
    input: UpdateLibraryEntryInput,
) -> Result<UserMediaListEntry, String> {
    state
        .service_manager
        .update_library_entry(input)
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub fn get_autostart_enabled(app: AppHandle) -> Result<bool, String> {
    app.autolaunch().is_enabled().map_err(|e| e.to_string())
}

#[tauri::command]
pub fn set_autostart_enabled(app: AppHandle, enabled: bool) -> Result<bool, String> {
    let autolaunch = app.autolaunch();
    if enabled {
        autolaunch.enable().map_err(|e| e.to_string())?;
    } else {
        autolaunch.disable().map_err(|e| e.to_string())?;
    }
    autolaunch.is_enabled().map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn test_vlc_connection(
    state: State<'_, DesktopState>,
    vlc: VlcSettings,
) -> Result<VlcTestResult, String> {
    Ok(state.service_manager.test_vlc_connection(&vlc).await)
}

#[tauri::command]
pub async fn restart_services(state: State<'_, DesktopState>) -> Result<(), String> {
    state
        .service_manager
        .restart()
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub fn quit_app(app: AppHandle, state: State<'_, DesktopState>) {
    trigger_graceful_quit(&app, &state.service_manager, &state.is_quitting);
}
