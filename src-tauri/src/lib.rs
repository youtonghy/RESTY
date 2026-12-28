#![allow(unexpected_cfgs)]

mod commands;
mod models;
mod services;
mod utils;

use crate::models::{FloatingPosition, Theme as SettingsTheme};
use commands::AppState;
use dark_light::Mode as SystemTheme;
use services::{updater, DatabaseService, TimerService, TimerServiceConfig};
use std::collections::HashSet;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex as StdMutex, OnceLock};
use std::time::Duration;
use tauri::image::Image;
use tauri::tray::{TrayIcon, TrayIconBuilder};
use tauri::{Emitter, Listener, Manager, Theme, WebviewUrl, WebviewWindow, WebviewWindowBuilder};

const TRAY_ICON: &[u8] = include_bytes!("../icons/tray-template.png");
const MAIN_TRAY_ID: &str = "resty-main-tray";
#[cfg(target_os = "windows")]
const TRAY_MENU_WIDTH: f64 = 240.0;
#[cfg(target_os = "windows")]
const TRAY_MENU_HEIGHT: f64 = 192.0;
const FLOATING_MARGIN_X: i32 = 20;
const FLOATING_MARGIN_Y: i32 = 96;
const FLOATING_WINDOW_WIDTH: f64 = 340.0;
const FLOATING_WINDOW_HEIGHT: f64 = 300.0;
const BREAK_REMINDER_LABEL_PREFIX: &str = "break-reminder";
const BREAK_REMINDER_ROUTE: &str = "index.html#reminder";
const PRE_BREAK_REMINDER_LABEL: &str = "pre-break-reminder";
const PRE_BREAK_REMINDER_ROUTE: &str = "index.html#pre-break-reminder";
const PRE_BREAK_WINDOW_WIDTH: f64 = 680.0;
const PRE_BREAK_WINDOW_HEIGHT: f64 = 420.0;
const PRE_BREAK_WINDOW_MIN_WIDTH: f64 = 560.0;
const PRE_BREAK_WINDOW_MIN_HEIGHT: f64 = 360.0;
const PRE_BREAK_WINDOW_AUTO_CLOSE_SECS: u64 = 10;
const REMINDER_UNLISTEN_GRACE_MS: u64 = 120;
const REMINDER_BLANK_PAGE_GRACE_MS: u64 = 60;

static CLOSING_REMINDER_LABELS: OnceLock<StdMutex<HashSet<String>>> = OnceLock::new();
static PRE_BREAK_AUTO_CLOSE_GENERATION: AtomicU64 = AtomicU64::new(0);

fn closing_reminder_labels() -> &'static StdMutex<HashSet<String>> {
    CLOSING_REMINDER_LABELS.get_or_init(|| StdMutex::new(HashSet::new()))
}

fn mark_reminder_closing(label: &str) {
    if let Ok(mut set) = closing_reminder_labels().lock() {
        set.insert(label.to_string());
    }
}

fn take_reminder_closing(label: &str) -> bool {
    closing_reminder_labels()
        .lock()
        .map(|mut set| set.remove(label))
        .unwrap_or(false)
}

fn is_reminder_closing(label: &str) -> bool {
    closing_reminder_labels()
        .lock()
        .map(|set| set.contains(label))
        .unwrap_or(false)
}

/// Gracefully close reminder windows without leaking Tauri `js_event_listeners`
/// or retaining macOS `WKWebView` / simple-fullscreen state.
pub(crate) fn close_reminder_windows_gracefully(
    app: &tauri::AppHandle,
    include_break_windows: bool,
) {
    let targets: Vec<(String, WebviewWindow)> = app
        .webview_windows()
        .into_iter()
        .filter(|(label, _)| {
            label == PRE_BREAK_REMINDER_LABEL
                || (include_break_windows && is_break_reminder_label(label))
        })
        .collect();

    if targets.is_empty() {
        return;
    }

    let mut labels_to_destroy = Vec::with_capacity(targets.len());
    for (label, window) in targets {
        if is_reminder_closing(&label) {
            continue;
        }
        mark_reminder_closing(&label);
        labels_to_destroy.push(label.clone());

        // Let the frontend run `unlisten()` and tear down timers/channels before
        // the native window is destroyed.
        let _ = app.emit_to(&label, "reminder-prepare-close", ());

        #[cfg(target_os = "macos")]
        {
            let _ = window.as_ref().window().set_simple_fullscreen(false);
            let _ = window.set_visible_on_all_workspaces(false);
        }

        // Hide immediately so the UI disappears with zero perceived delay.
        let _ = window.hide();
    }

    if labels_to_destroy.is_empty() {
        return;
    }

    let app_handle = app.clone();
    tauri::async_runtime::spawn(async move {
        tokio::time::sleep(Duration::from_millis(REMINDER_UNLISTEN_GRACE_MS)).await;

        for label in &labels_to_destroy {
            if !is_reminder_closing(label) {
                continue;
            }
            if let Some(window) = app_handle.get_webview_window(label) {
                let _ = window.eval("window.location.replace('about:blank')");
            }
        }

        tokio::time::sleep(Duration::from_millis(REMINDER_BLANK_PAGE_GRACE_MS)).await;

        for label in labels_to_destroy {
            if !take_reminder_closing(&label) {
                continue;
            }
            if let Some(window) = app_handle.get_webview_window(&label) {
                let _ = window.destroy();
            }
        }
    });
}

fn is_break_reminder_label(label: &str) -> bool {
    label.starts_with(BREAK_REMINDER_LABEL_PREFIX)
}

fn set_break_reminder_fullscreen(
    window: &WebviewWindow,
    monitor: Option<&tauri::Monitor>,
) -> Result<(), Box<dyn std::error::Error>> {
    if let Some(monitor) = monitor {
        window.set_position(tauri::Position::Physical(*monitor.position()))?;
        window.set_size(tauri::Size::Physical(*monitor.size()))?;
    }

    #[cfg(target_os = "macos")]
    {
        window.as_ref().window().set_simple_fullscreen(false)?;
        window.set_visible_on_all_workspaces(true)?;
        window.as_ref().window().set_simple_fullscreen(true)?;
    }

    #[cfg(not(target_os = "macos"))]
    {
        let _ = monitor;
        window.set_fullscreen(true)?;
    }

    Ok(())
}

fn center_pre_break_window(window: &WebviewWindow) -> Result<(), Box<dyn std::error::Error>> {
    window.set_size(tauri::Size::Logical(tauri::LogicalSize {
        width: PRE_BREAK_WINDOW_WIDTH,
        height: PRE_BREAK_WINDOW_HEIGHT,
    }))?;

    if let Ok(Some(monitor)) = window.current_monitor() {
        let screen = *monitor.size();
        let origin = *monitor.position();
        let window_size = resolve_window_size_for_monitor(window, &monitor);
        let x = origin.x + ((screen.width as i32 - window_size.width as i32) / 2).max(0);
        let y = origin.y + ((screen.height as i32 - window_size.height as i32) / 2).max(0);
        window.set_position(tauri::Position::Physical(tauri::PhysicalPosition { x, y }))?;
    }

    Ok(())
}

fn restore_reminder_window_presentation(
    window: &WebviewWindow,
    is_fullscreen: bool,
    floating_position: FloatingPosition,
) -> Result<(), Box<dyn std::error::Error>> {
    window.set_always_on_top(true)?;
    window.set_resizable(false)?;
    window.set_decorations(false)?;
    window.set_skip_taskbar(true)?;

    if is_fullscreen {
        let monitor = window.current_monitor().ok().flatten();
        set_break_reminder_fullscreen(window, monitor.as_ref())?;
    } else {
        #[cfg(target_os = "macos")]
        {
            let _ = window.as_ref().window().set_simple_fullscreen(false);
            let _ = window.set_visible_on_all_workspaces(false);
        }
        window.set_fullscreen(false)?;
        window.set_size(tauri::Size::Logical(tauri::LogicalSize {
            width: FLOATING_WINDOW_WIDTH,
            height: FLOATING_WINDOW_HEIGHT,
        }))?;

        if let Ok(Some(monitor)) = window.current_monitor() {
            let screen = *monitor.size();
            let origin = *monitor.position();
            let window_size = resolve_window_size_for_monitor(window, &monitor);
            let position =
                resolve_floating_position(origin, screen, window_size, floating_position);
            window.set_position(tauri::Position::Physical(position))?;
        }
    }

    window.show()?;
    window.unminimize()?;
    window.set_focus()?;
    Ok(())
}

fn restore_pre_break_reminder_window_presentation(
    window: &WebviewWindow,
) -> Result<(), Box<dyn std::error::Error>> {
    #[cfg(target_os = "macos")]
    {
        let _ = window.as_ref().window().set_simple_fullscreen(false);
        let _ = window.set_visible_on_all_workspaces(false);
    }
    window.set_fullscreen(false)?;
    window.set_always_on_top(true)?;
    window.set_resizable(false)?;
    window.set_decorations(false)?;
    window.set_skip_taskbar(true)?;
    center_pre_break_window(window)?;
    window.show()?;
    window.unminimize()?;
    window.set_focus()?;
    Ok(())
}

fn schedule_pre_break_window_auto_close(app: &tauri::AppHandle) {
    let generation = PRE_BREAK_AUTO_CLOSE_GENERATION.fetch_add(1, Ordering::SeqCst) + 1;
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        tokio::time::sleep(Duration::from_secs(PRE_BREAK_WINDOW_AUTO_CLOSE_SECS)).await;
        if PRE_BREAK_AUTO_CLOSE_GENERATION.load(Ordering::SeqCst) != generation {
            return;
        }
        if app.get_webview_window(PRE_BREAK_REMINDER_LABEL).is_some() {
            close_reminder_windows_gracefully(&app, false);
        }
    });
}

fn load_tray_image(bytes: &[u8]) -> Option<Image<'static>> {
    Image::from_bytes(bytes).ok()
}

fn apply_tray_theme_icon(tray: &TrayIcon, _theme: Theme) {
    if let Some(image) = load_tray_image(TRAY_ICON) {
        if let Err(err) = tray.set_icon(Some(image)) {
            eprintln!("Failed to set tray icon: {}", err);
        }
    } else {
        eprintln!("Failed to decode tray icon");
    }
}

fn current_system_theme() -> Theme {
    match dark_light::detect() {
        Ok(SystemTheme::Dark) => Theme::Dark,
        _ => Theme::Light,
    }
}

fn resolve_tray_theme(preference: &SettingsTheme) -> Theme {
    match preference {
        SettingsTheme::Dark => Theme::Dark,
        SettingsTheme::Light => Theme::Light,
        SettingsTheme::Auto => current_system_theme(),
    }
}

#[cfg(target_os = "macos")]
pub(crate) fn apply_macos_menu_bar_only(
    app: &tauri::AppHandle,
    enabled: bool,
) -> Result<(), String> {
    app.set_activation_policy(if enabled {
        tauri::ActivationPolicy::Accessory
    } else {
        tauri::ActivationPolicy::Regular
    })
    .map_err(|e| e.to_string())?;

    if let Some(window) = app.get_webview_window("main") {
        window
            .set_skip_taskbar(enabled)
            .map_err(|e| e.to_string())?;
    }

    Ok(())
}

#[cfg(not(target_os = "macos"))]
pub(crate) fn apply_macos_menu_bar_only(
    _app: &tauri::AppHandle,
    _enabled: bool,
) -> Result<(), String> {
    Ok(())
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

#[derive(Debug, Clone)]
pub(crate) struct TrayMenuLabels {
    pub skip: String,
    pub no_break_1h: String,
    pub no_break_2h: String,
    pub no_break_5h: String,
    pub no_break_tomorrow: String,
    pub settings: String,
    pub quit: String,
}

impl TrayMenuLabels {
    pub fn fallback_for_language(language: &str) -> Self {
        let lang_lower = language.to_lowercase();
        if lang_lower == "zh-tw" || lang_lower == "zh-hk" {
            Self {
                skip: "跳過目前休息".to_string(),
                no_break_1h: "1 小時不休息".to_string(),
                no_break_2h: "2 小時不休息".to_string(),
                no_break_5h: "5 小時不休息".to_string(),
                no_break_tomorrow: "直到明天早晨不休息".to_string(),
                settings: "設定".to_string(),
                quit: "結束".to_string(),
            }
        } else if lang_lower.starts_with("zh") {
            Self {
                skip: "跳过当前休息".to_string(),
                no_break_1h: "1 小时不休息".to_string(),
                no_break_2h: "2 小时不休息".to_string(),
                no_break_5h: "5 小时不休息".to_string(),
                no_break_tomorrow: "直到明天早晨不休息".to_string(),
                settings: "设置".to_string(),
                quit: "退出".to_string(),
            }
        } else {
            Self {
                skip: "Skip current break".to_string(),
                no_break_1h: "No breaks for 1 hour".to_string(),
                no_break_2h: "No breaks for 2 hours".to_string(),
                no_break_5h: "No breaks for 5 hours".to_string(),
                no_break_tomorrow: "No breaks until tomorrow morning".to_string(),
                settings: "Settings".to_string(),
                quit: "Quit".to_string(),
            }
        }
    }

    pub fn from_json_value(json: &serde_json::Value, language: &str) -> Self {
        let fallback = Self::fallback_for_language(language);
        let tray_obj = json.get("tray");

        let get_str = |key: &str, default_val: String| -> String {
            tray_obj
                .and_then(|t| t.get(key))
                .and_then(|v| v.as_str())
                .filter(|s| !s.trim().is_empty())
                .map(|s| s.to_string())
                .unwrap_or(default_val)
        };

        Self {
            skip: get_str("skipCurrentBreak", get_str("skip", fallback.skip)),
            no_break_1h: get_str("noBreak1h", fallback.no_break_1h),
            no_break_2h: get_str("noBreak2h", fallback.no_break_2h),
            no_break_5h: get_str("noBreak5h", fallback.no_break_5h),
            no_break_tomorrow: get_str("noBreakTomorrow", fallback.no_break_tomorrow),
            settings: get_str("settings", fallback.settings),
            quit: get_str("quit", fallback.quit),
        }
    }
}

pub(crate) async fn resolve_tray_labels(app: &tauri::AppHandle, language: &str) -> TrayMenuLabels {
    match crate::services::remote::load_translation(app, language).await {
        Ok(json) => TrayMenuLabels::from_json_value(&json, language),
        Err(_) => TrayMenuLabels::fallback_for_language(language),
    }
}

#[cfg(not(target_os = "windows"))]
pub(crate) fn create_tray_menu<R: tauri::Runtime>(
    app: &tauri::AppHandle<R>,
    labels: &TrayMenuLabels,
) -> Result<tauri::menu::Menu<R>, tauri::Error> {
    use tauri::menu::{MenuBuilder, MenuItemBuilder};

    MenuBuilder::new(app)
        .item(&MenuItemBuilder::with_id("skip", &labels.skip).build(app)?)
        .item(&MenuItemBuilder::with_id("no_break_1h", &labels.no_break_1h).build(app)?)
        .item(&MenuItemBuilder::with_id("no_break_2h", &labels.no_break_2h).build(app)?)
        .item(&MenuItemBuilder::with_id("no_break_5h", &labels.no_break_5h).build(app)?)
        .item(&MenuItemBuilder::with_id("no_break_tomorrow", &labels.no_break_tomorrow).build(app)?)
        .separator()
        .item(&MenuItemBuilder::with_id("settings", &labels.settings).build(app)?)
        .item(&MenuItemBuilder::with_id("quit", &labels.quit).build(app)?)
        .build()
}

#[cfg(not(target_os = "windows"))]
pub(crate) async fn update_tray_menu(app: &tauri::AppHandle, language: &str) {
    if let Some(tray) = app.tray_by_id(MAIN_TRAY_ID) {
        let labels = resolve_tray_labels(app, language).await;
        if let Ok(menu) = create_tray_menu(app, &labels) {
            let _ = tray.set_menu(Some(menu));
        }
    }
}

#[cfg(target_os = "windows")]
pub(crate) async fn update_tray_menu(_app: &tauri::AppHandle, _language: &str) {}

/// Shared handler for tray actions used by both native menus and the custom window.
pub(crate) async fn handle_tray_action(
    action: &str,
    app: tauri::AppHandle,
    state: AppState,
) -> Result<(), String> {
    match action {
        "skip" => {
            if let Some((session, should_show_reminder)) =
                state.timer_service.skip().map_err(|e| e.to_string())?
            {
                let _ = state
                    .database_service
                    .save_or_update_session(&session)
                    .await;

                if should_show_reminder {
                    let _ = app.emit("show-break-reminder", ());
                }
            }
        }
        "no_break_1h" => state.timer_service.suppress_breaks_for_hours(1),
        "no_break_2h" => state.timer_service.suppress_breaks_for_hours(2),
        "no_break_5h" => state.timer_service.suppress_breaks_for_hours(5),
        "no_break_tomorrow" => state.timer_service.suppress_breaks_until_tomorrow_morning(),
        "settings" => {
            if let Some(win) = app.get_webview_window("main") {
                let should_skip_taskbar = should_skip_main_taskbar_for_settings(&state).await;
                let _ = win.set_skip_taskbar(should_skip_taskbar);
                let _ = win.show();
                let _ = win.set_focus();
                let _ = win.unminimize();
                state.timer_service.emit_timer_update_to("main");
            }
            let _ = app.emit("open-settings", ());
        }
        "quit" => {
            if let Some(session) = state.timer_service.current_session_snapshot() {
                state
                    .database_service
                    .save_or_update_session(&session)
                    .await
                    .map_err(|e| e.to_string())?;
            }
            state.timer_service.stop().map_err(|e| e.to_string())?;
            app.exit(0);
        }
        _ => {}
    }

    Ok(())
}

/// Show custom tray menu window at the specified position
#[cfg(target_os = "windows")]
fn show_tray_menu_window(app: &tauri::AppHandle, x: f64, y: f64) {
    let window = app.get_webview_window("tray-menu");

    // Get screen dimensions and scale factor
    let (screen_width, screen_height, scale_factor) = app
        .primary_monitor()
        .ok()
        .flatten()
        .map(|m| {
            let size = m.size();
            let scale = m.scale_factor();
            (size.width as f64 / scale, size.height as f64 / scale, scale)
        })
        .unwrap_or((1920.0, 1080.0, 1.0));

    // Convert physical cursor coordinates to logical
    let logical_x = x / scale_factor;
    let logical_y = y / scale_factor;

    // Smart position calculation (in Logical space):
    let mut menu_x = logical_x;
    let mut menu_y = logical_y - TRAY_MENU_HEIGHT - 8.0;

    // Horizontal adjustment
    if menu_x + TRAY_MENU_WIDTH > screen_width {
        menu_x = screen_width - TRAY_MENU_WIDTH - 8.0;
    }
    if menu_x < 0.0 {
        menu_x = 8.0;
    }

    // Vertical adjustment
    if menu_y < 0.0 {
        menu_y = logical_y + 8.0;
    }
    if menu_y + TRAY_MENU_HEIGHT > screen_height {
        menu_y = screen_height - TRAY_MENU_HEIGHT - 8.0;
    }

    let position = tauri::Position::Logical(tauri::LogicalPosition {
        x: menu_x,
        y: menu_y,
    });

    if let Some(w) = window {
        if w.is_visible().unwrap_or(false) {
            let _ = w.hide();
        } else {
            let _ = w.set_position(position);
            let _ = w.show();
            let _ = w.set_focus();
        }
    } else {
        let mut window_builder = WebviewWindowBuilder::new(
            app,
            "tray-menu",
            WebviewUrl::App("index.html#tray-menu".into()),
        )
        .title("")
        .inner_size(TRAY_MENU_WIDTH, TRAY_MENU_HEIGHT)
        .position(menu_x, menu_y)
        .resizable(false)
        .decorations(false)
        .always_on_top(true)
        .skip_taskbar(true)
        .focused(true)
        .visible(true);

        #[cfg(target_os = "windows")]
        {
            window_builder = window_builder.transparent(true);
        }

        let window = window_builder.build();

        match window {
            Ok(w) => {
                let _ = w.set_focus();
            }
            Err(e) => eprintln!("Failed to create tray menu window: {}", e),
        }
    }
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
/// Build and run the Tauri application.
pub fn run() {
    std::panic::set_hook(Box::new(|info| {
        let msg = match info.payload().downcast_ref::<&str>() {
            Some(s) => *s,
            None => match info.payload().downcast_ref::<String>() {
                Some(s) => &s[..],
                None => "Box<Any>",
            },
        };
        let location = info
            .location()
            .map(|l| l.to_string())
            .unwrap_or_else(|| "unknown".to_string());
        let log = format!("Panic occurred at {}: {}", location, msg);
        eprintln!("{}", log);
        let _ = std::fs::write("panic.log", log);
    }));

    tauri::Builder::default()
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_notification::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .plugin(tauri_plugin_autostart::init(
            tauri_plugin_autostart::MacosLauncher::LaunchAgent,
            Some(vec!["--autostart"]),
        ))
        .on_window_event(move |window, event| {
            match event {
                // Only affect the main window.
                tauri::WindowEvent::CloseRequested { api, .. } if window.label() == "main" => {
                    api.prevent_close();
                    // Hide window and keep app running in tray
                    let _ = window.hide();
                    let _ = window.set_skip_taskbar(true);
                }
                // Hide tray menu when it loses focus.
                tauri::WindowEvent::Focused(false) if window.label() == "tray-menu" => {
                    let _ = window.hide();
                    // Record close time to prevent immediate reopen on tray click
                    {
                        let state = window.state::<AppState>();
                        let last_auto_close = state.last_auto_close.clone();
                        if let Ok(mut last) = last_auto_close.lock() {
                            *last = Some(std::time::Instant::now());
                        };
                    }
                }
                _ => {}
            }
        })
        .setup(|app| {
            let app_handle = app.handle().clone();

            // Initialize database service
            let db_service = Arc::new(DatabaseService::new(app_handle.clone()));

            // Only settings are needed before the timer starts. Session and
            // achievement history can load after the event loop begins.
            let db_clone = Arc::clone(&db_service);
            let initial_settings = tauri::async_runtime::block_on(async move {
                if let Err(e) = db_clone.initialize_settings().await {
                    eprintln!("Failed to initialize settings: {}", e);
                }

                db_clone.load_settings().await.unwrap_or_else(|e| {
                    eprintln!("Failed to load settings: {}", e);
                    Default::default()
                })
            });

            // Session/achievement history loads off the startup path. Database
            // accessors block until it lands, so nothing observes an empty cache.
            let db_deferred = Arc::clone(&db_service);
            tauri::async_runtime::spawn(async move {
                if let Err(e) = db_deferred.initialize_persisted_data().await {
                    eprintln!("Failed to load persisted data: {}", e);
                }
            });

            // Create timer service after the database lock has been dropped.
            let timer_service = TimerService::new(
                app_handle.clone(),
                Arc::clone(&db_service),
                TimerServiceConfig {
                    work_duration: initial_settings.work_duration,
                    break_duration: initial_settings.break_duration,
                    flow_mode: initial_settings.flow_mode_enabled,
                    enable_force_break: initial_settings.enable_force_break,
                    segmented_enabled: initial_settings.segmented_work_enabled,
                    segments: initial_settings.work_segments.clone(),
                },
            );

            // Set up application state
            let db_clone_for_state = Arc::clone(&db_service);
            let last_auto_close = Arc::new(std::sync::Mutex::new(None));

            app.manage(AppState {
                timer_service,
                database_service: db_clone_for_state,
                last_auto_close,
            });

            let (managed_timer_service, managed_database_service) = {
                let state = app.state::<AppState>();
                (state.timer_service.clone(), state.database_service.clone())
            };

            managed_timer_service.clone().start_ticker();

            if let Err(e) = managed_timer_service.start_work() {
                eprintln!("Failed to start initial work session: {}", e);
            }

            // Start background updater task on Windows (no-op on other platforms).
            updater::start_windows_auto_updater(
                app.handle().clone(),
                managed_timer_service.clone(),
                managed_database_service,
            );

            // Begin monitoring display power state to auto pause when the screen turns off.
            crate::services::power::start_display_power_monitor(managed_timer_service.clone());

            // Determine if this is a silent autostart launch
            let launched_from_autostart = std::env::args().any(|arg| arg == "--autostart");
            let is_silent_autostart = launched_from_autostart
                && initial_settings.autostart
                && initial_settings.silent_autostart;
            let is_menu_bar_only =
                cfg!(target_os = "macos") && initial_settings.macos_menu_bar_only;

            if let Err(e) = apply_macos_menu_bar_only(app.handle(), is_menu_bar_only) {
                eprintln!("Failed to apply macOS menu bar only setting: {}", e);
            }

            // Window is now invisible by default (visible: false in tauri.conf.json)
            // Only show window if NOT silent autostart
            if let Some(main_window) = app.get_webview_window("main") {
                if is_silent_autostart || is_menu_bar_only {
                    // Keep window hidden and skip taskbar for silent autostart
                    let _ = main_window.set_skip_taskbar(true);
                } else {
                    // Normal launch: show window after setup is complete
                    let _ = main_window.show();
                    let _ = main_window.set_focus();
                }
            }

            // Listen for break reminder event
            let app_handle = app.handle().clone();
            let db_clone = Arc::clone(&db_service);
            app.listen("show-break-reminder", move |_event| {
                let app = app_handle.clone();
                let db = db_clone.clone();
                tauri::async_runtime::spawn(async move {
                    // Small delay to ensure tray menu is closed and resources are freed
                    tokio::time::sleep(tokio::time::Duration::from_millis(500)).await;

                    // Load settings to check reminder mode
                    let settings = match db.load_settings().await {
                        Ok(s) => s,
                        Err(e) => {
                            eprintln!("Failed to load settings: {}", e);
                            return;
                        }
                    };

                    let is_fullscreen = matches!(
                        settings.reminder_mode,
                        crate::models::ReminderMode::Fullscreen
                    );
                    let floating_position = settings.floating_position.clone();

                    if let Err(e) =
                        show_break_reminder_window(&app, is_fullscreen, floating_position)
                    {
                        eprintln!("Failed to show break reminder: {}", e);
                    }
                });
            });

            // Create system tray
            #[cfg(not(target_os = "windows"))]
            {
                use tauri::tray::TrayIconEvent;

                let tray_labels = tauri::async_runtime::block_on(resolve_tray_labels(
                    app.handle(),
                    initial_settings.language.as_str(),
                ));
                let menu = create_tray_menu(app.handle(), &tray_labels)?;
                let mut tray_builder = TrayIconBuilder::with_id(MAIN_TRAY_ID)
                    .menu(&menu)
                    .icon_as_template(cfg!(target_os = "macos"))
                    .on_menu_event(|app, event| {
                        let app = app.clone();
                        let action = event.id().as_ref().to_string();
                        let state = app.state::<AppState>();
                        let cloned_state = AppState {
                            timer_service: state.timer_service.clone(),
                            database_service: state.database_service.clone(),
                            last_auto_close: state.last_auto_close.clone(),
                        };

                        tauri::async_runtime::spawn(async move {
                            let _ = handle_tray_action(&action, app, cloned_state).await;
                        });
                    })
                    .on_tray_icon_event(|tray, event| {
                        if let TrayIconEvent::Click {
                            button: tauri::tray::MouseButton::Left,
                            button_state: tauri::tray::MouseButtonState::Up,
                            ..
                        } = event
                        {
                            let app_handle = tray.app_handle().clone();
                            tauri::async_runtime::spawn(async move {
                                if let Some(win) = app_handle.get_webview_window("main") {
                                    let state = app_handle.state::<AppState>();
                                    let should_skip_taskbar =
                                        should_skip_main_taskbar_for_settings(&state).await;
                                    let _ = win.set_skip_taskbar(should_skip_taskbar);
                                    let _ = win.show();
                                    let _ = win.unminimize();
                                    let _ = win.set_focus();
                                    state.timer_service.emit_timer_update_to("main");
                                }
                            });
                        }
                    })
                    .tooltip("RESTY");

                if let Some(icon) =
                    load_tray_image(TRAY_ICON).or_else(|| app.default_window_icon().cloned())
                {
                    tray_builder = tray_builder.icon(icon);
                }

                let tray_icon = tray_builder.build(app)?;
                let initial_tray_theme = resolve_tray_theme(&initial_settings.theme);
                apply_tray_theme_icon(&tray_icon, initial_tray_theme);
            }

            #[cfg(target_os = "windows")]
            {
                // Build tray icon without menu, use custom window
                let mut tray_builder = TrayIconBuilder::with_id(MAIN_TRAY_ID)
                    .show_menu_on_left_click(false)
                    .on_tray_icon_event(|tray, event| match event {
                        tauri::tray::TrayIconEvent::Click {
                            button,
                            button_state,
                            position,
                            ..
                        } => {
                            // Only handle button release to avoid double triggers
                            if button_state != tauri::tray::MouseButtonState::Up {
                                return;
                            }

                            let app = tray.app_handle();
                            match button {
                                tauri::tray::MouseButton::Left => {
                                    // Close tray menu if open
                                    if let Some(menu_win) = app.get_webview_window("tray-menu") {
                                        let _ = menu_win.close();
                                    }
                                    if let Some(win) = app.get_webview_window("main") {
                                        let _ = win.set_skip_taskbar(false);
                                        let _ = win.show();
                                        let _ = win.unminimize();
                                        let _ = win.set_focus();
                                        let state = app.state::<AppState>();
                                        state.timer_service.emit_timer_update_to("main");
                                    }
                                }
                                tauri::tray::MouseButton::Right => {
                                    // Check if we just closed the menu (debounce)
                                    let state = app.state::<AppState>();
                                    let should_open = if let Ok(last) = state.last_auto_close.lock()
                                    {
                                        if let Some(time) = *last {
                                            time.elapsed().as_millis() > 200
                                        } else {
                                            true
                                        }
                                    } else {
                                        true
                                    };

                                    if should_open {
                                        show_tray_menu_window(app, position.x, position.y);
                                    }
                                }
                                _ => {}
                            }
                        }
                        _ => {}
                    })
                    .tooltip("RESTY");

                if let Some(icon) =
                    load_tray_image(TRAY_ICON).or_else(|| app.default_window_icon().cloned())
                {
                    tray_builder = tray_builder.icon(icon);
                }

                let tray_icon = tray_builder.build(app)?;
                let initial_tray_theme = resolve_tray_theme(&initial_settings.theme);
                apply_tray_theme_icon(&tray_icon, initial_tray_theme);
            }

            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            commands::debug_log,
            commands::load_settings,
            commands::save_settings,
            commands::start_work,
            commands::start_break,
            commands::pause_timer,
            commands::resume_timer,
            commands::skip_phase,
            commands::extend_phase,
            commands::get_timer_info,
            commands::get_analytics,
            commands::get_sessions_bounds,
            commands::clear_analytics_data,
            commands::get_achievements,
            commands::import_config,
            commands::export_config,
            commands::export_app_data_to_file,
            commands::import_app_data_from_file,
            commands::open_pre_break_reminder_window,
            commands::close_pre_break_reminder_window,
            commands::close_reminder_window,
            commands::show_main_window,
            commands::tray_menu_action,
            commands::get_rest_music_files,
            commands::check_for_updates,
            commands::install_update,
            commands::fetch_tip_quote,
            commands::load_translation,
            commands::send_pre_break_toast,
            update_tray_icon_theme,
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}

#[tauri::command]
fn update_tray_icon_theme(app: tauri::AppHandle, theme: String) -> Result<(), String> {
    let desired = if theme.eq_ignore_ascii_case("dark") {
        Theme::Dark
    } else {
        Theme::Light
    };

    if let Some(tray) = app.tray_by_id(MAIN_TRAY_ID) {
        apply_tray_theme_icon(&tray, desired);
    } else {
        eprintln!("Tray icon not found when updating theme");
    }

    Ok(())
}

fn resolve_window_size_for_monitor(
    window: &tauri::WebviewWindow,
    monitor: &tauri::Monitor,
) -> tauri::PhysicalSize<u32> {
    let current_scale = window.scale_factor().unwrap_or(1.0);
    let (logical_width, logical_height) = match window.outer_size() {
        Ok(size) => (
            size.width as f64 / current_scale,
            size.height as f64 / current_scale,
        ),
        Err(_) => (FLOATING_WINDOW_WIDTH, FLOATING_WINDOW_HEIGHT),
    };
    let target_scale = monitor.scale_factor();

    tauri::PhysicalSize {
        width: (logical_width * target_scale).round().max(1.0) as u32,
        height: (logical_height * target_scale).round().max(1.0) as u32,
    }
}

fn resolve_floating_position(
    origin: tauri::PhysicalPosition<i32>,
    screen: tauri::PhysicalSize<u32>,
    window_size: tauri::PhysicalSize<u32>,
    floating_position: FloatingPosition,
) -> tauri::PhysicalPosition<i32> {
    let screen_width = screen.width as i32;
    let screen_height = screen.height as i32;
    let window_width = window_size.width as i32;
    let window_height = window_size.height as i32;

    let left = origin.x + FLOATING_MARGIN_X;
    let right = origin.x + screen_width - window_width - FLOATING_MARGIN_X;
    let top = origin.y + FLOATING_MARGIN_Y;
    let bottom = origin.y + screen_height - window_height - FLOATING_MARGIN_Y;

    let x = match floating_position {
        FloatingPosition::TopLeft | FloatingPosition::BottomLeft => left,
        FloatingPosition::TopRight | FloatingPosition::BottomRight => right,
    };
    let y = match floating_position {
        FloatingPosition::TopLeft | FloatingPosition::TopRight => top,
        FloatingPosition::BottomLeft | FloatingPosition::BottomRight => bottom,
    };

    let max_x = origin.x + (screen_width - window_width).max(0);
    let max_y = origin.y + (screen_height - window_height).max(0);

    tauri::PhysicalPosition {
        x: x.clamp(origin.x, max_x),
        y: y.clamp(origin.y, max_y),
    }
}

/// Show the break reminder window.
pub fn show_break_reminder_window(
    app: &tauri::AppHandle,
    is_fullscreen: bool,
    floating_position: FloatingPosition,
) -> Result<(), Box<dyn std::error::Error>> {
    close_reminder_windows_gracefully(app, false);

    let mut existing = Vec::new();
    for (label, w) in app.webview_windows() {
        if !is_break_reminder_label(&label) {
            continue;
        }
        if take_reminder_closing(&label) {
            let _ = w.destroy();
        } else {
            existing.push(w);
        }
    }
    if !existing.is_empty() {
        for w in existing {
            restore_reminder_window_presentation(&w, is_fullscreen, floating_position.clone())?;
        }
        return Ok(());
    }

    let monitors = app.available_monitors().unwrap_or_default();
    if !is_fullscreen {
        let window = WebviewWindowBuilder::new(
            app,
            BREAK_REMINDER_LABEL_PREFIX,
            WebviewUrl::App(BREAK_REMINDER_ROUTE.into()),
        )
        .title("Break Time - RESTY")
        .visible(false)
        .inner_size(FLOATING_WINDOW_WIDTH, FLOATING_WINDOW_HEIGHT)
        .resizable(false)
        .maximized(false)
        .decorations(false)
        .always_on_top(true)
        .visible_on_all_workspaces(false)
        .skip_taskbar(true)
        .focused(true)
        .build()?;
        restore_reminder_window_presentation(&window, false, floating_position)?;
        return Ok(());
    }

    if monitors.is_empty() {
        let window = WebviewWindowBuilder::new(
            app,
            BREAK_REMINDER_LABEL_PREFIX,
            WebviewUrl::App(BREAK_REMINDER_ROUTE.into()),
        )
        .title("Break Time - RESTY")
        .visible(false)
        .resizable(false)
        .decorations(false)
        .always_on_top(true)
        .visible_on_all_workspaces(true)
        .skip_taskbar(true)
        .focused(true)
        .build()?;
        restore_reminder_window_presentation(&window, true, floating_position)?;
        return Ok(());
    }

    for (idx, monitor) in monitors.iter().enumerate() {
        let label = format!("{BREAK_REMINDER_LABEL_PREFIX}-{idx}");
        let window =
            WebviewWindowBuilder::new(app, &label, WebviewUrl::App(BREAK_REMINDER_ROUTE.into()))
                .title("Break Time - RESTY")
                .visible(false)
                .resizable(false)
                .decorations(false)
                .always_on_top(true)
                .visible_on_all_workspaces(true)
                .skip_taskbar(true)
                .focused(true)
                .build()?;
        let origin = *monitor.position();
        window.set_position(tauri::Position::Physical(origin))?;
        set_break_reminder_fullscreen(&window, Some(monitor))?;
        window.show()?;
        window.unminimize()?;
        window.set_focus()?;
    }

    Ok(())
}

/// Show the pre-break reminder as a larger focused window.
pub fn show_pre_break_reminder_window(
    app: &tauri::AppHandle,
) -> Result<(), Box<dyn std::error::Error>> {
    if let Some(window) = app.get_webview_window(PRE_BREAK_REMINDER_LABEL) {
        if take_reminder_closing(PRE_BREAK_REMINDER_LABEL) {
            let _ = window.destroy();
        } else {
            restore_pre_break_reminder_window_presentation(&window)?;
            schedule_pre_break_window_auto_close(app);
            return Ok(());
        }
    }

    let window = WebviewWindowBuilder::new(
        app,
        PRE_BREAK_REMINDER_LABEL,
        WebviewUrl::App(PRE_BREAK_REMINDER_ROUTE.into()),
    )
    .title("Break Soon - RESTY")
    .visible(false)
    .inner_size(PRE_BREAK_WINDOW_WIDTH, PRE_BREAK_WINDOW_HEIGHT)
    .min_inner_size(PRE_BREAK_WINDOW_MIN_WIDTH, PRE_BREAK_WINDOW_MIN_HEIGHT)
    .resizable(false)
    .maximized(false)
    .decorations(false)
    .always_on_top(true)
    .visible_on_all_workspaces(false)
    .skip_taskbar(true)
    .focused(true)
    .build()?;

    restore_pre_break_reminder_window_presentation(&window)?;
    schedule_pre_break_window_auto_close(app);
    Ok(())
}
