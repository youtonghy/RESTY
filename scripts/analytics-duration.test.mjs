import assert from 'node:assert/strict';
import test from 'node:test';
import { getAnalyticsDuration } from '../src/utils/analyticsDuration.ts';

test('overview hours use at most one decimal, including large totals', () => {
  for (const [seconds, value] of [
    [30600, 8.5],
    [30960, 8.6],
    [3600, 1],
    [7199, 2],
    [360360, 100.1],
    [31537800, 8760.5],
  ]) {
    assert.deepEqual(getAnalyticsDuration(seconds), { value, unit: 'common.hours' });
  }
});

test('short durations retain minutes without rounding across the hour boundary', () => {
  for (const [seconds, value] of [[0, 0], [59, 0], [60, 1], [2880, 48], [3599.9, 59]]) {
    assert.deepEqual(getAnalyticsDuration(seconds), { value, unit: 'common.minutes' });
  }
});

test('invalid or negative durations display zero minutes', () => {
  for (const seconds of [-60, NaN, Infinity, -Infinity]) {
    assert.deepEqual(getAnalyticsDuration(seconds), { value: 0, unit: 'common.minutes' });
  }
});
