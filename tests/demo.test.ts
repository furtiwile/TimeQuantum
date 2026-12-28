import assert from 'node:assert/strict';
import test from 'node:test';
import { buildDemoDataset } from '../src/application/demo/demoData';
import { computeAnalytics } from '../src/application/analyticsService';
import { formatMonthKey } from '../src/domain/time';

test('buildDemoDataset generates deterministic 365-day dataset covering all major entities', () => {
  const a = buildDemoDataset('2026-12-24');
  const b = buildDemoDataset('2026-12-24');

  assert.equal(a.store.sessions.length, b.store.sessions.length);
  assert.equal(a.store.oldestSessionMonth, formatMonthKey(a.store.sessions[0][0] * 1000, 0));
  assert.ok(a.store.sessions.length > 500, 'should generate rich multi-month sessions');
  assert.ok(a.store.deviceBuckets.length >= 2, 'should include multiple devices');
  assert.ok(Object.keys(a.store.habits || {}).length > 0, 'should include habits');
  assert.ok(Object.keys(a.store.taskNotes || {}).length > 0, 'should include task notes');
  assert.ok((a.store.completions || []).length > 0, 'should include completions');
  assert.ok((a.store.reschedules || []).length > 0, 'should include reschedules');
  assert.ok((a.store.recurringEvents || []).length > 0, 'should include recurring events');
  assert.ok(Object.keys(a.store.planSnapshots || {}).length > 0, 'should include plan snapshots');
  assert.ok(Object.keys(a.store.dailyGoals || {}).length > 0, 'should include daily goals');
});

test('computeAnalytics succeeds on demo dataset across today, week, month, and year tabs', () => {
  const demo = buildDemoDataset('2026-12-24');
  const tabs = ['today', 'week', 'month', 'year'] as const;
  const nowMs = new Date(2026, 11, 24, 18, 0).getTime();

  for (const tab of tabs) {
    const view = computeAnalytics(demo.store, demo.spData, demo.config, {
      tab,
      anchorDay: '2026-12-24',
      groupBy: 'project',
      selectedProjectId: '',
      selectedTagId: '',
      startOfNextDayDiffMs: 0,
      nowMs,
    });
    assert.ok(view.totals.workSec >= 0);
    assert.ok(view.charts.dailyBars.days.length > 0, `expected dailyBars days for tab=${tab}`);
    assert.ok(Array.isArray(view.insights.callouts));
    assert.ok(Array.isArray(view.charts.habits.items));
  }
});
