use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use std::path::PathBuf;

/// 默认的休息音乐目录：位于用户家目录下的 `RESTY/rest-music`。
pub fn rest_music_directory_default() -> String {
    let base = dirs::home_dir().unwrap_or_else(|| PathBuf::from("."));
    base.join("RESTY")
        .join("rest-music")
        .to_string_lossy()
        .into_owned()
}

fn default_rest_music_enabled() -> bool {
    false
}

fn default_rest_music_directory() -> String {
    rest_music_directory_default()
}

fn default_flow_mode() -> bool {
    false
}

fn default_more_rest_enabled() -> bool {
    false
}

fn default_segmented_work_enabled() -> bool {
    false
}

fn default_auto_silent_update_enabled() -> bool {
    false
}

fn default_rest_start_soon_notification_enabled() -> bool {
    false
}

fn default_ui_theme() -> String {
    "classic".to_string()
}

fn default_segment_repeat() -> u32 {
    1
}

fn default_reminder_fullscreen_display() -> ReminderFullscreenDisplay {
    ReminderFullscreenDisplay::Panel
}

pub fn default_work_segments() -> Vec<WorkSegment> {
    vec![WorkSegment {
        work_minutes: 25,
        break_minutes: 5,
        repeat: default_segment_repeat(),
    }]
}

/// Theme preference
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "lowercase")]
pub enum Theme {
    Light,
    Dark,
    Auto,
}

/// Language preference
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub enum Language {
    #[serde(rename = "en-US", alias = "en", alias = "en-us")]
    EnglishUnitedStates,
    #[serde(rename = "en-GB", alias = "en-gb")]
    EnglishUnitedKingdom,
    #[serde(rename = "zh-CN", alias = "zh", alias = "zh-cn")]
    ChineseSimplified,
    #[serde(rename = "zh-TW", alias = "zh-tw", alias = "zh-HK", alias = "zh-hk")]
    ChineseTraditional,
}

impl Language {
    pub fn as_str(&self) -> &'static str {
        match self {
            Language::EnglishUnitedStates => "en-US",
            Language::EnglishUnitedKingdom => "en-GB",
            Language::ChineseSimplified => "zh-CN",
            Language::ChineseTraditional => "zh-TW",
        }
    }
}

impl std::fmt::Display for Language {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "{}", self.as_str())
    }
}


/// Reminder display mode
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "lowercase")]
pub enum ReminderMode {
    Fullscreen,
    Floating,
}

/// Fullscreen reminder display style
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "lowercase")]
pub enum ReminderFullscreenDisplay {
    Scene,
    Panel,
}

/// Floating window position
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "kebab-case")]
pub enum FloatingPosition {
    TopLeft,
    TopRight,
    BottomLeft,
    BottomRight,
}

/// Timer phase
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "lowercase")]
pub enum TimerPhase {
    Work,
    Break,
    Idle,
}

/// Timer state
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "lowercase")]
pub enum TimerState {
    Running,
    Paused,
    Stopped,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkSegment {
    pub work_minutes: u32,
    pub break_minutes: u32,
    #[serde(default = "default_segment_repeat")]
    pub repeat: u32,
}

/// Application settings
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Settings {
    // Timer settings
    pub work_duration: u32,  // in minutes
    pub break_duration: u32, // in minutes
    pub enable_force_break: bool,
    #[serde(default = "default_flow_mode")]
    pub flow_mode_enabled: bool,
    #[serde(default = "default_more_rest_enabled")]
    pub more_rest_enabled: bool,
    #[serde(default = "default_segmented_work_enabled")]
    pub segmented_work_enabled: bool,
    #[serde(default = "default_work_segments")]
    pub work_segments: Vec<WorkSegment>,

    // Reminder settings
    pub reminder_mode: ReminderMode,
    #[serde(default = "default_reminder_fullscreen_display")]
    pub reminder_fullscreen_display: ReminderFullscreenDisplay,
    pub floating_position: FloatingPosition,
    pub opacity: u8, // 0-100
    #[serde(default = "default_rest_music_enabled")]
    pub rest_music_enabled: bool,
    #[serde(default = "default_rest_music_directory")]
    pub rest_music_directory: String,
    #[serde(default = "default_rest_start_soon_notification_enabled")]
    pub rest_start_soon_notification_enabled: bool,

    // Appearance
    pub theme: Theme,
    #[serde(default = "default_ui_theme")]
    pub ui_theme: String,

    // System
    pub autostart: bool,
    #[serde(default)]
    pub silent_autostart: bool,
    #[serde(default = "default_auto_silent_update_enabled")]
    pub auto_silent_update_enabled: bool,
    #[serde(default)]
    pub macos_menu_bar_only: bool,
    pub minimize_to_tray: bool,
    pub close_to_tray: bool,
    #[serde(default)]
    pub disable_analytics: bool,

    // Language
    pub language: Language,

    // Metadata
    pub version: String,
    pub updated_at: DateTime<Utc>,
}

impl Default for Settings {
    fn default() -> Self {
        Self {
            work_duration: 25,
            break_duration: 5,
            enable_force_break: false,
            flow_mode_enabled: default_flow_mode(),
            more_rest_enabled: default_more_rest_enabled(),
            segmented_work_enabled: default_segmented_work_enabled(),
            work_segments: default_work_segments(),
            reminder_mode: ReminderMode::Fullscreen,
            reminder_fullscreen_display: ReminderFullscreenDisplay::Panel,
            floating_position: FloatingPosition::TopRight,
            opacity: 95,
            rest_music_enabled: default_rest_music_enabled(),
            rest_music_directory: rest_music_directory_default(),
            rest_start_soon_notification_enabled: default_rest_start_soon_notification_enabled(),
            theme: Theme::Auto,
            ui_theme: default_ui_theme(),
            autostart: false,
            silent_autostart: false,
            auto_silent_update_enabled: false,
            macos_menu_bar_only: false,
            minimize_to_tray: true,
            close_to_tray: true,
            disable_analytics: false,
            language: Language::EnglishUnitedStates,
            version: "1.0.0".to_string(),
            updated_at: Utc::now(),
        }
    }
}

/// Work/Break session record
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Session {
    pub id: String,
    #[serde(rename = "type")]
    pub session_type: SessionType,
    pub start_time: DateTime<Utc>,
    pub end_time: DateTime<Utc>,
    pub duration: i64,         // actual duration in seconds
    pub planned_duration: i64, // planned duration in seconds
    pub is_skipped: bool,
    pub extended_seconds: i64,
    pub notes: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AchievementUnlock {
    pub id: String,
    pub unlocked_at: DateTime<Utc>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "lowercase")]
pub enum SessionType {
    Work,
    Break,
}

/// Timer information for UI
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TimerInfo {
    pub phase: TimerPhase,
    pub state: TimerState,
    pub remaining_seconds: u32,
    pub total_seconds: u32,
    pub next_transition_time: Option<DateTime<Utc>>,
    // 下一次真正"开始休息"的时间（考虑了"X 小时不休息/直到明天早晨"抑制逻辑）。
    pub next_break_time: Option<DateTime<Utc>>,
}

/// Analytics data
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AnalyticsData {
    pub total_work_seconds: i64,
    pub total_break_seconds: i64,
    pub break_count: usize,
    pub completed_breaks: usize,
    pub skipped_breaks: usize,
    pub sessions: Vec<Session>,
}

/// Sessions bounds
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SessionsBounds {
    pub earliest_start: Option<DateTime<Utc>>,
    pub latest_end: Option<DateTime<Utc>>,
}

/// Analytics query parameters
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AnalyticsQuery {
    pub start_date: DateTime<Utc>,
    pub end_date: DateTime<Utc>,
}

#[cfg(test)]
mod tests {
    use super::Settings;
    use serde_json::json;

    #[test]
    fn legacy_settings_default_ui_theme_to_classic() {
        let legacy = json!({
            "workDuration": 25,
            "breakDuration": 5,
            "enableForceBreak": false,
            "workSegments": [{"workMinutes": 25, "breakMinutes": 5}],
            "reminderMode": "fullscreen",
            "floatingPosition": "top-right",
            "opacity": 95,
            "theme": "auto",
            "autostart": false,
            "minimizeToTray": true,
            "closeToTray": true,
            "language": "en-US",
            "version": "0.1.0",
            "updatedAt": "2026-01-01T00:00:00Z"
        });

        let settings: Settings =
            serde_json::from_value(legacy).expect("legacy settings should load");
        assert_eq!(settings.ui_theme, "classic");
    }
}
