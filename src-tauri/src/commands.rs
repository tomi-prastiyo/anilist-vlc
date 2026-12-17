use anilist_vlc_core::config::defaults::AppMetadata;
use anilist_vlc_core::config::{AppSettings, AppSettingsPatch, VlcSettings};
use anilist_vlc_core::domain::models::{
    AppSnapshot, AuthProfile, SyncProgressResult, VlcTestResult,
};
use anilist_vlc_core::orchestrator::ServiceManager;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use tauri::{AppHandle, State};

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
