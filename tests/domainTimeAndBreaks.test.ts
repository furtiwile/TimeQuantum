import assert from 'node:assert/strict';
import test from 'node:test';
import { SessionTuple } from '../src/domain/types';
import { formatDayKey, getRangeDays, minuteOfDay } from '../src/domain/time';
import { deriveHybridBreaks, sumHybridBreakSec } from '../src/application/analytics/shared';

test('minuteOfDay stays accurate on normal day, cross-midnight, and DST transition days', () => {
  const normal = new Date(2026, 5, 15, 14, 30, 0).getTime();
  assert.equal(minuteOfDay(normal, '2026-06-15'), 14 * 60 + 30);
  // Cached repeat lookup
  assert.equal(minuteOfDay(normal + 60_000, '2026-06-15'), 14 * 60 + 31);

  const afterMidnight = new Date(2026, 5, 16, 1, 15, 0).getTime();
  assert.equal(minuteOfDay(afterMidnight, '2026-06-15'), 25 * 60 + 15);

  // DST dates (spring-forward / fall-back in DST locales; safe exact parity in UTC too)
  const springDay = new Date(2026, 2, 29, 10, 0, 0).getTime();
  assert.equal(Math.round(minuteOfDay(springDay, '2026-03-29')), 10 * 60);
  const fallDay = new Date(2026, 9, 25, 10, 0, 0).getTime();
  assert.equal(Math.round(minuteOfDay(fallDay, '2026-10-25')), 10 * 60);
});

test('formatDayKey stays accurate across >4,096 distinct hours without cache collision', () => {
  const startMs = new Date(2024, 0, 1, 12, 0, 0).getTime();
  for (let h = 0; h < 5000; h += 13) {
    const ms = startMs + h * 3_600_000;
    const d = new Date(ms);
    const expected = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    assert.equal(formatDayKey(ms, 0), expected);
  }
});

test('getRangeDays memoizes results safely without exposing mutable cached arrays', () => {
  const first = getRangeDays('year', '2026-12-27');
  assert.equal(first.current.length, 365);
  first.current.push('MUTATED');
  first.previous.pop();

  const second = getRangeDays('year', '2026-12-27');
  assert.equal(second.current.length, 365);
  assert.equal(second.previous.length, 365);
  assert.ok(!second.current.includes('MUTATED'));
});

test('sumHybridBreakSec matches total duration of deriveHybridBreaks across explicit, overlapping, and implicit gaps', () => {
  const base = Math.floor(new Date(2026, 11, 21, 9, 0, 0).getTime() / 1000);
  const sessions: SessionTuple[] = [
    [base, 1800, 't1', 'p1', 0],
    [base + 1800, 600, '', '', 1],
    [base + 2400, 1800, 't1', 'p1', 0],
    [base + 4800, 1800, 't2', 'p2', 0],
    [base + 20_000, 900, 't2', 'p2', 0], // > maxBreakGapMinutes (ignored)
  ];
  const breaks = deriveHybridBreaks(sessions, 90, 0);
  const expected = breaks.reduce((sum, b) => sum + b.durationSec, 0);
  assert.equal(sumHybridBreakSec(sessions, 90, 0), expected);
  assert.equal(expected, 1200);
});
