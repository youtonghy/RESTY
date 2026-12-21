use crate::models::{
    default_work_segments, rest_music_directory_default, AchievementUnlock, AnalyticsData,
    AnalyticsQuery, Session, SessionType, SessionsBounds, Settings,
};
use crate::utils::{AppError, AppResult};
use chrono::Utc;
use std::fs::{self, OpenOptions};
use std::io::{BufWriter, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use tauri::{AppHandle, Emitter, Manager};
use tokio::sync::{watch, Mutex, RwLock};

const ACHIEVEMENT_FIRST_BREAK: &str = "first_break";
const ACHIEVEMENT_FIRST_WORK: &str = "first_work";

fn mark_persisted_ready(sender: &watch::Sender<bool>) {
    sender.send_replace(true);
}
const ACHIEVEMENT_ENABLE_AUTOSTART: &str = "enable_autostart";

const POWER_INTERRUPT_BREAK_NOTE: &str = "power-interrupt-break";
const POWER_INTERRUPT_WORK_NOTE: &str = "power-interrupt-work";

const SECONDS_PER_HOUR: i64 = 3600;

/// Work milestones: 10, 50, 100, 500, 1000, then +500 infinitely.
fn work_hour_thresholds(total_seconds: i64) -> Vec<i64> {
    let total_hours = total_seconds / SECONDS_PER_HOUR;
    let fixed: Vec<i64> = vec![10, 50, 100, 500, 1000];
    let mut thresholds: Vec<i64> = Vec::new();

    for &h in &fixed {
        thresholds.push(h);
        if h > total_hours {
            return thresholds;
        }
    }

    // After 1000, step by 500
    let mut h: i64 = 1500;
    loop {
        thresholds.push(h);
        if h > total_hours {
            break;
        }
        h += 500;
    }
    thresholds
}

/// Break milestones: 10, 100, then +100 infinitely.
fn break_hour_thresholds(total_seconds: i64) -> Vec<i64> {
    let total_hours = total_seconds / SECONDS_PER_HOUR;
    let mut thresholds: Vec<i64> = vec![10];

    if 10 > total_hours {
        return thresholds;
    }

    // 100, 200, 300, ... +100 infinitely
    let mut h: i64 = 100;
    loop {
        thresholds.push(h);
        if h > total_hours {
            break;
        }
        h += 100;
    }
    thresholds
}

/// Database service for managing persistent data.
/// 使用本地 JSON 文件持久化设置与会话历史。
pub struct DatabaseService {
    app: AppHandle,
    settings: Mutex<Settings>,
    sessions: RwLock<Vec<Session>>,
    achievements: Mutex<Vec<AchievementUnlock>>,
    file_write_lock: Mutex<()>,
    data_dir: PathBuf,
    /// Flips to `true` once sessions/achievements have been read from disk.
    ///
    /// Loading those files is deferred off the startup path (see
    /// `initialize_persisted_data`) because deserializing a large `sessions.json`
    /// on the main thread delays the WebView's first navigation and can leave the
    /// window blank. Every accessor waits on this gate, so a session written
    /// before the load finishes can never be overwritten by the loaded snapshot.
    persisted_ready: watch::Sender<bool>,
    /// Set when `sessions.json` exists but could not be read or backed up.
    /// Writing the (empty) cache would overwrite history we never saw, so
    /// persistence is refused for the rest of this run.
    sessions_write_blocked: AtomicBool,
    /// Same guard for `achievements.json`.
    achievements_write_blocked: AtomicBool,
}

/// Outcome of reading a persisted JSON history file.
enum HistoryRead<T> {
    Missing,
    Loaded(T),
    /// Parse/encoding failure; the file was renamed to a `.corrupted.*` backup.
    Recovered,
    /// The file could not be read or backed up and is left untouched.
    Unavailable(String),
}

/// Effective seconds of `session` that fall inside `[range_start, range_end]`.
///
/// Wall-clock overlap is scaled by `duration / span` so time the session spent
/// paused (recorded as `end - start > duration`) is not counted as activity.
pub(crate) fn effective_overlap_seconds(
    session: &Session,
    range_start: chrono::DateTime<Utc>,
    range_end: chrono::DateTime<Utc>,
) -> i64 {
    let start = session.start_time.max(range_start);
    let end = session.end_time.min(range_end);
    let overlap = (end - start).num_seconds().max(0);
    let span = (session.end_time - session.start_time).num_seconds();
    if overlap == 0 || span <= 0 || session.duration <= 0 || session.duration >= span {
        return overlap;
    }
    overlap * session.duration / span
}

impl DatabaseService {
    /// Create a new database service instance
    /// 计算数据目录并初始化内存缓存。
    pub fn new(app: AppHandle) -> Self {
        // Get app data directory
        let data_dir = app
            .path()
            .app_data_dir()
            .unwrap_or_else(|_| PathBuf::from("."));

        Self {
            app,
            settings: Mutex::new(Settings::default()),
            sessions: RwLock::new(Vec::new()),
            achievements: Mutex::new(Vec::new()),
            file_write_lock: Mutex::new(()),
            data_dir,
            persisted_ready: watch::channel(false).0,
            sessions_write_blocked: AtomicBool::new(false),
            achievements_write_blocked: AtomicBool::new(false),
        }
    }

    /// Prepare the data directory and load settings only.
    ///
    /// Kept deliberately cheap: startup blocks on this to decide window
    /// visibility, so it must not touch `sessions.json`.
    /// 创建数据目录并加载设置（启动关键路径，必须保持轻量）。
    pub async fn initialize_settings(&self) -> AppResult<()> {
        if !self.data_dir.exists() {
            fs::create_dir_all(&self.data_dir).map_err(|e| {
                AppError::DatabaseError(format!("Failed to create data directory: {}", e))
            })?;
        }

        self.load_settings_from_file().await?;

        Ok(())
    }

    /// Load session/achievement history, then reconcile achievements.
    ///
    /// Run this off the startup path. Opens the `persisted_ready` gate as soon as
    /// both files are in memory, so waiting readers/writers resume before the
    /// (comparatively slow) reconciliation finishes.
    /// 加载会话与成就历史并补齐成就（在启动关键路径之外执行）。
    pub async fn initialize_persisted_data(&self) -> AppResult<()> {
        let sessions_result = self.load_sessions_from_file().await;
        let achievements_result = self.load_achievements_from_file().await;

        // Open the gate even on failure, otherwise every session read/write
        // would block forever on a transient disk error. Files that failed to
        // load are write-blocked, so the empty cache cannot overwrite them.
        mark_persisted_ready(&self.persisted_ready);
        sessions_result?;
        achievements_result?;

        self.reconcile_achievements().await?;

        Ok(())
    }

    /// Wait until session/achievement history has been read from disk.
    async fn wait_persisted_ready(&self) {
        let mut rx = self.persisted_ready.subscribe();
        loop {
            if *rx.borrow_and_update() {
                return;
            }
            if rx.changed().await.is_err() {
                // Sender lives as long as `self`; treat closure as "ready".
                return;
            }
        }
    }

    /// Gated read guard for `sessions`.
    async fn sessions_read(&self) -> tokio::sync::RwLockReadGuard<'_, Vec<Session>> {
        self.wait_persisted_ready().await;
        self.sessions.read().await
    }

    /// Gated write guard for `sessions`.
    async fn achievements_lock(&self) -> tokio::sync::MutexGuard<'_, Vec<AchievementUnlock>> {
        self.wait_persisted_ready().await;
        self.achievements.lock().await
    }

    /// Get settings file path
    fn settings_file(&self) -> PathBuf {
        self.data_dir.join("settings.json")
    }

    /// Get sessions file path
    fn sessions_file(&self) -> PathBuf {
        self.data_dir.join("sessions.json")
    }

    /// Get achievements file path
    fn achievements_file(&self) -> PathBuf {
        self.data_dir.join("achievements.json")
    }

    fn emit_recovery_warning(&self, file_name: &str, backup_path: &Path) {
        let payload = serde_json::json!({
            "file": file_name,
            "backupPath": backup_path.to_string_lossy(),
        });
        let _ = self.app.emit("data-recovery-warning", payload);
    }

    fn backup_corrupted_file(&self, path: &Path) -> AppResult<PathBuf> {
        let timestamp = Utc::now().format("%Y%m%d%H%M%S");
        let file_name = path
            .file_name()
            .and_then(|value| value.to_str())
            .unwrap_or("data.json");
        let backup_path = path.with_file_name(format!("{file_name}.corrupted.{timestamp}"));

        fs::rename(path, &backup_path).map_err(|e| {
            AppError::DatabaseError(format!(
                "Failed to back up corrupted file {}: {}",
                path.display(),
                e
            ))
        })?;

        if let Some(name) = path.file_name().and_then(|value| value.to_str()) {
            self.emit_recovery_warning(name, &backup_path);
        }

        Ok(backup_path)
    }

    fn write_json_atomic(&self, target: PathBuf, json: &str) -> AppResult<()> {
        let parent = target.parent().unwrap_or(&self.data_dir);
        fs::create_dir_all(parent).map_err(|e| {
            AppError::DatabaseError(format!(
                "Failed to create data directory {}: {}",
                parent.display(),
                e
            ))
        })?;

        let file_name = target
            .file_name()
            .and_then(|value| value.to_str())
            .unwrap_or("data.json");
        let tmp_path = target.with_file_name(format!("{file_name}.tmp"));

        {
            let mut file = OpenOptions::new()
                .create(true)
                .write(true)
                .truncate(true)
                .open(&tmp_path)
                .map_err(|e| {
                    AppError::DatabaseError(format!(
                        "Failed to create temp file {}: {}",
                        tmp_path.display(),
                        e
                    ))
                })?;
            file.write_all(json.as_bytes()).map_err(|e| {
                AppError::DatabaseError(format!(
                    "Failed to write temp file {}: {}",
                    tmp_path.display(),
                    e
                ))
            })?;
            file.sync_all().map_err(|e| {
                AppError::DatabaseError(format!(
                    "Failed to sync temp file {}: {}",
                    tmp_path.display(),
                    e
                ))
            })?;
        }

        fs::rename(&tmp_path, &target).map_err(|e| {
            AppError::DatabaseError(format!(
                "Failed to replace file {} atomically: {}",
                target.display(),
                e
            ))
        })?;

        let _ = OpenOptions::new()
            .read(true)
            .open(parent)
            .and_then(|dir| dir.sync_all());

        Ok(())
    }

    /// Stream-serialize a JSON payload directly into a buffered temp file and
    /// atomically rename it into place, avoiding multi-megabyte intermediate
    /// `String` allocations on large session histories.
    fn write_json_atomic_stream<T: serde::Serialize + ?Sized>(
        &self,
        target: PathBuf,
        value: &T,
        pretty: bool,
    ) -> AppResult<()> {
        let parent = target.parent().unwrap_or(&self.data_dir);
        fs::create_dir_all(parent).map_err(|e| {
            AppError::DatabaseError(format!(
                "Failed to create data directory {}: {}",
                parent.display(),
                e
            ))
        })?;

        let file_name = target
            .file_name()
            .and_then(|value| value.to_str())
            .unwrap_or("data.json");
        let tmp_path = target.with_file_name(format!("{file_name}.tmp"));

        {
            let file = OpenOptions::new()
                .create(true)
                .write(true)
                .truncate(true)
                .open(&tmp_path)
                .map_err(|e| {
                    AppError::DatabaseError(format!(
                        "Failed to create temp file {}: {}",
                        tmp_path.display(),
                        e
                    ))
                })?;
            let mut writer = BufWriter::with_capacity(64 * 1024, file);
            let serialize_result = if pretty {
                serde_json::to_writer_pretty(&mut writer, value)
            } else {
                serde_json::to_writer(&mut writer, value)
            };
            serialize_result.map_err(|e| {
                AppError::DatabaseError(format!(
                    "Failed to serialize JSON to {}: {}",
                    tmp_path.display(),
                    e
                ))
            })?;
            writer.flush().map_err(|e| {
                AppError::DatabaseError(format!(
                    "Failed to flush temp file {}: {}",
                    tmp_path.display(),
                    e
                ))
            })?;
            let file = writer.into_inner().map_err(|e| {
                AppError::DatabaseError(format!(
                    "Failed to finalize temp file {}: {}",
                    tmp_path.display(),
                    e.error()
                ))
            })?;
            file.sync_all().map_err(|e| {
                AppError::DatabaseError(format!(
                    "Failed to sync temp file {}: {}",
                    tmp_path.display(),
                    e
                ))
            })?;
        }

        fs::rename(&tmp_path, &target).map_err(|e| {
            AppError::DatabaseError(format!(
                "Failed to replace file {} atomically: {}",
                target.display(),
                e
            ))
        })?;

        let _ = OpenOptions::new()
            .read(true)
            .open(parent)
            .and_then(|dir| dir.sync_all());

        Ok(())
    }

    /// Load settings from file
    async fn load_settings_from_file(&self) -> AppResult<()> {
        let file_path = self.settings_file();

        if file_path.exists() {
            let content = fs::read_to_string(&file_path).map_err(|e| {
                AppError::DatabaseError(format!("Failed to read settings file: {}", e))
            })?;

            let loaded_settings: Settings = match serde_json::from_str(&content) {
                Ok(settings) => settings,
                Err(e) => {
                    let _ = self.backup_corrupted_file(&file_path)?;
                    eprintln!("Failed to parse settings; using defaults: {}", e);
                    Settings::default()
                }
            };

            let mut settings = self.settings.lock().await;
            *settings = loaded_settings;
        }

        Ok(())
    }

    /// Read and parse a history file without ever leaving it in a state
    /// where a later write could silently replace unread data.
    fn read_history_file<T: serde::de::DeserializeOwned>(&self, path: &Path) -> HistoryRead<T> {
        if !path.exists() {
            return HistoryRead::Missing;
        }

        let bytes = match fs::read(path) {
            Ok(bytes) => bytes,
            Err(e) => {
                return HistoryRead::Unavailable(format!(
                    "Failed to read {}: {}",
                    path.display(),
                    e
                ))
            }
        };

        let parse_error = match String::from_utf8(bytes) {
            Ok(content) => match serde_json::from_str::<T>(&content) {
                Ok(value) => return HistoryRead::Loaded(value),
                Err(e) => e.to_string(),
            },
            Err(e) => format!("invalid UTF-8: {}", e),
        };

        match self.backup_corrupted_file(path) {
            Ok(_) => {
                eprintln!(
                    "Failed to parse {}; starting empty: {}",
                    path.display(),
                    parse_error
                );
                HistoryRead::Recovered
            }
            Err(e) => HistoryRead::Unavailable(format!(
                "Failed to parse {} ({}) and back it up: {}",
                path.display(),
                parse_error,
                e
            )),
        }
    }

    /// Load sessions from file
    async fn load_sessions_from_file(&self) -> AppResult<()> {
        match self.read_history_file::<Vec<Session>>(&self.sessions_file()) {
            HistoryRead::Missing | HistoryRead::Recovered => Ok(()),
            HistoryRead::Loaded(loaded) => {
                *self.sessions.write().await = loaded;
                Ok(())
            }
            HistoryRead::Unavailable(message) => {
                self.sessions_write_blocked.store(true, Ordering::SeqCst);
                Err(AppError::DatabaseError(message))
            }
        }
    }

    /// Load achievements from file
    async fn load_achievements_from_file(&self) -> AppResult<()> {
        match self.read_history_file::<Vec<AchievementUnlock>>(&self.achievements_file()) {
            HistoryRead::Missing | HistoryRead::Recovered => Ok(()),
            HistoryRead::Loaded(loaded) => {
                *self.achievements.lock().await = loaded;
                Ok(())
            }
            HistoryRead::Unavailable(message) => {
                self.achievements_write_blocked
                    .store(true, Ordering::SeqCst);
                Err(AppError::DatabaseError(message))
            }
        }
    }

    fn is_completed_work(session: &Session) -> bool {
        matches!(session.session_type, SessionType::Work)
            && !session.is_skipped
            && session.duration > 0
    }

    fn is_completed_break(session: &Session) -> bool {
        matches!(session.session_type, SessionType::Break)
            && !session.is_skipped
            && session.duration > 0
    }

    fn session_seconds(session: &Session) -> i64 {
        if session.duration > 0 {
            return session.duration;
        }
        let diff = session.end_time - session.start_time;
        diff.num_seconds().max(0)
    }

    fn total_work_seconds(sessions: &[Session]) -> i64 {
        sessions
            .iter()
            .filter(|session| matches!(session.session_type, SessionType::Work))
            .map(Self::session_seconds)
            .sum()
    }

    fn total_break_seconds(sessions: &[Session], include_more_rest: bool) -> i64 {
        let mut total: i64 = sessions
            .iter()
            .filter(|session| matches!(session.session_type, SessionType::Break))
            .map(Self::session_seconds)
            .sum();

        if include_more_rest {
            total += Self::more_rest_gap_seconds(sessions);
        }

        total
    }

    fn more_rest_gap_seconds(sessions: &[Session]) -> i64 {
        if sessions.len() < 2 {
            return 0;
        }

        #[derive(Clone, Copy)]
        struct GapSlice {
            start_time: chrono::DateTime<Utc>,
            end_time: chrono::DateTime<Utc>,
            is_work: bool,
            is_power_interrupt_work: bool,
            is_power_interrupt_break: bool,
        }

        // Avoid deep-cloning every `Session` (heap `String` id and notes) just to sort by start_time.
        let mut ordered: Vec<GapSlice> = sessions
            .iter()
            .map(|session| {
                let note = session.notes.as_deref();
                GapSlice {
                    start_time: session.start_time,
                    end_time: session.end_time,
                    is_work: matches!(session.session_type, SessionType::Work),
                    is_power_interrupt_work: note == Some(POWER_INTERRUPT_WORK_NOTE),
                    is_power_interrupt_break: note == Some(POWER_INTERRUPT_BREAK_NOTE),
                }
            })
            .collect();
        ordered.sort_by_key(|slice| slice.start_time);

        let mut total = 0;
        for pair in ordered.windows(2) {
            let prev = pair[0];
            let next = pair[1];
            let gap_seconds = (next.start_time - prev.end_time).num_seconds();
            if gap_seconds <= 0 {
                continue;
            }
            let should_fill = (prev.is_work && next.is_work && !prev.is_power_interrupt_work)
                || prev.is_power_interrupt_break;
            if !should_fill {
                continue;
            }
            total += gap_seconds;
        }

        total
    }

    async fn persist_achievements(&self, achievements: &[AchievementUnlock]) -> AppResult<()> {
        if self.achievements_write_blocked.load(Ordering::SeqCst) {
            return Err(AppError::DatabaseError(
                "achievements.json could not be loaded; refusing to overwrite it".to_string(),
            ));
        }

        let json = serde_json::to_string_pretty(achievements).map_err(|e| {
            AppError::DatabaseError(format!("Failed to serialize achievements: {}", e))
        })?;

        let _guard = self.file_write_lock.lock().await;
        self.write_json_atomic(self.achievements_file(), &json)?;

        Ok(())
    }

    /// Apply `mutate` to the session cache and persist the result without
    /// deep-cloning the full `Vec<Session>` or building a multi-megabyte JSON
    /// string in memory.
    ///
    /// The file lock is held across mutation and persistence so concurrent
    /// writers reach disk in the same order they changed the cache.
    async fn mutate_sessions<F>(&self, mutate: F) -> AppResult<bool>
    where
        F: FnOnce(&mut Vec<Session>) -> bool,
    {
        self.wait_persisted_ready().await;
        let _guard = self.file_write_lock.lock().await;

        {
            let mut sessions = self.sessions.write().await;
            if !mutate(&mut sessions) {
                return Ok(false);
            }
        }

        if self.sessions_write_blocked.load(Ordering::SeqCst) {
            return Err(AppError::DatabaseError(
                "sessions.json could not be loaded; refusing to overwrite it".to_string(),
            ));
        }

        let sessions = self.sessions.read().await;
        self.write_json_atomic_stream(self.sessions_file(), &*sessions, false)?;

        Ok(true)
    }

    async fn unlock_achievement(&self, id: &str) -> AppResult<Option<AchievementUnlock>> {
        let mut achievements = self.achievements_lock().await;
        if achievements.iter().any(|item| item.id == id) {
            return Ok(None);
        }

        let unlock = AchievementUnlock {
            id: id.to_string(),
            unlocked_at: Utc::now(),
        };
        achievements.push(unlock.clone());
        self.persist_achievements(&achievements).await?;

        let _ = self.app.emit("achievement-unlocked", unlock.clone());

        Ok(Some(unlock))
    }

    async fn unlock_for_session(&self, session: &Session) -> AppResult<()> {
        if Self::is_completed_work(session) {
            let _ = self.unlock_achievement(ACHIEVEMENT_FIRST_WORK).await?;
        }
        if Self::is_completed_break(session) {
            let _ = self.unlock_achievement(ACHIEVEMENT_FIRST_BREAK).await?;
        }
        Ok(())
    }

    async fn unlock_duration_achievements_from_totals(
        &self,
        total_work_seconds: i64,
        total_break_seconds: i64,
    ) -> AppResult<()> {
        for hours in work_hour_thresholds(total_work_seconds) {
            let threshold_seconds = hours * SECONDS_PER_HOUR;
            if total_work_seconds >= threshold_seconds {
                let id = format!("work_{}_hours", hours);
                let _ = self.unlock_achievement(&id).await?;
            }
        }

        for hours in break_hour_thresholds(total_break_seconds) {
            let threshold_seconds = hours * SECONDS_PER_HOUR;
            if total_break_seconds >= threshold_seconds {
                let id = format!("break_{}_hours", hours);
                let _ = self.unlock_achievement(&id).await?;
            }
        }

        Ok(())
    }

    async fn compute_duration_totals(&self, more_rest_enabled: bool) -> (i64, i64) {
        let sessions = self.sessions_read().await;
        let total_work = Self::total_work_seconds(&sessions);
        let total_break = Self::total_break_seconds(&sessions, more_rest_enabled);
        (total_work, total_break)
    }

    async fn reconcile_achievements(&self) -> AppResult<()> {
        let settings_snapshot = {
            let settings = self.settings.lock().await;
            settings.clone()
        };
        let (has_completed_work, has_completed_break, total_work_seconds, total_break_seconds) = {
            let sessions = self.sessions_read().await;
            (
                sessions.iter().any(Self::is_completed_work),
                sessions.iter().any(Self::is_completed_break),
                Self::total_work_seconds(&sessions),
                Self::total_break_seconds(&sessions, settings_snapshot.more_rest_enabled),
            )
        };

        if settings_snapshot.autostart {
            let _ = self
                .unlock_achievement(ACHIEVEMENT_ENABLE_AUTOSTART)
                .await?;
        }

        if has_completed_work {
            let _ = self.unlock_achievement(ACHIEVEMENT_FIRST_WORK).await?;
        }

        if has_completed_break {
            let _ = self.unlock_achievement(ACHIEVEMENT_FIRST_BREAK).await?;
        }

        self.unlock_duration_achievements_from_totals(total_work_seconds, total_break_seconds)
            .await?;

        Ok(())
    }

    async fn analytics_disabled(&self) -> bool {
        let settings = self.settings.lock().await;
        settings.disable_analytics
    }

    async fn remove_session_by_id(&self, session_id: &str) -> AppResult<()> {
        self.mutate_sessions(|sessions| {
            let original_len = sessions.len();
            sessions.retain(|session| session.id != session_id);
            sessions.len() != original_len
        })
        .await?;
        Ok(())
    }

    pub async fn get_achievements(&self) -> AppResult<Vec<AchievementUnlock>> {
        let achievements = self.achievements_lock().await;
        Ok(achievements.clone())
    }

    pub async fn get_sessions(&self) -> AppResult<Vec<Session>> {
        let sessions = self.sessions_read().await;
        Ok(sessions.clone())
    }

    pub async fn replace_sessions(&self, sessions: Vec<Session>) -> AppResult<()> {
        self.mutate_sessions(move |stored| {
            *stored = sessions;
            true
        })
        .await?;

        Ok(())
    }

    pub async fn replace_achievements(
        &self,
        achievements: Vec<AchievementUnlock>,
    ) -> AppResult<()> {
        {
            let mut stored = self.achievements_lock().await;
            *stored = achievements.clone();
        }

        self.persist_achievements(&achievements).await?;

        Ok(())
    }

    /// Save settings to database
    /// 同步写入内存缓存与 `settings.json`。
    pub async fn save_settings(&self, settings: &Settings) -> AppResult<()> {
        let normalized = self.persist_settings(settings).await?;

        if normalized.autostart {
            let _ = self
                .unlock_achievement(ACHIEVEMENT_ENABLE_AUTOSTART)
                .await?;
        }

        let (total_work_seconds, total_break_seconds) = self
            .compute_duration_totals(normalized.more_rest_enabled)
            .await;
        self.unlock_duration_achievements_from_totals(total_work_seconds, total_break_seconds)
            .await?;

        Ok(())
    }

    /// Current in-memory settings without normalization or persistence.
    pub async fn settings_snapshot(&self) -> Settings {
        self.settings.lock().await.clone()
    }

    /// 保存设置但不触发成就更新（用于导入场景）。
    pub async fn save_settings_without_achievements(&self, settings: &Settings) -> AppResult<()> {
        let _ = self.persist_settings(settings).await?;
        Ok(())
    }

    async fn persist_settings(&self, settings: &Settings) -> AppResult<Settings> {
        let mut normalized = settings.clone();
        normalized.minimize_to_tray = true;
        normalized.close_to_tray = true;
        if !normalized.autostart && normalized.silent_autostart {
            normalized.silent_autostart = false;
        }
        #[cfg(not(target_os = "windows"))]
        {
            normalized.auto_silent_update_enabled = false;
        }
        #[cfg(not(target_os = "macos"))]
        {
            normalized.macos_menu_bar_only = false;
        }

        // Update in-memory settings
        {
            let mut stored_settings = self.settings.lock().await;
            *stored_settings = normalized.clone();
        }

        // Persist to file
        let json = serde_json::to_string_pretty(&normalized)
            .map_err(|e| AppError::DatabaseError(format!("Failed to serialize settings: {}", e)))?;

        {
            let _guard = self.file_write_lock.lock().await;
            self.write_json_atomic(self.settings_file(), &json)?;
        }

        // Ensure rest music directory exists when settings change
        if !normalized.rest_music_directory.trim().is_empty() {
            let target = PathBuf::from(&normalized.rest_music_directory);
            if let Err(e) = fs::create_dir_all(&target) {
                return Err(AppError::DatabaseError(format!(
                    "Failed to create rest music directory: {}",
                    e
                )));
            }
        }

        Ok(normalized)
    }

    /// Load settings from database
    /// 返回内存中的设置快照。
    pub async fn load_settings(&self) -> AppResult<Settings> {
        let (snapshot, needs_persist) = {
            let mut settings = self.settings.lock().await;

            let mut persist_flag = false;
            if !settings.minimize_to_tray {
                settings.minimize_to_tray = true;
                persist_flag = true;
            }
            if !settings.close_to_tray {
                settings.close_to_tray = true;
                persist_flag = true;
            }
            if settings.rest_music_directory.trim().is_empty() {
                settings.rest_music_directory = rest_music_directory_default();
                persist_flag = true;
            }
            if settings.silent_autostart && !settings.autostart {
                settings.silent_autostart = false;
                persist_flag = true;
            }
            #[cfg(not(target_os = "windows"))]
            if settings.auto_silent_update_enabled {
                settings.auto_silent_update_enabled = false;
                persist_flag = true;
            }
            if settings.work_segments.is_empty() {
                settings.work_segments = default_work_segments();
                settings.segmented_work_enabled = false;
                persist_flag = true;
            }

            let dir = PathBuf::from(&settings.rest_music_directory);
            if !dir.exists() {
                if let Err(e) = fs::create_dir_all(&dir) {
                    return Err(AppError::DatabaseError(format!(
                        "Failed to create rest music directory: {}",
                        e
                    )));
                }
                persist_flag = true;
            }

            (settings.clone(), persist_flag)
        };

        // Only write settings here: `save_settings` also refreshes achievements,
        // which waits for session history. Startup calls this before history
        // loading is spawned, so going through it would deadlock the first
        // launch. Achievements are reconciled once history is ready.
        if needs_persist {
            self.persist_settings(&snapshot).await?;
        }

        Ok(snapshot)
    }

    /// Insert or update a session by `id`.
    /// 如果已存在相同 `id` 的会话，则更新其字段；否则追加。
    pub async fn save_or_update_session(&self, session: &Session) -> AppResult<()> {
        if self.analytics_disabled().await {
            self.remove_session_by_id(&session.id).await?;
            return Ok(());
        }

        let _ = self
            .mutate_sessions(|sessions| {
                if let Some(existing) = sessions.iter_mut().find(|s| s.id == session.id) {
                    if !(existing.duration > 0 && session.duration == 0) {
                        *existing = session.clone();
                    }
                } else {
                    sessions.push(session.clone());
                }
                true
            })
            .await?;

        let more_rest_enabled = {
            let settings = self.settings.lock().await;
            settings.more_rest_enabled
        };

        // Notify frontend listeners for real-time updates
        let _ = self.app.emit("session-upserted", session.clone());

        self.unlock_for_session(session).await?;
        let (total_work_seconds, total_break_seconds) =
            self.compute_duration_totals(more_rest_enabled).await;
        self.unlock_duration_achievements_from_totals(total_work_seconds, total_break_seconds)
            .await?;

        Ok(())
    }

    /// Clear all session records and persist empty sessions.json
    pub async fn clear_sessions(&self) -> AppResult<()> {
        self.mutate_sessions(|sessions| {
            sessions.clear();
            true
        })
        .await?;

        Ok(())
    }

    /// Get analytics data for a date range
    /// 按时间区间筛选会话，计算统计指标。
    pub async fn get_analytics(&self, query: &AnalyticsQuery) -> AppResult<AnalyticsData> {
        if self.analytics_disabled().await {
            return Ok(AnalyticsData {
                total_work_seconds: 0,
                total_break_seconds: 0,
                break_count: 0,
                completed_breaks: 0,
                skipped_breaks: 0,
                sessions: Vec::new(),
            });
        }

        let filtered: Vec<Session> = {
            let sessions = self.sessions_read().await;

            // Filter sessions by overlap with date range [start_date, end_date]
            // 选择与区间有任意重叠的会话（而非仅按开始时间落在区间内）
            sessions
                .iter()
                .filter(|s| s.end_time >= query.start_date && s.start_time <= query.end_date)
                .cloned()
                .collect()
        };

        let overlap_seconds = |session: &Session| {
            effective_overlap_seconds(session, query.start_date, query.end_date)
        };

        // Calculate statistics using only the portion that overlaps the requested range.
        let total_work_seconds: i64 = filtered
            .iter()
            .filter(|s| matches!(s.session_type, SessionType::Work))
            .map(overlap_seconds)
            .sum();

        let total_break_seconds: i64 = filtered
            .iter()
            .filter(|s| matches!(s.session_type, SessionType::Break) && !s.is_skipped)
            .map(overlap_seconds)
            .sum();

        // A zero-duration, non-skipped break is the placeholder written when a
        // break starts (or left behind by a crash). It is neither completed
        // nor skipped yet, so it stays out of the counts.
        let completed_breaks = filtered
            .iter()
            .filter(|s| Self::is_completed_break(s))
            .count();

        let skipped_breaks = filtered
            .iter()
            .filter(|s| matches!(s.session_type, SessionType::Break) && s.is_skipped)
            .count();

        let break_count = completed_breaks + skipped_breaks;

        Ok(AnalyticsData {
            total_work_seconds,
            total_break_seconds,
            break_count,
            completed_breaks,
            skipped_breaks,
            sessions: filtered,
        })
    }

    /// Get sessions time bounds
    /// 获取会话数据的时间范围（最早开始/最晚结束）。
    pub async fn get_sessions_bounds(&self) -> AppResult<SessionsBounds> {
        if self.analytics_disabled().await {
            return Ok(SessionsBounds {
                earliest_start: None,
                latest_end: None,
            });
        }

        let sessions = self.sessions_read().await;
        let earliest_start = sessions.iter().map(|s| s.start_time).min();
        let latest_end = sessions.iter().map(|s| s.end_time).max();
        Ok(SessionsBounds {
            earliest_start,
            latest_end,
        })
    }
}

#[cfg(test)]
mod tests {
    use super::{effective_overlap_seconds, mark_persisted_ready};
    use crate::models::{Session, SessionType};
    use chrono::{Duration, TimeZone, Utc};
    use tokio::sync::watch;

    fn session(start_minute: i64, span_minutes: i64, duration_minutes: i64) -> Session {
        let base = Utc.with_ymd_and_hms(2026, 1, 1, 0, 0, 0).unwrap();
        let start = base + Duration::minutes(start_minute);
        Session {
            id: "s".to_string(),
            session_type: SessionType::Break,
            start_time: start,
            end_time: start + Duration::minutes(span_minutes),
            duration: duration_minutes * 60,
            planned_duration: duration_minutes * 60,
            is_skipped: false,
            extended_seconds: 0,
            notes: None,
        }
    }

    #[test]
    fn overlap_without_pause_counts_wall_clock_time() {
        let s = session(0, 20, 20);
        let base = s.start_time;
        assert_eq!(
            effective_overlap_seconds(&s, base + Duration::minutes(10), base + Duration::hours(1)),
            10 * 60
        );
    }

    #[test]
    fn overlap_excludes_paused_time_proportionally() {
        // 35 minutes on the clock, 5 of them active.
        let s = session(0, 35, 5);
        let base = s.start_time;
        assert_eq!(
            effective_overlap_seconds(&s, base, base + Duration::hours(1)),
            5 * 60
        );
    }

    #[test]
    fn placeholder_session_has_no_overlap() {
        let s = session(0, 0, 0);
        let base = s.start_time;
        assert_eq!(
            effective_overlap_seconds(&s, base - Duration::hours(1), base + Duration::hours(1)),
            0
        );
    }

    #[test]
    fn persisted_ready_is_visible_to_late_subscribers() {
        let (sender, receiver) = watch::channel(false);
        drop(receiver);

        mark_persisted_ready(&sender);

        let late_subscriber = sender.subscribe();
        assert!(*late_subscriber.borrow());
    }

    #[test]
    fn more_rest_gap_seconds_sorts_without_cloning_sessions() {
        use super::{DatabaseService, POWER_INTERRUPT_BREAK_NOTE, POWER_INTERRUPT_WORK_NOTE};
        let base = Utc.with_ymd_and_hms(2026, 1, 1, 9, 0, 0).unwrap();
        let make =
            |id: &str, kind: SessionType, start_min: i64, end_min: i64, notes: Option<&str>| {
                Session {
                    id: id.to_string(),
                    session_type: kind,
                    start_time: base + Duration::minutes(start_min),
                    end_time: base + Duration::minutes(end_min),
                    duration: (end_min - start_min) * 60,
                    planned_duration: (end_min - start_min) * 60,
                    is_skipped: false,
                    extended_seconds: 0,
                    notes: notes.map(|n| n.to_string()),
                }
            };

        // Intentionally unsorted input
        let sessions = vec![
            make(
                "3",
                SessionType::Work,
                50,
                70,
                Some(POWER_INTERRUPT_WORK_NOTE),
            ),
            make("1", SessionType::Work, 0, 20, None),
            make("4", SessionType::Work, 80, 100, None),
            make(
                "2",
                SessionType::Work,
                30,
                40,
                Some(POWER_INTERRUPT_BREAK_NOTE),
            ),
        ];

        // 1 -> 2: work->work (10m gap counted)
        // 2 -> 3: power-interrupt-break note (10m gap counted)
        // 3 -> 4: power-interrupt-work note (10m gap NOT counted)
        assert_eq!(DatabaseService::more_rest_gap_seconds(&sessions), 20 * 60);
    }
}
