use crate::models::{Session, SessionType, TimerInfo, TimerPhase, TimerState, WorkSegment};
use crate::services::DatabaseService;
use crate::utils::AppResult;
use chrono::{Duration as ChronoDuration, Local, TimeZone, Utc};
use std::sync::{Arc, Mutex};
use tauri::{AppHandle, Emitter, Manager};
use tokio::time::{self, Duration as TokioDuration, MissedTickBehavior};
use uuid::Uuid;

const POWER_INTERRUPT_BREAK_NOTE: &str = "power-interrupt-break";
const POWER_INTERRUPT_WORK_NOTE: &str = "power-interrupt-work";

/// Timer service for managing work/break cycles.
/// 负责管理工作/休息阶段状态与事件广播。
pub struct TimerService {
    state: Arc<Mutex<TimerServiceState>>,
    app: AppHandle,
    db: Arc<DatabaseService>, // database handle for persisting sessions
}

struct TimerServiceState {
    phase: TimerPhase,
    state: TimerState,
    remaining_seconds: u32,
    total_seconds: u32,
    work_duration: u32,  // in minutes (from settings)
    break_duration: u32, // in minutes (from settings)
    base_work_duration: u32,
    base_break_duration: u32,
    flow_mode: bool,
    enable_force_break: bool,
    segmented_enabled: bool,
    segments: Vec<WorkSegment>,
    segment_index: usize,
    segment_iteration: u32,
    phase_end_time: Option<chrono::DateTime<Utc>>,
    current_session_id: Option<String>,
    current_session_start: Option<chrono::DateTime<Utc>>,
    /// When the current pause began; `None` while running.
    paused_at: Option<chrono::DateTime<Utc>>,
    /// Paused time already accumulated in the current session.
    paused_seconds: i64,
    auto_cycle: bool, // Auto cycle between work and break
    // When set, automatically skip breaks until this time
    suppress_breaks_until: Option<chrono::DateTime<Utc>>,
    paused_due_to_display_off: bool,
    paused_due_to_system_suspend: bool,
    last_power_restart_at: Option<chrono::DateTime<Utc>>,
    pending_power_restart: bool,
    /// Tracks which `next_break_time` already woke hidden windows for the 1-minute pre-break notification.
    pre_break_wake_notified_for: Option<chrono::DateTime<Utc>>,
}

const PRE_BREAK_NOTIFICATION_WINDOW_SECS: i64 = 60;
const PRE_BREAK_NOTIFICATION_MIN_SECS: i64 = 5;

/// Determines whether a regular background tick should wake hidden windows so the
/// main window can fire the 1-minute pre-break notification on time even while
/// regular per-second IPC updates are suppressed for hidden windows.
fn should_wake_hidden_for_pre_break(
    phase: &TimerPhase,
    state: &TimerState,
    flow_mode: bool,
    now: chrono::DateTime<Utc>,
    next_break_time: Option<chrono::DateTime<Utc>>,
    last_notified_for: Option<chrono::DateTime<Utc>>,
) -> Option<chrono::DateTime<Utc>> {
    if flow_mode || *phase != TimerPhase::Work || *state != TimerState::Running {
        return None;
    }

    let target = next_break_time?;
    if last_notified_for == Some(target) {
        return None;
    }

    let seconds_until_break = (target - now).num_seconds();
    if seconds_until_break > PRE_BREAK_NOTIFICATION_MIN_SECS
        && seconds_until_break <= PRE_BREAK_NOTIFICATION_WINDOW_SECS
    {
        Some(target)
    } else {
        None
    }
}

pub struct TimerServiceConfig {
    pub work_duration: u32,
    pub break_duration: u32,
    pub flow_mode: bool,
    pub enable_force_break: bool,
    pub segmented_enabled: bool,
    pub segments: Vec<WorkSegment>,
}

/// Active (non-paused) seconds between `start` and `end`.
fn active_session_seconds(
    start: chrono::DateTime<Utc>,
    end: chrono::DateTime<Utc>,
    paused_seconds: i64,
) -> i64 {
    ((end - start).num_seconds() - paused_seconds.max(0)).max(0)
}

impl TimerServiceState {
    fn reset_pause_tracking(&mut self) {
        self.paused_at = None;
        self.paused_seconds = 0;
    }

    /// Total paused seconds of the current session as of `now`, including an
    /// ongoing pause.
    fn paused_seconds_at(&self, now: chrono::DateTime<Utc>) -> i64 {
        let ongoing = self
            .paused_at
            .map(|since| (now - since).num_seconds().max(0))
            .unwrap_or(0);
        self.paused_seconds + ongoing
    }

    fn has_segments(&self) -> bool {
        self.segmented_enabled && !self.segments.is_empty()
    }

    fn apply_current_segment(&mut self) {
        if self.has_segments() {
            let idx = self
                .segment_index
                .min(self.segments.len().saturating_sub(1));
            if let Some(segment) = self.segments.get(idx) {
                self.work_duration = segment.work_minutes.max(1);
                self.break_duration = segment.break_minutes.max(1);
                return;
            }
        }
        self.work_duration = self.base_work_duration.max(1);
        self.break_duration = self.base_break_duration.max(1);
    }

    fn reset_segment_progress(&mut self) {
        self.segment_index = 0;
        self.segment_iteration = 0;
        self.apply_current_segment();
    }

    fn advance_segment_cycle(&mut self) {
        if !self.has_segments() {
            self.segment_index = 0;
            self.segment_iteration = 0;
            self.apply_current_segment();
            return;
        }

        let len = self.segments.len();
        if len == 0 {
            self.segment_index = 0;
            self.segment_iteration = 0;
            self.apply_current_segment();
            return;
        }

        let idx = self.segment_index.min(len - 1);
        let repeat = self.segments[idx].repeat.max(1);

        if self.segment_iteration + 1 < repeat {
            self.segment_iteration += 1;
        } else {
            self.segment_iteration = 0;
            self.segment_index = (idx + 1) % len;
        }

        self.apply_current_segment();
    }

    fn normalized_segment_index(&self, index: usize) -> usize {
        if self.segments.is_empty() {
            0
        } else {
            index.min(self.segments.len() - 1)
        }
    }

    fn cycle_work_minutes(&self, index: usize) -> u32 {
        if self.has_segments() && !self.segments.is_empty() {
            let idx = self.normalized_segment_index(index);
            self.segments
                .get(idx)
                .map(|seg| seg.work_minutes.max(1))
                .unwrap_or(self.base_work_duration.max(1))
        } else {
            self.base_work_duration.max(1)
        }
    }

    fn cycle_break_minutes(&self, index: usize) -> u32 {
        if self.has_segments() && !self.segments.is_empty() {
            let idx = self.normalized_segment_index(index);
            self.segments
                .get(idx)
                .map(|seg| seg.break_minutes.max(1))
                .unwrap_or(self.base_break_duration.max(1))
        } else {
            self.base_break_duration.max(1)
        }
    }

    fn next_cycle_position(&self, index: usize, iteration: u32) -> (usize, u32) {
        if !self.has_segments() || self.segments.is_empty() {
            return (0, 0);
        }
        let idx = self.normalized_segment_index(index);
        let repeat = self.segments[idx].repeat.max(1);
        if iteration + 1 < repeat {
            (idx, iteration + 1)
        } else {
            ((idx + 1) % self.segments.len(), 0)
        }
    }
}
impl TimerService {
    fn sanitize_segments(segments: Vec<WorkSegment>) -> Vec<WorkSegment> {
        segments
            .into_iter()
            .map(|mut segment| {
                if segment.work_minutes == 0 {
                    segment.work_minutes = 1;
                }
                if segment.work_minutes > 120 {
                    segment.work_minutes = 120;
                }
                if segment.break_minutes == 0 {
                    segment.break_minutes = 1;
                }
                if segment.break_minutes > 120 {
                    segment.break_minutes = 120;
                }
                if segment.repeat == 0 {
                    segment.repeat = 1;
                } else if segment.repeat > 12 {
                    segment.repeat = 12;
                }
                segment
            })
            .filter(|seg| seg.work_minutes > 0 && seg.break_minutes > 0)
            .collect()
    }

    fn advance_segment_if_needed(&self, segmented_active: bool) {
        if !segmented_active {
            return;
        }
        let mut state = self.state.lock().unwrap();
        state.advance_segment_cycle();
    }

    /// Create a new timer service
    /// 初始化服务，记录工作/休息时长并保留 AppHandle。
    pub fn new(app: AppHandle, db: Arc<DatabaseService>, config: TimerServiceConfig) -> Arc<Self> {
        let sanitized_segments = Self::sanitize_segments(config.segments);
        let mut state = TimerServiceState {
            phase: TimerPhase::Idle,
            state: TimerState::Stopped,
            remaining_seconds: 0,
            total_seconds: 0,
            work_duration: config.work_duration,
            break_duration: config.break_duration,
            base_work_duration: config.work_duration,
            base_break_duration: config.break_duration,
            flow_mode: config.flow_mode,
            enable_force_break: config.enable_force_break,
            segmented_enabled: config.segmented_enabled && !sanitized_segments.is_empty(),
            segments: sanitized_segments,
            segment_index: 0,
            segment_iteration: 0,
            phase_end_time: None,
            current_session_id: None,
            current_session_start: None,
            paused_at: None,
            paused_seconds: 0,
            auto_cycle: true, // Enable auto cycle by default
            suppress_breaks_until: None,
            paused_due_to_display_off: false,
            paused_due_to_system_suspend: false,
            last_power_restart_at: None,
            pending_power_restart: false,
            pre_break_wake_notified_for: None,
        };
        state.reset_segment_progress();

        Arc::new(Self {
            state: Arc::new(Mutex::new(state)),
            app,
            db,
        })
    }

    /// Start work session
    /// 切换到工作阶段并重置计时。
    pub fn start_work(&self) -> AppResult<()> {
        let mut state = self.state.lock().unwrap();
        state.apply_current_segment();
        state.phase = TimerPhase::Work;
        state.state = TimerState::Running;
        let work_seconds = state.work_duration * 60;
        state.total_seconds = work_seconds;
        state.remaining_seconds = work_seconds;
        let start_time = Utc::now();
        state.phase_end_time = Some(start_time + ChronoDuration::seconds(work_seconds as i64));
        state.current_session_id = Some(Uuid::new_v4().to_string());
        state.current_session_start = Some(start_time);
        state.reset_pause_tracking();
        state.paused_due_to_display_off = false;
        state.paused_due_to_system_suspend = false;
        state.pre_break_wake_notified_for = None;
        drop(state);

        self.persist_session_start();
        self.emit_timer_update();
        Ok(())
    }

    /// Start break session
    /// 切换到休息阶段并重置计时。
    pub fn start_break(&self) -> AppResult<()> {
        let mut state = self.state.lock().unwrap();
        state.apply_current_segment();
        state.phase = TimerPhase::Break;
        state.state = TimerState::Running;
        let break_seconds = state.break_duration * 60;
        state.total_seconds = break_seconds;
        state.remaining_seconds = break_seconds;
        let start_time = Utc::now();
        state.phase_end_time = Some(start_time + ChronoDuration::seconds(break_seconds as i64));
        state.current_session_id = Some(Uuid::new_v4().to_string());
        state.current_session_start = Some(start_time);
        state.reset_pause_tracking();
        state.paused_due_to_display_off = false;
        state.paused_due_to_system_suspend = false;
        state.pre_break_wake_notified_for = None;
        drop(state);

        self.persist_session_start();
        self.emit_timer_update();
        Ok(())
    }

    /// Pause timer
    /// 将计时器状态标记为暂停，不再递减剩余时间。
    pub fn pause(&self) -> AppResult<()> {
        let mut state = self.state.lock().unwrap();
        if state.state == TimerState::Running {
            state.state = TimerState::Paused;
            state.paused_at = Some(Utc::now());
            Self::update_remaining_seconds(&mut state);
            state.phase_end_time = None;
            drop(state);
            self.emit_timer_update();
        }
        Ok(())
    }

    /// Resume timer
    /// 恢复暂停的计时并重置最后一次 tick 时间。
    pub fn resume(&self) -> AppResult<()> {
        let mut state = self.state.lock().unwrap();
        if state.state == TimerState::Paused {
            state.state = TimerState::Running;
            let start = Utc::now();
            state.paused_seconds = state.paused_seconds_at(start);
            state.paused_at = None;
            if state.remaining_seconds > 0 {
                state.phase_end_time =
                    Some(start + ChronoDuration::seconds(state.remaining_seconds as i64));
            } else {
                state.phase_end_time = Some(start);
            }
            state.paused_due_to_display_off = false;
            state.paused_due_to_system_suspend = false;
            drop(state);
            self.emit_timer_update();
        }
        Ok(())
    }

    /// Skip current phase
    /// 终止当前阶段并生成会话记录，返回给上层持久化。
    /// Returns (Session, should_show_break_reminder)
    pub fn skip(&self) -> AppResult<Option<(Session, bool)>> {
        println!("TimerService: skip called");
        let (previous_phase, session, segmented_active) = {
            let state = self.state.lock().unwrap();
            if state.phase == TimerPhase::Idle {
                println!("TimerService: skip ignored (Idle)");
                return Ok(None);
            }
            if state.phase == TimerPhase::Break && state.enable_force_break {
                println!("TimerService: skip ignored (force break active)");
                return Ok(None);
            }
            (
                state.phase.clone(),
                self.create_session_record(&state, true, None),
                state.has_segments(),
            )
        };

        // println!("TimerService: skip - stopping current timer");
        self.stop()?;

        let should_show_reminder = match previous_phase {
            TimerPhase::Work => {
                // println!("TimerService: skip - switching to break");
                // Skipping work should immediately begin the break phase
                self.start_break()?;
                // Fix: Do NOT return true here. The `start_break` inside `tick` handles the emission.
                // But `skip` is manual.
                // If I return true, the command emits it.
                // If I return false, no one emits it.
                // So returning true is correct for the command.
                true
            }
            TimerPhase::Break => {
                println!("TimerService: skip - switching to work");
                // Skipping break returns to the next work session
                self.advance_segment_if_needed(segmented_active);
                self.start_work()?;
                false
            }
            TimerPhase::Idle => false,
        };

        println!("TimerService: skip completed");
        Ok(Some((session, should_show_reminder)))
    }

    /// Extend current phase by minutes
    /// 延长当前阶段剩余时长，并通知前端刷新进度。
    pub fn extend(&self, minutes: u32) -> AppResult<()> {
        let mut state = self.state.lock().unwrap();
        let additional_seconds = minutes.max(1) * 60;
        state.remaining_seconds += additional_seconds;
        state.total_seconds += additional_seconds;
        if let Some(end_time) = state.phase_end_time {
            state.phase_end_time =
                Some(end_time + ChronoDuration::seconds(additional_seconds as i64));
        }
        drop(state);
        self.emit_timer_update();
        Ok(())
    }

    /// Stop timer
    /// 回到 Idle 状态，清空当前会话。
    pub fn stop(&self) -> AppResult<()> {
        let mut state = self.state.lock().unwrap();
        state.phase = TimerPhase::Idle;
        state.state = TimerState::Stopped;
        state.remaining_seconds = 0;
        state.total_seconds = 0;
        state.phase_end_time = None;
        state.current_session_id = None;
        state.current_session_start = None;
        state.reset_pause_tracking();
        state.paused_due_to_display_off = false;
        state.paused_due_to_system_suspend = false;
        state.pre_break_wake_notified_for = None;
        drop(state);
        self.emit_timer_update();
        Ok(())
    }

    /// Tick timer (call every second)
    /// 定时器后台循环调用，每秒递减并在阶段结束时自动轮换。
    pub fn tick(&self) -> AppResult<Option<Session>> {
        let mut state = self.state.lock().unwrap();

        if state.state != TimerState::Running {
            return Ok(None);
        }

        let now = Utc::now();
        let mut timer_finished = false;
        let next_phase = state.phase.clone();
        let mut session = None;

        if let Some(end_time) = state.phase_end_time {
            if now >= end_time {
                state.remaining_seconds = 0;
                timer_finished = true;
                session = Some(self.create_session_record(&state, false, None));
                state.phase_end_time = None;
            } else {
                let diff = (end_time - now).num_seconds();
                state.remaining_seconds = diff.max(0) as u32;
            }
        }

        let flow_mode = state.flow_mode;
        let segmented_active = state.has_segments();
        let should_auto_cycle = timer_finished && state.auto_cycle;
        // Evaluate whether break suppression is active; clear if expired
        let suppress_breaks_active = if let Some(until) = state.suppress_breaks_until {
            if now < until {
                true
            } else {
                // Clear expired suppression
                state.suppress_breaks_until = None;
                false
            }
        } else {
            false
        };

        let should_wake_hidden = if timer_finished {
            false
        } else {
            let next_break_time = if flow_mode {
                None
            } else {
                Self::compute_next_break_time_from_state(&state)
            };
            if let Some(target) = should_wake_hidden_for_pre_break(
                &state.phase,
                &state.state,
                flow_mode,
                now,
                next_break_time,
                state.pre_break_wake_notified_for,
            ) {
                state.pre_break_wake_notified_for = Some(target);
                true
            } else {
                false
            }
        };
        drop(state);

        let mut phase_transitioned = false;
        if timer_finished {
            println!(
                "TimerService: timer finished, auto_cycle={}",
                should_auto_cycle
            );
            if let Some(s) = session.clone() {
                self.persist_session_finish(s);
            }

            // Auto-cycle to next phase
            if should_auto_cycle {
                match next_phase {
                    TimerPhase::Work => {
                        // Work finished
                        if suppress_breaks_active || flow_mode {
                            println!("TimerService: Auto-cycling to work (suppressed/flow)");
                            self.advance_segment_if_needed(segmented_active);
                            // Skip break: immediately start another work session
                            self.start_work()?;
                            phase_transitioned = true;
                        } else {
                            println!("TimerService: Auto-cycling to break");
                            // Start break and show reminder
                            self.start_break()?;
                            self.show_break_reminder();
                            phase_transitioned = true;
                        }
                    }
                    TimerPhase::Break => {
                        println!("TimerService: Auto-cycling to work");
                        // Break finished, start work
                        self.advance_segment_if_needed(segmented_active);
                        self.start_work()?;
                        phase_transitioned = true;
                    }
                    TimerPhase::Idle => {}
                }
            }
        }

        if phase_transitioned {
            // `start_work` / `start_break` already emitted the full timer update.
        } else if timer_finished || should_wake_hidden {
            self.emit_timer_update();
        } else {
            self.emit_timer_update_to_visible_windows();
        }
        Ok(session)
    }

    /// Restart work session after a power-related resume event.
    fn restart_work_for_power_event(&self) -> AppResult<()> {
        const POWER_RESTART_DEBOUNCE_SECONDS: i64 = 3;
        let should_restart = {
            let mut state = self.state.lock().unwrap();
            let now = Utc::now();
            if !state.pending_power_restart {
                return Ok(());
            }
            let should_restart = match state.last_power_restart_at {
                Some(last) => (now - last).num_seconds().abs() >= POWER_RESTART_DEBOUNCE_SECONDS,
                None => true,
            };
            if should_restart {
                state.last_power_restart_at = Some(now);
                state.pending_power_restart = false;
            }
            should_restart
        };

        if !should_restart {
            return Ok(());
        }

        self.start_work()?;
        Ok(())
    }

    fn interrupt_for_power_event(&self) -> AppResult<()> {
        let session = {
            let mut state = self.state.lock().unwrap();
            if state.phase == TimerPhase::Idle {
                return Ok(());
            }
            state.pending_power_restart = true;
            let note = match state.phase {
                TimerPhase::Break => POWER_INTERRUPT_BREAK_NOTE,
                TimerPhase::Work => POWER_INTERRUPT_WORK_NOTE,
                TimerPhase::Idle => POWER_INTERRUPT_WORK_NOTE,
            };
            self.create_session_record(&state, false, Some(note))
        };
        self.persist_session_finish(session);
        self.stop()?;
        Ok(())
    }

    /// React to system display power state changes.
    /// 当检测到显示器被熄灭/点亮时，自动暂停或重启工作计时。
    pub fn handle_display_power_state(&self, display_on: bool) -> AppResult<()> {
        if display_on {
            {
                let mut state = self.state.lock().unwrap();
                state.paused_due_to_display_off = false;
                state.paused_due_to_system_suspend = false;
            }
            self.restart_work_for_power_event()?;
        } else {
            self.interrupt_for_power_event()?;
        }

        Ok(())
    }

    /// Handle system suspend event (hibernate/sleep).
    /// 系统即将进入休眠/睡眠状态时调用，暂停计时器以防止时间漂移。
    pub fn handle_system_suspend(&self) -> AppResult<()> {
        self.interrupt_for_power_event()?;
        Ok(())
    }

    /// Handle system resume event (wake from hibernate/sleep).
    /// 系统从休眠/睡眠状态恢复时调用，重启工作计时。
    pub fn handle_system_resume(&self) -> AppResult<()> {
        {
            let mut state = self.state.lock().unwrap();
            state.paused_due_to_system_suspend = false;
            state.paused_due_to_display_off = false;
        }
        self.restart_work_for_power_event()?;
        Ok(())
    }

    /// Get current timer info
    pub fn get_info(&self) -> TimerInfo {
        let state = self.state.lock().unwrap();
        let next_break_time = Self::compute_next_break_time_from_state(&state);
        TimerInfo {
            phase: state.phase.clone(),
            state: state.state.clone(),
            remaining_seconds: state.remaining_seconds,
            total_seconds: state.total_seconds,
            next_transition_time: state.phase_end_time,
            next_break_time: if state.flow_mode {
                None
            } else {
                next_break_time
            },
        }
    }

    /// Finish the in-flight work session as completed so a manual phase change
    /// (e.g. "break now") does not leave its zero-duration placeholder behind.
    /// Returns `None` when no work session is running.
    pub fn finish_current_work_session(&self) -> Option<Session> {
        let state = self.state.lock().unwrap();
        if state.phase != TimerPhase::Work || state.current_session_id.is_none() {
            return None;
        }
        Some(self.create_session_record(&state, false, None))
    }

    /// Build a current in-flight session snapshot for graceful shutdown.
    pub fn current_session_snapshot(&self) -> Option<Session> {
        let state = self.state.lock().unwrap();
        if state.phase == TimerPhase::Idle {
            return None;
        }
        Some(self.create_session_record(&state, false, Some("app-quit")))
    }

    /// Update core timer configuration from settings.
    pub fn update_timer_configuration(
        &self,
        work_duration: u32,
        break_duration: u32,
        enable_force_break: bool,
        segmented_enabled: bool,
        segments: Vec<WorkSegment>,
    ) {
        let mut state = self.state.lock().unwrap();
        state.base_work_duration = work_duration.max(1);
        state.base_break_duration = break_duration.max(1);
        state.enable_force_break = enable_force_break;
        state.segments = Self::sanitize_segments(segments);
        state.segmented_enabled = segmented_enabled && !state.segments.is_empty();

        if !state.segmented_enabled {
            state.segment_index = 0;
            state.segment_iteration = 0;
        } else {
            if state.segment_index >= state.segments.len() {
                state.segment_index = 0;
                state.segment_iteration = 0;
            } else {
                let repeat = state.segments[state.segment_index].repeat.max(1);
                if state.segment_iteration >= repeat {
                    state.segment_iteration = 0;
                }
            }
        }

        state.apply_current_segment();
    }

    /// Update flow mode toggle based on settings.
    pub fn update_flow_mode(&self, enabled: bool) -> AppResult<()> {
        let mut state = self.state.lock().unwrap();
        if state.flow_mode == enabled {
            return Ok(());
        }
        state.flow_mode = enabled;
        let should_switch_to_work = enabled && matches!(state.phase, TimerPhase::Break);
        drop(state);

        if should_switch_to_work {
            if let Some((session, _)) = self.skip()? {
                self.persist_session_finish(session);
            }
        } else {
            self.emit_timer_update();
        }

        Ok(())
    }

    /// Do not take breaks for the specified number of hours from now.
    pub fn suppress_breaks_for_hours(&self, hours: i64) {
        let mut state = self.state.lock().unwrap();
        let until = Utc::now() + ChronoDuration::hours(hours.max(1));
        state.suppress_breaks_until = Some(until);
        drop(state);
        // 立即推送一次状态，确保前端的“下次休息时间”实时更新
        self.emit_timer_update();
    }

    /// Do not take breaks until tomorrow morning (08:00 local time).
    pub fn suppress_breaks_until_tomorrow_morning(&self) {
        // Compute tomorrow 08:00 in local time, convert to UTC
        let now_local = Local::now();
        let tomorrow_date = now_local.date_naive() + ChronoDuration::days(1);
        let morning = chrono::NaiveTime::from_hms_opt(8, 0, 0).unwrap();
        let naive_dt = chrono::NaiveDateTime::new(tomorrow_date, morning);
        let local_result = Local.from_local_datetime(&naive_dt);
        // Resolve ambiguous/invalid times by picking a valid candidate
        // Use a fallback of 24 hours from now if all resolution attempts fail
        let until_utc = local_result
            .single()
            .or_else(|| local_result.earliest())
            .or_else(|| local_result.latest())
            .map(|dt| dt.with_timezone(&Utc))
            .unwrap_or_else(|| Utc::now() + ChronoDuration::hours(24));
        let mut state = self.state.lock().unwrap();
        state.suppress_breaks_until = Some(until_utc);
        drop(state);
        // 立即推送一次状态，确保前端的"下次休息时间"实时更新
        self.emit_timer_update();
    }

    /// Create session record from current state
    fn create_session_record(
        &self,
        state: &TimerServiceState,
        is_skipped: bool,
        notes: Option<&str>,
    ) -> Session {
        let end_time = Utc::now();
        let start_time = state.current_session_start.unwrap_or(end_time);
        let actual_duration =
            active_session_seconds(start_time, end_time, state.paused_seconds_at(end_time));

        Session {
            id: state
                .current_session_id
                .clone()
                .unwrap_or_else(|| Uuid::new_v4().to_string()),
            session_type: match state.phase {
                TimerPhase::Work => SessionType::Work,
                TimerPhase::Break => SessionType::Break,
                TimerPhase::Idle => SessionType::Work,
            },
            start_time,
            end_time,
            duration: actual_duration,
            planned_duration: state.total_seconds as i64,
            is_skipped,
            extended_seconds: 0,
            notes: notes.map(|note| note.to_string()),
        }
    }

    /// Persist a zero-duration session record at phase start (for later updates).
    fn persist_session_start(&self) {
        let (id, session_type, start_time, planned_secs) = {
            let state = self.state.lock().unwrap();
            (
                state
                    .current_session_id
                    .clone()
                    .unwrap_or_else(|| Uuid::new_v4().to_string()),
                state.phase.clone(),
                state.current_session_start.unwrap_or_else(Utc::now),
                state.total_seconds as i64,
            )
        };

        // Build a placeholder session with zero duration; will be updated on finish/skip
        let session = Session {
            id,
            session_type: match session_type {
                TimerPhase::Work => SessionType::Work,
                TimerPhase::Break => SessionType::Break,
                TimerPhase::Idle => SessionType::Work,
            },
            start_time,
            end_time: start_time,
            duration: 0,
            planned_duration: planned_secs,
            is_skipped: false,
            extended_seconds: 0,
            notes: None,
        };

        let db = self.db.clone();
        tauri::async_runtime::spawn(async move {
            let _ = db.save_or_update_session(&session).await;
        });
    }

    /// Persist finished session (auto or skipped) updating the previously created record.
    fn persist_session_finish(&self, session: Session) {
        let db = self.db.clone();
        tauri::async_runtime::spawn(async move {
            let _ = db.save_or_update_session(&session).await;
        });
    }

    /// Emit timer update event to all windows (used on state/phase transitions).
    /// 将计时器状态推送给前端，驱动 UI 更新。
    fn emit_timer_update(&self) {
        let info = self.get_info();
        if let Err(e) = self.app.emit("timer-update", info) {
            eprintln!("Failed to emit timer-update: {}", e);
        }
    }

    /// Emit timer update event only to currently visible windows so hidden
    /// background WebViews do not receive per-second `evaluateJavaScript` IPC.
    fn emit_timer_update_to_visible_windows(&self) {
        let visible_labels: Vec<String> = self
            .app
            .webview_windows()
            .into_iter()
            .filter_map(|(label, window)| {
                if window.is_visible().unwrap_or(false) {
                    Some(label)
                } else {
                    None
                }
            })
            .collect();

        if visible_labels.is_empty() {
            return;
        }

        let info = self.get_info();
        for label in visible_labels {
            if let Err(e) = self.app.emit_to(&label, "timer-update", info.clone()) {
                eprintln!("Failed to emit timer-update to {}: {}", label, e);
            }
        }
    }

    /// Emit the latest timer state to a single window (e.g. when the main
    /// window is shown again after being hidden in the tray).
    pub fn emit_timer_update_to(&self, label: &str) {
        let info = self.get_info();
        if let Err(e) = self.app.emit_to(label, "timer-update", info) {
            eprintln!("Failed to emit timer-update to {}: {}", label, e);
        }
    }

    /// Show break reminder window
    /// 触发前端或主进程创建休息提醒窗口。
    fn show_break_reminder(&self) {
        if let Err(e) = self.app.emit("show-break-reminder", ()) {
            eprintln!("Failed to emit show-break-reminder: {}", e);
        }
    }

    /// Start background ticker
    /// 在 Tokio 任务中启动秒级循环，持续驱动计时逻辑。
    pub fn start_ticker(self: Arc<Self>) {
        let service = Arc::clone(&self);
        tauri::async_runtime::spawn(async move {
            // Tick every second to ensure phase transitions happen on-time (00 seconds)
            let mut interval = time::interval(TokioDuration::from_secs(1));
            // Skip the backlog after system resume to avoid flooding the main thread.
            interval.set_missed_tick_behavior(MissedTickBehavior::Skip);
            loop {
                interval.tick().await;
                let _ = service.tick();
            }
        });
    }
}

impl TimerService {
    fn update_remaining_seconds(state: &mut TimerServiceState) {
        if let Some(end_time) = state.phase_end_time {
            let now = Utc::now();
            if now >= end_time {
                state.remaining_seconds = 0;
            } else {
                let diff = (end_time - now).num_seconds();
                state.remaining_seconds = diff.max(0) as u32;
            }
        }
    }

    /// 根据当前状态与"抑制休息"设置，计算下一次真正开始休息的时间。
    fn compute_next_break_time_from_state(
        state: &TimerServiceState,
    ) -> Option<chrono::DateTime<Utc>> {
        // Idle 阶段无法预测下一次休息时间
        if state.phase == TimerPhase::Idle {
            return None;
        }

        let now = Utc::now();
        // 休息抑制截止时间（若存在且在未来，则以它为界）
        let allow_break_from = match state.suppress_breaks_until {
            Some(t) if t > now => t,
            _ => now,
        };

        if !state.has_segments() {
            let base_work_seconds = (state.base_work_duration.max(1) * 60) as i64;
            let mut candidate = match state.phase {
                TimerPhase::Work => state.phase_end_time.unwrap_or_else(|| {
                    now + ChronoDuration::seconds(state.remaining_seconds.max(1) as i64)
                }),
                TimerPhase::Break => {
                    let break_end = state.phase_end_time.unwrap_or_else(|| {
                        now + ChronoDuration::seconds(state.remaining_seconds.max(1) as i64)
                    });
                    break_end + ChronoDuration::seconds(base_work_seconds)
                }
                TimerPhase::Idle => unreachable!(),
            };

            if candidate < allow_break_from {
                let diff_seconds = (allow_break_from - candidate).num_seconds();
                let mut cycles = diff_seconds / base_work_seconds;
                if diff_seconds % base_work_seconds != 0 {
                    cycles += 1;
                }
                candidate += ChronoDuration::seconds(cycles * base_work_seconds);
            }

            return Some(candidate);
        }

        let mut candidate;
        let mut idx;
        let mut iteration;

        match state.phase {
            TimerPhase::Work => {
                candidate = state.phase_end_time.unwrap_or_else(|| {
                    now + ChronoDuration::seconds(state.remaining_seconds.max(1) as i64)
                });
                idx = state.segment_index;
                iteration = state.segment_iteration;
            }
            TimerPhase::Break => {
                let break_end = state.phase_end_time.unwrap_or_else(|| {
                    now + ChronoDuration::seconds(state.remaining_seconds.max(1) as i64)
                });
                let next_position =
                    state.next_cycle_position(state.segment_index, state.segment_iteration);
                let work_seconds = (state.cycle_work_minutes(next_position.0) * 60) as i64;
                candidate = break_end + ChronoDuration::seconds(work_seconds);
                idx = next_position.0;
                iteration = next_position.1;
            }
            TimerPhase::Idle => unreachable!(),
        }

        while candidate < allow_break_from {
            let break_len = (state.cycle_break_minutes(idx) * 60) as i64;
            let next_position = state.next_cycle_position(idx, iteration);
            let work_len = (state.cycle_work_minutes(next_position.0) * 60) as i64;
            candidate += ChronoDuration::seconds(break_len + work_len);
            idx = next_position.0;
            iteration = next_position.1;
        }

        Some(candidate)
    }
}

#[cfg(test)]
mod pause_tests {
    use super::{active_session_seconds, should_wake_hidden_for_pre_break};
    use crate::models::{TimerPhase, TimerState};
    use chrono::{Duration, TimeZone, Utc};

    #[test]
    fn paused_time_is_excluded_from_session_duration() {
        let start = Utc.with_ymd_and_hms(2026, 1, 1, 10, 0, 0).unwrap();
        // 5 minutes of break plus a 30 minute pause.
        let end = start + Duration::minutes(35);
        assert_eq!(active_session_seconds(start, end, 30 * 60), 5 * 60);
    }

    #[test]
    fn active_seconds_never_go_negative() {
        let start = Utc.with_ymd_and_hms(2026, 1, 1, 10, 0, 0).unwrap();
        assert_eq!(active_session_seconds(start, start, 60), 0);
        assert_eq!(
            active_session_seconds(start, start + Duration::seconds(90), -5),
            90
        );
    }

    #[test]
    fn hidden_pre_break_wake_triggers_once_inside_one_minute_window() {
        let now = Utc.with_ymd_and_hms(2026, 1, 1, 10, 0, 0).unwrap();
        let target = now + Duration::seconds(60);

        // Before 60s window: stays silent
        assert_eq!(
            should_wake_hidden_for_pre_break(
                &TimerPhase::Work,
                &TimerState::Running,
                false,
                now - Duration::seconds(1),
                Some(target),
                None,
            ),
            None
        );

        // Inside (5s, 60s] window: wakes hidden main window once
        assert_eq!(
            should_wake_hidden_for_pre_break(
                &TimerPhase::Work,
                &TimerState::Running,
                false,
                now,
                Some(target),
                None,
            ),
            Some(target)
        );

        // Same target already notified: does not repeat
        assert_eq!(
            should_wake_hidden_for_pre_break(
                &TimerPhase::Work,
                &TimerState::Running,
                false,
                now + Duration::seconds(10),
                Some(target),
                Some(target),
            ),
            None
        );

        // Inside last 5 seconds or flow mode or break phase: does not wake
        assert_eq!(
            should_wake_hidden_for_pre_break(
                &TimerPhase::Work,
                &TimerState::Running,
                false,
                target - Duration::seconds(5),
                Some(target),
                None,
            ),
            None
        );
        assert_eq!(
            should_wake_hidden_for_pre_break(
                &TimerPhase::Work,
                &TimerState::Running,
                true,
                now,
                Some(target),
                None,
            ),
            None
        );
        assert_eq!(
            should_wake_hidden_for_pre_break(
                &TimerPhase::Break,
                &TimerState::Running,
                false,
                now,
                Some(target),
                None,
            ),
            None
        );
    }
}
