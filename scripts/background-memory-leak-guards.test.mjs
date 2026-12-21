import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { quantizeProgress } from '../src/utils/dashboardProgress.ts';

test('quantizeProgress clamps and rounds to 0.1% steps', () => {
  assert.equal(quantizeProgress(-0.5), 0);
  assert.equal(quantizeProgress(1.5), 1);
  assert.equal(quantizeProgress(Number.NaN), 0);
  assert.equal(quantizeProgress(0.1234), 0.123);
  assert.equal(quantizeProgress(0.1236), 0.124);
  // Consecutive seconds within the same 0.1% bucket yield identical values
  assert.equal(quantizeProgress(0.5001), quantizeProgress(0.5004));
});

test('Rust timer suppresses per-second IPC to hidden windows while keeping pre-break wake', async () => {
  const timerSource = await readFile(
    new URL('../src-tauri/src/services/timer.rs', import.meta.url),
    'utf8'
  );

  assert.match(timerSource, /fn emit_timer_update_to_visible_windows/);
  assert.match(timerSource, /window\.is_visible\(\)\.unwrap_or\(false\)/);
  assert.match(timerSource, /self\.app\.emit_to\(&label, "timer-update"/);
  assert.match(timerSource, /fn should_wake_hidden_for_pre_break/);
  assert.match(timerSource, /pub fn emit_timer_update_to\(&self, label: &str\)/);
});

test('reminder window close cleans up listeners and WebView before destroy', async () => {
  const libSource = await readFile(new URL('../src-tauri/src/lib.rs', import.meta.url), 'utf8');
  const appSource = await readFile(new URL('../src/App.tsx', import.meta.url), 'utf8');
  const reminderSource = await readFile(
    new URL('../src/components/Reminder/Reminder.tsx', import.meta.url),
    'utf8'
  );

  assert.match(libSource, /pub\(crate\) fn close_reminder_windows_gracefully/);
  assert.match(libSource, /app\.emit_to\(&label, "reminder-prepare-close", \(\)\)/);
  assert.match(libSource, /window\.location\.replace\('about:blank'\)/);
  assert.match(libSource, /window\.destroy\(\)/);
  assert.match(appSource, /api\s*\.\s*onReminderPrepareClose\(/);
  assert.match(reminderSource, /api\s*\.\s*onReminderPrepareClose\(/);
});

test('DatabaseService streams sessions.json without cloning Vec<Session>', async () => {
  const dbSource = await readFile(
    new URL('../src-tauri/src/services/database.rs', import.meta.url),
    'utf8'
  );

  assert.match(dbSource, /fn write_json_atomic_stream/);
  assert.match(dbSource, /BufWriter::with_capacity/);
  assert.match(dbSource, /self\.write_json_atomic_stream\(self\.sessions_file\(\), &\*sessions, false\)\?/);
  assert.doesNotMatch(dbSource, /let mut ordered = sessions\.to_vec\(\)/);
});

test('frontend pauses hidden timers, defers background analytics refresh, and guards async listens', async () => {
  const appSource = await readFile(new URL('../src/App.tsx', import.meta.url), 'utf8');
  const dashboardSource = await readFile(
    new URL('../src/pages/Dashboard.tsx', import.meta.url),
    'utf8'
  );
  const analyticsSource = await readFile(
    new URL('../src/pages/Analytics.tsx', import.meta.url),
    'utf8'
  );
  const achievementsClassicSource = await readFile(
    new URL('../src/pages/classic/AchievementsClassic.tsx', import.meta.url),
    'utf8'
  );
  const achievementsModernSource = await readFile(
    new URL('../src/pages/modern/AchievementsModern.tsx', import.meta.url),
    'utf8'
  );
  const trayMenuSource = await readFile(
    new URL('../src/components/TrayMenu/TrayMenu.tsx', import.meta.url),
    'utf8'
  );

  assert.match(appSource, /preBreakScheduledTargetRef/);
  assert.match(dashboardSource, /useDocumentVisibility/);
  assert.match(dashboardSource, /if \(!isDocumentVisible\) \{\s*return undefined;\s*\}/);
  assert.match(dashboardSource, /delete \(window as any\)\.__setActiveSettingsCardId/);
  assert.match(analyticsSource, /useDocumentVisibility/);
  assert.match(analyticsSource, /pendingBackgroundRefreshRef/);
  assert.match(analyticsSource, /if \(!active\) \{\s*dispose\(\);\s*return;\s*\}/);
  assert.match(achievementsClassicSource, /if \(!active\) \{\s*dispose\(\);\s*return;\s*\}/);
  assert.match(achievementsModernSource, /if \(!active\) \{\s*dispose\(\);\s*return;\s*\}/);
  assert.match(achievementsModernSource, /delete \(window as any\)\.__setAchievements/);
  assert.match(trayMenuSource, /document\.addEventListener\('visibilitychange'/);
});
