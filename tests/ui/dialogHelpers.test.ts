import assert from 'node:assert/strict';
import test from 'node:test';
import {
  buildActivitySuggestions,
  canSplitActivityEntry,
  combineLogicalDayAndTime,
  computeSplitMidpointSec,
  filterActivitySuggestions,
  resolveActivityTimeRange,
} from '../../src/entrypoints/ui/dialogs/activityEditorHelpers';
import {
  formatCompareDelta,
  formatComparePeriodLabel,
} from '../../src/entrypoints/ui/dialogs/compareDialog';
import { normalizeProjectWeeklyGoal } from '../../src/entrypoints/ui/dialogs/settings/goalsTab';

test('combineLogicalDayAndTime clamps out-of-range h/m and handles startOfNextDayDiffMs cutoff', () => {
  const clamped = combineLogicalDayAndTime('2026-12-27', '99:-5', 0);
  const dt = new Date(clamped * 1000);
  assert.equal(dt.getHours(), 23);
  assert.equal(dt.getMinutes(), 0);

  const invalid = combineLogicalDayAndTime('2026-12-27', 'bad:input', 0);
  const dtInv = new Date(invalid * 1000);
  assert.equal(dtInv.getHours(), 0);
  assert.equal(dtInv.getMinutes(), 0);

  // With 4h cutoff, 02:30 rolls forward to next calendar date
  const rollover = combineLogicalDayAndTime('2026-12-27', '02:30', 4 * 3600_000);
  const dtRoll = new Date(rollover * 1000);
  assert.equal(dtRoll.getDate(), 28);
  assert.equal(dtRoll.getHours(), 2);
  assert.equal(dtRoll.getMinutes(), 30);
});

test('resolveActivityTimeRange validates missing inputs, normal ranges, and overnight wraps', () => {
  assert.equal(resolveActivityTimeRange('', '09:00', '10:00', 0).ok, false);

  const normal = resolveActivityTimeRange('2026-12-27', '09:00', '10:30', 0);
  assert.equal(normal.ok, true);
  if (normal.ok) assert.equal(normal.durationSec, 5400);

  const overnight = resolveActivityTimeRange('2026-12-27', '23:00', '01:00', 2 * 3600_000);
  assert.equal(overnight.ok, true);
  if (overnight.ok) assert.equal(overnight.durationSec, 7200);

  const invalidOrder = resolveActivityTimeRange('2026-12-27', '15:00', '14:00', 0);
  assert.equal(invalidOrder.ok, false);

  // Equal start and end times (including 00:00–00:00) must be rejected, not wrapped to 24h
  const zeroRange = resolveActivityTimeRange('2026-12-27', '00:00', '00:00', 0);
  assert.equal(zeroRange.ok, false);
  const equalMidday = resolveActivityTimeRange('2026-12-27', '10:00', '10:00', 0);
  assert.equal(equalMidday.ok, false);
});

test('canSplitActivityEntry and computeSplitMidpointSec guard NaN and short durations', () => {
  assert.equal(canSplitActivityEntry(Number.NaN), false);
  assert.equal(canSplitActivityEntry(179), false);
  assert.equal(canSplitActivityEntry(180), true);
  assert.equal(computeSplitMidpointSec(1000, 1600), 1300);
});

test('buildActivitySuggestions deduplicates/sorts and filterActivitySuggestions caps at limit', () => {
  const tasks = Array.from({ length: 50 }, (_, i) => ({
    id: `t${i}`,
    title: `Task ${String(i).padStart(2, '0')}`,
    projectId: 'p1',
  }));
  const compiled = buildActivitySuggestions({
    tasks: [...tasks, { id: 'dup', title: 'task 00', projectId: 'p1' }],
    archivedTasks: [{ id: 'tArch', title: 'Archived Fix', projectId: 'p1' }],
    projects: [{ id: 'p1', title: 'Alpha' }],
    taskTitles: { tSnap: 'Snapshot Task' },
    taskNotes: { tSnap: 'Old note' },
    projectTitles: {},
  });
  assert.equal(compiled.byTitle.size, 52);
  assert.equal(compiled.sorted[0].title, 'Archived Fix');
  assert.equal(filterActivitySuggestions(compiled.sorted, '', 40).length, 40);
  assert.equal(filterActivitySuggestions(compiled.sorted, 'snapshot', 40).length, 1);
  assert.equal(filterActivitySuggestions(compiled.sorted, 'alpha', 10).length, 10);
});

test('formatCompareDelta, formatComparePeriodLabel, and normalizeProjectWeeklyGoal handle edge cases', () => {
  assert.equal(formatCompareDelta(10, 0), '+∞');
  assert.equal(formatCompareDelta(-5, 0), '−∞');
  assert.equal(formatCompareDelta(0, 0), '0');
  assert.equal(formatCompareDelta(Number.NaN, 0), '0');
  assert.equal(formatCompareDelta(150, 100), '+50%');
  assert.equal(formatCompareDelta(50, 100, ' pts'), '-50% pts');

  assert.equal(formatComparePeriodLabel('month', '2026-12-27', ['2026-12-01']), '12/26');
  assert.equal(formatComparePeriodLabel('week', '2026-12-27', ['2026-12-21', '2026-12-27']), '21/12/26 – 27/12/26');
  assert.equal(formatComparePeriodLabel('week', '2026-12-27', []), '27/12/26');

  assert.equal(normalizeProjectWeeklyGoal(''), null);
  assert.equal(normalizeProjectWeeklyGoal('abc'), null);
  assert.equal(normalizeProjectWeeklyGoal('0'), null);
  assert.equal(normalizeProjectWeeklyGoal('-5'), null);
  assert.equal(normalizeProjectWeeklyGoal('25.5'), 25.5);
  assert.equal(normalizeProjectWeeklyGoal('200'), 168);
});
