/** Compact overview duration; preserve minute precision below one hour. */
export function getAnalyticsDuration(seconds: number) {
  const safeSeconds = Number.isFinite(seconds) ? Math.max(0, seconds) : 0;

  if (safeSeconds < 3600) {
    return { value: Math.floor(safeSeconds / 60), unit: 'common.minutes' } as const;
  }

  return {
    value: Math.round((safeSeconds / 3600) * 10) / 10,
    unit: 'common.hours',
  } as const;
}
