use crate::models::{
    AchievementUnlock, AnalyticsData, AnalyticsQuery, Session, SessionsBounds, Settings, TimerInfo,
};
use crate::services::{updater::UpdateManifest, DatabaseService, TimerService};
use crate::utils::AppError;
use crate::{apply_macos_menu_bar_only, handle_tray_action};
use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::path::PathBuf;
use std::sync::Arc;
use std::time::{Instant, SystemTime};
use tauri::{AppHandle, Emitter, Manager, State};

/// Shared application state for Tauri commands.
pub struct AppState {
    pub timer_service: Arc<TimerService>,
    pub database_service: Arc<DatabaseService>,
    pub last_auto_close: Arc<std::sync::Mutex<Option<Instant>>>,
}

async fn should_skip_main_taskbar_for_settings(state: &AppState) -> bool {
    #[cfg(target_os = "macos")]
    {
        state
            .database_service
            .load_settings()
            .await
            .map(|settings| settings.macos_menu_bar_only)
            .unwrap_or(false)
    }

    #[cfg(not(target_os = "macos"))]
    {
        let _ = state;
        false
    }
}

/// Print frontend diagnostics to the Tauri dev terminal.
#[tauri::command]
pub fn debug_log(
    level: String,
    scope: String,
    message: String,
    details: Option<Value>,
) -> Result<(), String> {
    #[cfg(debug_assertions)]
    {
        let details_text = details
            .map(|value| format!(" {}", value))
            .unwrap_or_default();
        eprintln!(
            "[RESTY frontend][{}][{}][{}] {}{}",
            Utc::now().to_rfc3339(),
            level,
            scope,
            message,
            details_text
        );
    }

    #[cfg(not(debug_assertions))]
    {
        let _ = (level, scope, message, details);
    }

    Ok(())
}

/// Check for a signed update using the official Tauri updater.
#[tauri::command]
pub async fn check_for_updates(app: AppHandle) -> Result<Option<UpdateManifest>, String> {
    crate::services::updater::check_for_updates(&app)
        .await
        .map_err(|e| e.to_string())
}

/// Download and install the latest signed update when one is available.
#[tauri::command]
pub async fn install_update(app: AppHandle) -> Result<(), String> {
    crate::services::updater::install_update(&app)
        .await
        .map_err(|e| e.to_string())
}

/// Load application settings
#[tauri::command]
pub async fn load_settings(state: State<'_, AppState>) -> Result<Settings, String> {
    state
        .database_service
        .load_settings()
        .await
        .map_err(|e| e.to_string())
}

/// Save application settings
#[tauri::command]
pub async fn save_settings(
    mut settings: Settings,
    app: AppHandle,
    state: State<'_, AppState>,
) -> Result<(), String> {
    if !settings.autostart && settings.silent_autostart {
        settings.silent_autostart = false;
    }
    #[cfg(not(target_os = "macos"))]
    {
        settings.macos_menu_bar_only = false;
    }
    // Validate settings
    validate_settings(&settings)?;

    // Update timer durations
    state.timer_service.update_timer_configuration(
        settings.work_duration,
        settings.break_duration,
        settings.enable_force_break,
        settings.segmented_work_enabled,
        settings.work_segments.clone(),
    );
    state
        .timer_service
        .update_flow_mode(settings.flow_mode_enabled)
        .map_err(|e| e.to_string())?;
    // Save to database
    state
        .database_service
        .save_settings(&settings)
        .await
        .map_err(|e| e.to_string())?;
    let normalized = state
        .database_service
        .load_settings()
        .await
        .map_err(|e| e.to_string())?;
    let _ = app.emit("settings-change", normalized);

    crate::update_tray_menu(&app, settings.language.as_str()).await;

    apply_macos_menu_bar_only(&app, settings.macos_menu_bar_only)
}

/// List audio files in the configured rest music directory.
#[tauri::command]
pub async fn get_rest_music_files(
    app: AppHandle,
    state: State<'_, AppState>,
) -> Result<Vec<String>, String> {
    let directory = {
        let settings = state
            .database_service
            .load_settings()
            .await
            .map_err(|e| e.to_string())?;
        settings.rest_music_directory.clone()
    };

    let path = PathBuf::from(directory);
    if !path.exists() {
        return Ok(vec![]);
    }

    // The WebView plays these files through `convertFileSrc` (asset protocol).
    // The static scope is empty, so grant only the configured folder, and only
    // its direct children, matching the non-recursive scan below.
    app.asset_protocol_scope()
        .allow_directory(&path, false)
        .map_err(|e| e.to_string())?;

    let mut files: Vec<String> = Vec::new();
    match std::fs::read_dir(&path) {
        Ok(entries) => {
            for entry in entries.flatten() {
                let entry_path = entry.path();
                if entry_path.is_file() {
                    let is_supported = entry_path
                        .extension()
                        .and_then(|ext| ext.to_str())
                        .map(|ext| ext.to_ascii_lowercase())
                        .map(|ext| matches!(ext.as_str(), "mp3" | "wav" | "flac" | "ogg"))
                        .unwrap_or(false);
                    if is_supported {
                        files.push(entry_path.to_string_lossy().into_owned());
                    }
                }
            }
        }
        Err(err) => {
            eprintln!(
                "Failed to read rest music directory {}: {}",
                path.display(),
                err
            );
        }
    }

    files.sort();
    Ok(files)
}

/// Start work session
#[tauri::command]
pub fn start_work(state: State<'_, AppState>) -> Result<(), String> {
    state.timer_service.start_work().map_err(|e| e.to_string())
}

/// Start break session
///
/// 除了切换到休息阶段，还会主动触发 `show-break-reminder` 事件，确保
/// 用户通过“立刻休息”等操作手动进入休息时，全屏/浮窗提醒与自动循环
/// 行为保持一致。
#[tauri::command]
pub async fn start_break(app: AppHandle, state: State<'_, AppState>) -> Result<(), String> {
    // Settle the running work session first; `start_break` replaces the
    // session id, which would otherwise strand its zero-duration placeholder.
    if let Some(work_session) = state.timer_service.finish_current_work_session() {
        state
            .database_service
            .save_or_update_session(&work_session)
            .await
            .map_err(|e| e.to_string())?;
    }

    state
        .timer_service
        .start_break()
        .map_err(|e| e.to_string())?;
    let _ = app.emit("show-break-reminder", ());
    Ok(())
}

/// Pause timer
#[tauri::command]
pub fn pause_timer(state: State<'_, AppState>) -> Result<(), String> {
    state.timer_service.pause().map_err(|e| e.to_string())
}

/// Resume timer
#[tauri::command]
pub fn resume_timer(state: State<'_, AppState>) -> Result<(), String> {
    state.timer_service.resume().map_err(|e| e.to_string())
}

/// Skip current phase
#[tauri::command]
pub async fn skip_phase(app: AppHandle, state: State<'_, AppState>) -> Result<(), String> {
    let (session, should_show_reminder) =
        match state.timer_service.skip().map_err(|e| e.to_string())? {
            Some(v) => v,
            None => return Ok(()),
        };

    // Save session to database
    state
        .database_service
        .save_or_update_session(&session)
        .await
        .map_err(|e| e.to_string())?;

    // Trigger break reminder after the command completes
    if should_show_reminder {
        let _ = app.emit("show-break-reminder", ());
    }

    Ok(())
}

/// Extend current phase by 5 minutes
#[tauri::command]
pub fn extend_phase(state: State<'_, AppState>) -> Result<(), String> {
    state.timer_service.extend(5).map_err(|e| e.to_string())
}

/// Get current timer info
#[tauri::command]
pub fn get_timer_info(state: State<'_, AppState>) -> Result<TimerInfo, String> {
    Ok(state.timer_service.get_info())
}

/// Get analytics data for a date range
#[tauri::command]
pub async fn get_analytics(
    query: AnalyticsQuery,
    state: State<'_, AppState>,
) -> Result<AnalyticsData, String> {
    #[cfg(debug_assertions)]
    let started_at = {
        eprintln!(
            "[RESTY backend][{}][get_analytics] start {} -> {}",
            Utc::now().to_rfc3339(),
            query.start_date,
            query.end_date
        );
        SystemTime::now()
    };

    let result = state
        .database_service
        .get_analytics(&query)
        .await
        .map_err(|e| e.to_string());

    #[cfg(debug_assertions)]
    eprintln!(
        "[RESTY backend][{}][get_analytics] done elapsed_ms={} result={}",
        Utc::now().to_rfc3339(),
        started_at
            .elapsed()
            .map(|duration| duration.as_millis())
            .unwrap_or(0),
        if result.is_ok() { "ok" } else { "err" }
    );

    result
}

/// Get sessions time bounds
#[tauri::command]
pub async fn get_sessions_bounds(state: State<'_, AppState>) -> Result<SessionsBounds, String> {
    #[cfg(debug_assertions)]
    let started_at = {
        eprintln!(
            "[RESTY backend][{}][get_sessions_bounds] start",
            Utc::now().to_rfc3339()
        );
        SystemTime::now()
    };

    let result = state
        .database_service
        .get_sessions_bounds()
        .await
        .map_err(|e| e.to_string());

    #[cfg(debug_assertions)]
    eprintln!(
        "[RESTY backend][{}][get_sessions_bounds] done elapsed_ms={} result={}",
        Utc::now().to_rfc3339(),
        started_at
            .elapsed()
            .map(|duration| duration.as_millis())
            .unwrap_or(0),
        if result.is_ok() { "ok" } else { "err" }
    );

    result
}

/// Clear analytics session data
#[tauri::command]
pub async fn clear_analytics_data(state: State<'_, AppState>) -> Result<(), String> {
    state
        .database_service
        .clear_sessions()
        .await
        .map_err(|e| e.to_string())
}

/// Get achievements unlock list
#[tauri::command]
pub async fn get_achievements(
    state: State<'_, AppState>,
) -> Result<Vec<AchievementUnlock>, String> {
    state
        .database_service
        .get_achievements()
        .await
        .map_err(|e| e.to_string())
}

/// Import configuration from JSON
#[tauri::command]
pub async fn import_config(
    json_str: String,
    app: AppHandle,
    state: State<'_, AppState>,
) -> Result<Settings, String> {
    let mut settings: Settings = serde_json::from_str(&json_str)
        .map_err(|e| AppError::ImportFailed(e.to_string()).to_string())?;

    if !settings.autostart && settings.silent_autostart {
        settings.silent_autostart = false;
    }

    validate_settings(&settings)?;

    state.timer_service.update_timer_configuration(
        settings.work_duration,
        settings.break_duration,
        settings.enable_force_break,
        settings.segmented_work_enabled,
        settings.work_segments.clone(),
    );
    state
        .timer_service
        .update_flow_mode(settings.flow_mode_enabled)
        .map_err(|e| e.to_string())?;

    state
        .database_service
        .save_settings(&settings)
        .await
        .map_err(|e| e.to_string())?;
    let normalized = state
        .database_service
        .load_settings()
        .await
        .map_err(|e| e.to_string())?;
    let _ = app.emit("settings-change", normalized.clone());

    Ok(normalized)
}

/// Export configuration to JSON
#[tauri::command]
pub async fn export_config(state: State<'_, AppState>) -> Result<String, String> {
    let settings = state
        .database_service
        .load_settings()
        .await
        .map_err(|e| e.to_string())?;

    serde_json::to_string_pretty(&settings)
        .map_err(|e| AppError::ExportFailed(e.to_string()).to_string())
}

/// Newest `AppDataPackage` layout this build can read.
const CURRENT_SCHEMA_VERSION: u32 = 1;

fn default_schema_version() -> u32 {
    CURRENT_SCHEMA_VERSION
}

fn validate_schema_version(version: u32) -> Result<(), String> {
    if version == 0 || version > CURRENT_SCHEMA_VERSION {
        return Err(AppError::ImportFailed(format!(
            "Unsupported data schema version {} (supported: 1..={})",
            version, CURRENT_SCHEMA_VERSION
        ))
        .to_string());
    }
    Ok(())
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct AppDataPackage {
    #[serde(default = "default_schema_version")]
    schema_version: u32,
    #[serde(default)]
    exported_at: Option<DateTime<Utc>>,
    settings: Settings,
    /// `None` (field absent) keeps the current history instead of clearing it.
    #[serde(default)]
    sessions: Option<Vec<Session>>,
    #[serde(default)]
    achievements: Option<Vec<AchievementUnlock>>,
}

/// Export settings and analytics data to a file
#[tauri::command]
pub async fn export_app_data_to_file(
    state: State<'_, AppState>,
    path: String,
) -> Result<(), String> {
    let target = PathBuf::from(path.trim());
    if target.as_os_str().is_empty() {
        return Err(AppError::ExportFailed("Missing export path".to_string()).to_string());
    }
    if let Some(parent) = target.parent() {
        if let Err(err) = std::fs::create_dir_all(parent) {
            return Err(AppError::ExportFailed(err.to_string()).to_string());
        }
    }

    let settings = state
        .database_service
        .load_settings()
        .await
        .map_err(|e| e.to_string())?;
    let sessions = state
        .database_service
        .get_sessions()
        .await
        .map_err(|e| e.to_string())?;
    let achievements = state
        .database_service
        .get_achievements()
        .await
        .map_err(|e| e.to_string())?;

    let payload = AppDataPackage {
        schema_version: default_schema_version(),
        exported_at: Some(Utc::now()),
        settings,
        sessions: Some(sessions),
        achievements: Some(achievements),
    };

    let json = serde_json::to_string_pretty(&payload)
        .map_err(|e| AppError::ExportFailed(e.to_string()).to_string())?;

    std::fs::write(&target, json).map_err(|e| AppError::ExportFailed(e.to_string()).to_string())?;

    Ok(())
}

/// Push timer-related settings into the running timer service.
fn apply_timer_settings(state: &State<'_, AppState>, settings: &Settings) -> Result<(), String> {
    state.timer_service.update_timer_configuration(
        settings.work_duration,
        settings.break_duration,
        settings.enable_force_break,
        settings.segmented_work_enabled,
        settings.work_segments.clone(),
    );
    state
        .timer_service
        .update_flow_mode(settings.flow_mode_enabled)
        .map_err(|e| e.to_string())
}

/// Import settings and analytics data from a file
#[tauri::command]
pub async fn import_app_data_from_file(
    path: String,
    app: AppHandle,
    state: State<'_, AppState>,
) -> Result<Settings, String> {
    let target = PathBuf::from(path.trim());
    if target.as_os_str().is_empty() {
        return Err(AppError::ImportFailed("Missing import path".to_string()).to_string());
    }

    let content = std::fs::read_to_string(&target)
        .map_err(|e| AppError::ImportFailed(e.to_string()).to_string())?;
    let payload: AppDataPackage = serde_json::from_str(&content)
        .map_err(|e| AppError::ImportFailed(e.to_string()).to_string())?;
    validate_schema_version(payload.schema_version)?;

    let mut settings = payload.settings;
    if !settings.autostart && settings.silent_autostart {
        settings.silent_autostart = false;
    }

    validate_settings(&settings)?;

    // Snapshot everything the import touches so a failure part-way through
    // can restore the previous state instead of leaving a half-applied import.
    let database = &state.database_service;
    let previous_settings = database.settings_snapshot().await;
    let previous_sessions = database.get_sessions().await.map_err(|e| e.to_string())?;
    let previous_achievements = database
        .get_achievements()
        .await
        .map_err(|e| e.to_string())?;

    let apply_result: Result<(), String> = async {
        apply_timer_settings(&state, &settings)?;
        if let Some(sessions) = payload.sessions {
            database
                .replace_sessions(sessions)
                .await
                .map_err(|e| e.to_string())?;
        }
        if let Some(achievements) = payload.achievements {
            database
                .replace_achievements(achievements)
                .await
                .map_err(|e| e.to_string())?;
        }
        database
            .save_settings_without_achievements(&settings)
            .await
            .map_err(|e| e.to_string())
    }
    .await;

    if let Err(error) = apply_result {
        let mut rollback_errors = Vec::new();
        if let Err(e) = apply_timer_settings(&state, &previous_settings) {
            rollback_errors.push(e);
        }
        if let Err(e) = database.replace_sessions(previous_sessions).await {
            rollback_errors.push(e.to_string());
        }
        if let Err(e) = database.replace_achievements(previous_achievements).await {
            rollback_errors.push(e.to_string());
        }
        if let Err(e) = database
            .save_settings_without_achievements(&previous_settings)
            .await
        {
            rollback_errors.push(e.to_string());
        }

        if rollback_errors.is_empty() {
            return Err(error);
        }
        eprintln!("Import rollback incomplete: {}", rollback_errors.join("; "));
        return Err(AppError::ImportFailed(format!(
            "{} (rollback incomplete: {})",
            error,
            rollback_errors.join("; ")
        ))
        .to_string());
    }

    let normalized = state
        .database_service
        .load_settings()
        .await
        .map_err(|e| e.to_string())?;
    let _ = app.emit("settings-change", normalized.clone());

    crate::update_tray_menu(&app, settings.language.as_str()).await;

    Ok(normalized)
}

/// Open the 1-minute pre-break reminder window.
#[tauri::command]
pub fn open_pre_break_reminder_window(app: AppHandle) -> Result<(), String> {
    crate::show_pre_break_reminder_window(&app).map_err(|e| e.to_string())
}

/// Close the 1-minute pre-break reminder window.
#[tauri::command]
pub fn close_pre_break_reminder_window(app: AppHandle) -> Result<(), String> {
    if let Some(window) = app.get_webview_window("pre-break-reminder") {
        let _ = window.close();
    }
    Ok(())
}

/// Close reminder window
#[tauri::command]
pub fn close_reminder_window(app: AppHandle) -> Result<(), String> {
    let mut to_close = vec![];
    for (label, window) in app.webview_windows() {
        if label.starts_with("break-reminder") || label == "pre-break-reminder" {
            to_close.push(window);
        }
    }
    for w in to_close {
        let _ = w.close();
    }
    Ok(())
}

/// Show main window (used by frontend after initialization)
#[tauri::command]
pub async fn show_main_window(app: AppHandle) -> Result<(), String> {
    if let Some(window) = app.get_webview_window("main") {
        let state = app.state::<AppState>();
        let should_skip_taskbar = should_skip_main_taskbar_for_settings(&state).await;
        let _ = window.set_skip_taskbar(should_skip_taskbar);
        let _ = window.show();
        let _ = window.set_focus();
    }
    Ok(())
}

/// Handle tray menu actions from custom menu window
#[tauri::command]
pub async fn tray_menu_action(
    action: String,
    app: AppHandle,
    state: State<'_, AppState>,
) -> Result<(), String> {
    let cloned_state = AppState {
        timer_service: state.timer_service.clone(),
        database_service: state.database_service.clone(),
        last_auto_close: state.last_auto_close.clone(),
    };
    handle_tray_action(action.as_str(), app, cloned_state).await
}

/// Fetch tip quote text.
#[tauri::command]
pub async fn fetch_tip_quote(language: String) -> Result<Option<String>, String> {
    crate::services::remote::fetch_tip_quote(&language)
        .await
        .map_err(|e| e.to_string())
}

/// Load translation content.
#[tauri::command]
pub async fn load_translation(app: AppHandle, language: String) -> Result<Value, String> {
    crate::services::remote::load_translation(&app, &language)
        .await
        .map_err(|e| e.to_string())
}

/// Send a Windows native toast with action buttons for the pre-break reminder.
///
/// The buttons' activation is emitted back to the frontend as `pre-break-action`
/// with payload `"dismiss"` or `"break-now"`. On non-Windows platforms this
/// command is unavailable; the frontend should fall back to the default
/// notification plugin there.
#[cfg(windows)]
#[tauri::command]
pub async fn send_pre_break_toast(
    app: AppHandle,
    title: String,
    body: String,
    dismiss_label: String,
    break_now_label: String,
) -> Result<(), String> {
    use tauri_winrt_notification::{Duration, Toast};

    let app_id = app.config().identifier.clone();
    let emit_app = app.clone();

    let result = Toast::new(&app_id)
        .title(&title)
        .text1(&body)
        .duration(Duration::Short)
        .add_button(&dismiss_label, "dismiss")
        .add_button(&break_now_label, "break-now")
        .on_activated(move |action| {
            if let Some(action_id) = action {
                let _ = emit_app.emit("pre-break-action", action_id);
            }
            Ok(())
        })
        .show();

    match result {
        Ok(_) => Ok(()),
        Err(err) => {
            // Fallback to the powershell workaround app id (useful in dev where
            // the AppUserModelID may not be registered yet).
            Toast::new(Toast::POWERSHELL_APP_ID)
                .title(&title)
                .text1(&body)
                .duration(Duration::Short)
                .add_button(&dismiss_label, "dismiss")
                .add_button(&break_now_label, "break-now")
                .on_activated(move |action| {
                    if let Some(action_id) = action {
                        let _ = app.emit("pre-break-action", action_id);
                    }
                    Ok(())
                })
                .show()
                .map_err(|e| format!("{err}; fallback: {e}"))
        }
    }
}

/// Non-Windows stub so the JS side can uniformly invoke the command.
#[cfg(not(windows))]
#[tauri::command]
pub async fn send_pre_break_toast(
    _app: AppHandle,
    _title: String,
    _body: String,
    _dismiss_label: String,
    _break_now_label: String,
) -> Result<(), String> {
    Err("send_pre_break_toast is only supported on Windows".to_string())
}

/// Validate settings before persistence.
fn validate_settings(settings: &Settings) -> Result<(), String> {
    if settings.work_duration == 0 || settings.work_duration > 120 {
        return Err(AppError::InvalidDuration.to_string());
    }
    if settings.break_duration == 0 || settings.break_duration > 120 {
        return Err(AppError::InvalidDuration.to_string());
    }
    if settings.segmented_work_enabled {
        if settings.work_segments.is_empty() {
            return Err(AppError::InvalidWorkSegments.to_string());
        }
        for segment in &settings.work_segments {
            if segment.work_minutes == 0 || segment.work_minutes > 120 {
                return Err(AppError::InvalidDuration.to_string());
            }
            if segment.break_minutes == 0 || segment.break_minutes > 120 {
                return Err(AppError::InvalidDuration.to_string());
            }
            if segment.repeat == 0 || segment.repeat > 12 {
                return Err(AppError::InvalidWorkSegments.to_string());
            }
        }
    }
    if settings.opacity > 100 {
        return Err(AppError::InvalidOpacity.to_string());
    }
    Ok(())
}

#[cfg(test)]
mod import_tests {
    use super::{validate_schema_version, AppDataPackage, CURRENT_SCHEMA_VERSION};
    use crate::models::Settings;

    #[test]
    fn rejects_unknown_schema_versions() {
        assert!(validate_schema_version(CURRENT_SCHEMA_VERSION).is_ok());
        assert!(validate_schema_version(0).is_err());
        assert!(validate_schema_version(CURRENT_SCHEMA_VERSION + 1).is_err());
    }

    #[test]
    fn missing_history_fields_are_distinguished_from_empty_ones() {
        let settings = serde_json::to_value(Settings::default()).unwrap();

        let missing: AppDataPackage =
            serde_json::from_value(serde_json::json!({ "settings": settings })).unwrap();
        assert_eq!(missing.schema_version, CURRENT_SCHEMA_VERSION);
        assert!(missing.sessions.is_none());
        assert!(missing.achievements.is_none());

        let empty: AppDataPackage = serde_json::from_value(serde_json::json!({
            "settings": settings,
            "sessions": [],
            "achievements": [],
        }))
        .unwrap();
        assert_eq!(empty.sessions.map(|s| s.len()), Some(0));
        assert_eq!(empty.achievements.map(|a| a.len()), Some(0));
    }
}
