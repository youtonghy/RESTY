import type { Session } from '../types';

type SessionTiming = Pick<Session, 'startTime' | 'endTime' | 'duration'>;
type SessionOutcome = Pick<Session, 'type' | 'duration' | 'isSkipped'>;

const toMs = (value: string) => {
  const ms = Date.parse(value);
  return Number.isFinite(ms) ? ms : NaN;
};

/**
 * A session written when a phase starts (or left behind by a crash) has zero
 * duration and is not skipped. It is neither completed nor skipped yet.
 */
export const isPendingSession = (session: Pick<Session, 'duration' | 'isSkipped'>) =>
  !session.isSkipped && !(session.duration > 0);

/** Break that actually ran; mirrors the backend `is_completed_break`. */
export const isCompletedBreak = (session: SessionOutcome) =>
  session.type === 'break' && !session.isSkipped && session.duration > 0;

/** Break that counts toward totals: completed or explicitly skipped. */
export const isSettledBreak = (session: SessionOutcome) =>
  session.type === 'break' && (session.isSkipped || session.duration > 0);

/**
 * Effective seconds of `session` inside `[rangeStartMs, rangeEndMs]`.
 *
 * Wall-clock overlap is scaled by `duration / span`, so time the session spent
 * paused (recorded as `end - start > duration`) is not counted. Matches the
 * backend `effective_overlap_seconds`.
 */
export const effectiveOverlapSeconds = (
  session: SessionTiming,
  rangeStartMs: number,
  rangeEndMs: number
) => {
  const startMs = toMs(session.startTime);
  const endMs = toMs(session.endTime);
  if (!Number.isFinite(startMs) || !Number.isFinite(endMs)) return 0;

  const overlap = Math.floor(
    Math.max(0, Math.min(endMs, rangeEndMs) - Math.max(startMs, rangeStartMs)) / 1000
  );
  const span = Math.floor((endMs - startMs) / 1000);
  const duration = Number.isFinite(session.duration) ? session.duration : 0;
  if (overlap === 0 || span <= 0 || duration <= 0 || duration >= span) {
    return overlap;
  }
  return Math.floor((overlap * duration) / span);
};

const pad2 = (value: number) => String(value).padStart(2, '0');

export const toLocalDateKey = (date: Date) =>
  `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())}`;

/** Local-day keys (YYYY-MM-DD) whose calendar day the session overlaps. */
export const localDayKeysForSession = (session: Pick<Session, 'startTime' | 'endTime'>) => {
  const startMs = toMs(session.startTime);
  const endMs = toMs(session.endTime);
  if (!Number.isFinite(startMs)) return [];

  const keys: string[] = [];
  const cursor = new Date(startMs);
  cursor.setHours(0, 0, 0, 0);
  const lastMs = Number.isFinite(endMs) && endMs > startMs ? endMs : startMs;
  // An end exactly at midnight belongs to the previous day only.
  while (cursor.getTime() < lastMs || keys.length === 0) {
    keys.push(toLocalDateKey(cursor));
    cursor.setDate(cursor.getDate() + 1);
  }
  return keys;
};
