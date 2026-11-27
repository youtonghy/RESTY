import assert from 'node:assert/strict';
import test from 'node:test';
import {
  effectiveOverlapSeconds,
  isCompletedBreak,
  isPendingSession,
  isSettledBreak,
  localDayKeysForSession,
} from '../src/utils/sessionStats.ts';

const at = (y, m, d, h, min = 0) => new Date(y, m - 1, d, h, min).toISOString();

const session = (overrides) => ({
  id: 's',
  type: 'break',
  startTime: at(2026, 1, 1, 10),
  endTime: at(2026, 1, 1, 10, 5),
  duration: 300,
  plannedDuration: 300,
  isSkipped: false,
  extendedSeconds: 0,
  notes: null,
  ...overrides,
});

test('zero-duration placeholder is pending, not completed or skipped', () => {
  const placeholder = session({ endTime: at(2026, 1, 1, 10), duration: 0 });
  assert.equal(isPendingSession(placeholder), true);
  assert.equal(isCompletedBreak(placeholder), false);
  assert.equal(isSettledBreak(placeholder), false);

  assert.equal(isCompletedBreak(session({})), true);
  assert.equal(isSettledBreak(session({ isSkipped: true, duration: 0 })), true);
  assert.equal(isCompletedBreak(session({ isSkipped: true })), false);
});

test('overlap is clipped to the range', () => {
  const s = session({
    type: 'work',
    startTime: at(2026, 1, 1, 23, 50),
    endTime: at(2026, 1, 2, 0, 10),
    duration: 1200,
  });
  const midnight = new Date(2026, 0, 2).getTime();
  assert.equal(effectiveOverlapSeconds(s, midnight - 86_400_000, midnight), 600);
  assert.equal(effectiveOverlapSeconds(s, midnight, midnight + 86_400_000), 600);
});

test('paused time is excluded proportionally', () => {
  // 35 minutes on the clock, 5 minutes active.
  const s = session({ endTime: at(2026, 1, 1, 10, 35), duration: 300 });
  const start = new Date(s.startTime).getTime();
  assert.equal(effectiveOverlapSeconds(s, start, start + 3_600_000), 300);
});

test('sessions crossing midnight belong to both local days', () => {
  assert.deepEqual(
    localDayKeysForSession({ startTime: at(2026, 1, 1, 23, 50), endTime: at(2026, 1, 2, 0, 10) }),
    ['2026-01-01', '2026-01-02']
  );
  assert.deepEqual(
    localDayKeysForSession({ startTime: at(2026, 1, 1, 23), endTime: at(2026, 1, 2, 0) }),
    ['2026-01-01']
  );
  assert.deepEqual(
    localDayKeysForSession({ startTime: at(2026, 1, 1, 9), endTime: at(2026, 1, 1, 9) }),
    ['2026-01-01']
  );
});
