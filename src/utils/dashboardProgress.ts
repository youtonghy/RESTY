/**
 * Quantizes a [0, 1] progress value to a discrete step (default 0.001 = 0.1%,
 * matching the 1-decimal percentage display) so progress cards and SVG icons do
 * not rewrite DOM attributes every second when the displayed value is unchanged.
 */
export function quantizeProgress(value: number, step = 0.001): number {
  if (!Number.isFinite(value)) return 0;
  const clamped = Math.max(0, Math.min(1, value));
  if (!Number.isFinite(step) || step <= 0) {
    return clamped;
  }
  const steps = Math.round(1 / step);
  return Math.round(clamped * steps) / steps;
}
