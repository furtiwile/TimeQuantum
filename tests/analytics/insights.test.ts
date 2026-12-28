import assert from 'node:assert/strict';
import test from 'node:test';
import { DEFAULT_CONFIG } from '../../src/domain/types';
import type { SpDataInput } from '../../src/domain/interfaces';
import { getRangeDays } from '../../src/domain/time';
import { computeAnalytics } from '../../src/application/analyticsService';
import { buildCallouts } from '../../src/application/analytics/calloutBuilders';
import { buildFocusTrend } from '../../src/application/analytics/insightBuilders';
import { buildPlanAdherenceData, buildTagTrendData, buildVelocityData } from '../../src/application/analytics/telemetryAnalytics';
import { computeSessionMetrics, deriveHybridBreaks, sumBothPeriodsWorkSec } from '../../src/application/analytics/shared';
import { makeStore } from './fixtures';

test('covers month tab summary fallback, year tab, and all 7 insight views', () => {
  const s1 = Math.floor(new Date(2026, 11, 21, 9, 0, 0).getTime() / 1000);
  const s2 = Math.floor(new Date(2026, 11, 21, 9, 40, 0).getTime() / 1000);
  const s3 = Math.floor(new Date(2026, 11, 21, 10, 5, 0).getTime() / 1000);

  const yearRange = getRangeDays('year', '2026-12-21');
  assert.equal(yearRange.current.length, 365);
  assert.equal(yearRange.previous.length, 365);

  const store = makeStore(
    [
      [s1, 30 * 60, 't1', 'p1', 0],
      [s2, 15 * 60, 't2', 'p2', 0],
      [s3, 30 * 60, 't1', 'p1', 0],
      [s3 + 1800, 300, 't1', 'p1', 2],
    ],
    {
      summaries: {
        '2025-01': { month: '2025-01', workSec: 3600, breakSec: 600, breakCount: 1, sessionCount: 2, deepWorkSec: 1800, contextSwitches: 1, byProject: { p1: 3600 }, sessionBuckets: [0, 0, 1, 1, 0, 0, 0], breakBuckets: [0, 0, 1, 0, 0, 0], hourTotalsSec: new Array(24).fill(0) },
        '2026-01': { month: '2026-01', workSec: 3600, breakSec: 600, breakCount: 1, sessionCount: 2, deepWorkSec: 1800, contextSwitches: 1, byProject: { p1: 3600 }, sessionBuckets: [0, 0, 1, 1, 0, 0, 0], breakBuckets: [0, 0, 1, 0, 0, 0], hourTotalsSec: new Array(24).fill(0) },
      },
    },
  );

  const sp: SpDataInput = {
    tasks: [
      { id: 't1', title: 'Build feature', projectId: 'p1', tagIds: ['tag1'], timeEstimate: 60 * 60_000, timeSpent: 60 * 60_000, timeSpentOnDay: { '2026-12-21': 60 * 60_000, '2026-12-19': 45 * 60_000 }, isDone: true, doneOn: new Date(2026, 11, 21, 12, 0, 0).getTime() },
      { id: 't2', title: 'Review PR', projectId: 'p2', tagIds: [], timeSpentOnDay: { '2026-12-21': 15 * 60_000 } },
    ],
    archivedTasks: [],
    projects: [
      { id: 'p1', title: 'Alpha', workStart: { '2026-12-19': new Date(2026, 11, 19, 9, 0, 0).getTime() }, workEnd: { '2026-12-19': new Date(2026, 11, 19, 12, 0, 0).getTime() } },
      { id: 'p2', title: 'Beta' },
    ],
    tags: [{ id: 'tag1', title: 'Focus', color: '#8b5cf6' }],
  };

  const rolledMonth = computeAnalytics(store, { tasks: [], archivedTasks: [], projects: [], tags: [] }, DEFAULT_CONFIG, {
    tab: 'month', anchorDay: '2025-01-15', groupBy: 'project', selectedProjectId: 'all', selectedTagId: 'all', startOfNextDayDiffMs: 0, nowMs: (s3 + 3600) * 1000,
  });
  assert.equal(rolledMonth.insights.deepWorkSec, 1800);
  assert.deepEqual(rolledMonth.charts.hourHeatmap.days, ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun']);

  const yearRes = computeAnalytics(store, sp, DEFAULT_CONFIG, {
    tab: 'year', anchorDay: '2026-12-21', groupBy: 'tag', selectedProjectId: 'all', selectedTagId: 'all', startOfNextDayDiffMs: 0, nowMs: (s3 + 3600) * 1000,
  });
  assert.equal(yearRes.charts.focusTrend.labels.length, 12);
  assert.deepEqual(yearRes.charts.hourHeatmap.days, ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun']);
  assert.equal(yearRes.charts.gantt.rows.length, 7);
  assert.equal(yearRes.charts.gantt.rows[6], '2026-12-21');
  assert.ok(yearRes.charts.topTasks.items.some((x) => x.label === 'Focus'));
  assert.equal(yearRes.charts.fatigueCurve.avgBreakAfterDeepMin, 10);
  assert.equal(yearRes.charts.fatigueCurve.avgBreakAfterShallowMin, 10);
  assert.equal(yearRes.charts.focusRatio.deepWorkMin, 60);
  assert.equal(yearRes.charts.focusRatio.shallowWorkMin, 15);
  assert.equal(yearRes.charts.focusRatio.idleMin, 5);
  assert.equal(yearRes.charts.workdayDrift.labels.length, 2);
  assert.equal(yearRes.charts.yearOverview.monthTotalsMin[0], 60);
  assert.equal(yearRes.insights.completedTasksCount, 1);
  assert.ok(yearRes.charts.yearOverview.monthTotalsMin.length === 12);

  const weekRes = computeAnalytics(store, sp, DEFAULT_CONFIG, {
    tab: 'week', anchorDay: '2026-12-21', groupBy: 'project', selectedProjectId: 'all', selectedTagId: 'all', startOfNextDayDiffMs: 0, nowMs: (s3 + 3600) * 1000,
  });
  assert.equal(weekRes.charts.topTasks.items.some((x) => x.label === 'Alpha'), true);
  assert.ok(weekRes.rangeDays.length === 7);
  assert.equal(weekRes.totals.periodGoalMin, DEFAULT_CONFIG.dailyGoalMinutes * 5);
  assert.equal(weekRes.totals.daysOnTarget, 0);
  assert.equal(weekRes.charts.weeklyTrend.weeks.length, 12);
  assert.equal(weekRes.charts.weeklyTrend.weeks[11].isSelected, true);
  assert.equal(weekRes.charts.weeklyTrend.weeks[0].isSelected, false);
  assert.equal(weekRes.charts.weeklyTrend.weeklyGoalMin, DEFAULT_CONFIG.dailyGoalMinutes * 5);
  assert.ok(weekRes.charts.weeklyTrend.avgWeeklyMin > 0);

  const monthRes = computeAnalytics(store, sp, DEFAULT_CONFIG, {
    tab: 'month', anchorDay: '2026-12-21', groupBy: 'task', selectedProjectId: 'all', selectedTagId: 'all', startOfNextDayDiffMs: 0, nowMs: (s3 + 3600) * 1000,
  });
  assert.ok(monthRes.charts.topTasks.items.some((x) => x.label === 'Build feature'));
  assert.equal(monthRes.charts.gantt.rows[6], '2026-12-21');
  assert.ok(monthRes.rangeDays.length >= 28);

  const emptyToday = computeAnalytics(makeStore([]), { tasks: [], archivedTasks: [], projects: [], tags: [] }, DEFAULT_CONFIG, {
    tab: 'today', anchorDay: '2026-12-21', groupBy: 'task', selectedProjectId: 'all', selectedTagId: 'all', startOfNextDayDiffMs: 0, nowMs: (s3 + 3600) * 1000,
  });
  assert.equal(emptyToday.rangeDays[0], '2026-12-21');
  assert.equal(emptyToday.charts.topTasks.items.length, 0);
});

test('covers overlapping SP daily meta, stdDev consistency, strong deep-work & high-switch callouts', () => {
  const b1 = Math.floor(new Date(2026, 11, 20, 9, 0, 0).getTime() / 1000);
  const b2 = Math.floor(new Date(2026, 11, 21, 10, 0, 0).getTime() / 1000);

  const resMeta = computeAnalytics(
    makeStore([[b1, 1800, 't1', 'p1', 0], [b2, 1800, 't1', 'p1', 0]]),
    {
      tasks: [{ id: 't1', title: 'Task 1', projectId: 'p1', timeSpentOnDay: { '2026-12-19': 3600_000, '2026-12-20': 1800_000, '2026-12-21': 1800_000 } }],
      archivedTasks: [],
      projects: [{ id: 'p1', title: 'Alpha', breakTime: { '2026-12-19': 300_000 }, breakNr: { '2026-12-19': 1 }, workStart: { '2026-12-19': new Date(2026, 11, 19, 8, 30, 0).getTime() }, workEnd: { '2026-12-19': new Date(2026, 11, 19, 18, 0, 0).getTime() } }],
      tags: [],
      workContextBreakTime: { '2026-12-19': 600_000 },
      workContextBreakNr: { '2026-12-19': 2 },
      workContextWorkStart: { '2026-12-19': new Date(2026, 11, 19, 9, 0, 0).getTime() },
      workContextWorkEnd: { '2026-12-19': new Date(2026, 11, 19, 17, 0, 0).getTime() },
    },
    DEFAULT_CONFIG,
    { tab: 'week', anchorDay: '2026-12-21', groupBy: 'project', selectedProjectId: 'all', selectedTagId: 'all', startOfNextDayDiffMs: 0, nowMs: (b2 + 3600) * 1000 },
  );
  assert.equal(resMeta.totals.breakSec, 900);
  assert.equal(resMeta.totals.breakCount, 3);
  assert.ok(resMeta.insights.workdaySpan.consistencyScore !== null);

  const s = Math.floor(new Date(2026, 11, 21, 9, 0, 0).getTime() / 1000);
  const resDeep = computeAnalytics(
    makeStore([[s, 1800, 't1', 'p1', 0], [s + 1860, 1800, 't2', 'p2', 0], [s + 3720, 1800, 't1', 'p1', 0], [s + 5580, 600, 't2', 'p2', 0]]),
    { tasks: [{ id: 't1', title: 'T1', projectId: 'p1', timeSpentOnDay: { '2026-12-21': 3600_000 } }, { id: 't2', title: 'T2', projectId: 'p2', timeSpentOnDay: { '2026-12-21': 2400_000 } }], archivedTasks: [], projects: [{ id: 'p1', title: 'Alpha' }, { id: 'p2', title: 'Beta' }], tags: [] },
    { ...DEFAULT_CONFIG, deepWorkThresholdMinutes: 25 },
    { tab: 'today', anchorDay: '2026-12-21', groupBy: 'project', selectedProjectId: 'all', selectedTagId: 'all', startOfNextDayDiffMs: 0, nowMs: (s + 7200) * 1000 },
  );
  assert.ok(resDeep.insights.callouts.some((c) => c.text.includes('Strong deep work')));

  const resSwitch = computeAnalytics(
    makeStore([[s, 300, 't1', 'p1', 0], [s + 300, 300, 't2', 'p2', 0], [s + 600, 300, 't1', 'p1', 0], [s + 900, 300, 't2', 'p2', 0]]),
    { tasks: [{ id: 't1', title: 'T1', projectId: 'p1', timeSpentOnDay: { '2026-12-21': 600_000 } }, { id: 't2', title: 'T2', projectId: 'p2', timeSpentOnDay: { '2026-12-21': 600_000 } }], archivedTasks: [], projects: [{ id: 'p1', title: 'Alpha' }, { id: 'p2', title: 'Beta' }], tags: [] },
    DEFAULT_CONFIG,
    { tab: 'today', anchorDay: '2026-12-21', groupBy: 'project', selectedProjectId: 'all', selectedTagId: 'all', startOfNextDayDiffMs: 0, nowMs: (s + 3600) * 1000 },
  );
  assert.ok(resSwitch.insights.callouts.some((c) => c.text.includes('High context switching')));
});

test('computes workday drift reference lines for all modes and excludes today', () => {
  const d1 = Math.floor(new Date(2026, 11, 19, 8, 0, 0).getTime() / 1000);
  const d2 = Math.floor(new Date(2026, 11, 20, 9, 0, 0).getTime() / 1000);
  const d3 = Math.floor(new Date(2026, 11, 21, 12, 0, 0).getTime() / 1000);
  const dToday = Math.floor(new Date(2026, 11, 22, 22, 0, 0).getTime() / 1000);
  const store = makeStore([
    [d1, 4 * 3600, 't1', 'p1', 0],
    [d2, 5 * 3600, 't1', 'p1', 0],
    [d3, 6 * 3600, 't1', 'p1', 0],
    [dToday, 3600, 't1', 'p1', 0],
  ]);
  const sp: SpDataInput = { tasks: [], archivedTasks: [], projects: [{ id: 'p1', title: 'Alpha' }], tags: [] };
  const q = { tab: 'week' as const, anchorDay: '2026-12-22', groupBy: 'project' as const, selectedProjectId: 'all', selectedTagId: 'all', startOfNextDayDiffMs: 0, nowMs: (dToday + 3600) * 1000 };

  const med = computeAnalytics(store, sp, { ...DEFAULT_CONFIG, workdayDriftLines: 'median' }, q).charts.workdayDrift;
  assert.equal(med.startRefMin, 9 * 60);
  assert.equal(med.endRefMin, 14 * 60);
  assert.equal(med.startRefLabel, 'Median start');

  const env = computeAnalytics(store, sp, { ...DEFAULT_CONFIG, workdayDriftLines: 'earliest_latest' }, q).charts.workdayDrift;
  assert.equal(env.startRefMin, 8 * 60);
  assert.equal(env.endRefMin, 18 * 60);

  const p25 = computeAnalytics(store, sp, { ...DEFAULT_CONFIG, workdayDriftLines: 'p25_p75' }, q).charts.workdayDrift;
  assert.equal(p25.startRefLabel, 'P25 start');
  assert.equal(p25.endRefLabel, 'P75 end');

  const none = computeAnalytics(store, sp, { ...DEFAULT_CONFIG, workdayDriftLines: 'none' }, q).charts.workdayDrift;
  assert.equal(none.startRefMin, null);
  assert.equal(none.endRefMin, null);
});

test('telemetry charts and year overview respect active filters', () => {
  const sec = Math.floor(new Date(2026, 11, 21, 10, 0).getTime() / 1000);
  const store = makeStore(
    [
      [sec, 1800, 't1', 'p1', 0],
      [sec + 2000, 1200, 't2', 'p2', 0],
    ],
    {
      completions: [
        [sec + 1800, 't1', 'p1', 1800_000, 1800_000, sec],
        [sec + 3200, 't2', 'p2', 1200_000, 1200_000, sec],
      ],
      reschedules: [
        [sec, 't1', 'p1', '2026-12-20', '2026-12-21'],
        [sec, 't2', 'p2', '2026-12-20', '2026-12-21'],
      ],
      planSnapshots: { '2026-12-21': ['t1', 't2'] },
      deviceBuckets: [
        {
          deviceId: 'dev1',
          label: 'Laptop',
          sessions: [
            [sec, 1800, 't1', 'p1', 0],
            [sec + 2000, 1200, 't2', 'p2', 0],
          ],
        },
      ],
      summaries: {
        '2026-01': {
          month: '2026-01', workSec: 7200, breakSec: 0, breakCount: 0, sessionCount: 2, deepWorkSec: 3600, contextSwitches: 0,
          byProject: { p1: 3600, p2: 3600 }, sessionBuckets: [], breakBuckets: [], hourTotalsSec: new Array(24).fill(0),
        },
      },
    },
  );
  const sp: SpDataInput = {
    tasks: [
      { id: 't1', title: 'Work task', projectId: 'p1', tagIds: [] },
      { id: 't2', title: 'Off task', projectId: 'p2', tagIds: [] },
    ],
    archivedTasks: [],
    projects: [{ id: 'p1', title: 'P1' }, { id: 'p2', title: 'P2' }],
    tags: [],
  };

  const res = computeAnalytics(store, sp, DEFAULT_CONFIG, {
    tab: 'year', anchorDay: '2026-12-21', groupBy: 'project', selectedProjectId: 'p1', selectedTagId: 'all', startOfNextDayDiffMs: 0, nowMs: new Date(2026, 11, 21, 18, 0).getTime(),
  });
  assert.equal(res.charts.velocity.totalCompleted, 1);
  assert.equal(res.charts.reschedule.totalReschedules, 1);
  assert.equal(res.charts.deviceBreakdown.totalMin, 30);
  const planIdx = res.charts.planAdherence.days.indexOf('2026-12-21');
  assert.equal(res.charts.planAdherence.plannedCounts[planIdx], 1);
  assert.equal(res.charts.yearOverview.monthTotalsMin[0], 60);
});

test('covers best deep-work window, interrupted task, daily focus trend, gantt padding, and velocity accuracy', () => {
  const s = Math.floor(new Date(2026, 11, 21, 9, 0, 0).getTime() / 1000);
  const sortedWork: Array<[number, number, string, string, 0]> = [
    [s, 1800, 'tDeep', 'p1', 0],
    [s + 3600, 300, 'tInt', 'p1', 0],
    [s + 4000, 300, 'tInt', 'p1', 0],
    [s + 4400, 300, 'tInt', 'p1', 0],
  ];
  const metrics = computeSessionMetrics(sortedWork, DEFAULT_CONFIG, 0);
  const callouts = buildCallouts(
    sortedWork,
    metrics,
    0,
    DEFAULT_CONFIG,
    { tDeep: 'Deep Task', tInt: 'Noisy Task' },
  );
  assert.ok(callouts.some((c) => c.text.includes('Best deep-work window')));
  assert.ok(callouts.some((c) => c.text.includes('Interrupted task: "Noisy Task"')));

  const trend = buildFocusTrend(['2026-12-20', '2026-12-21'], sortedWork, DEFAULT_CONFIG, 0, false);
  assert.equal(trend.labels.length, 2);
  assert.equal(trend.deepWorkPct[0], 0);
  assert.ok(trend.deepWorkPct[1] > 0);

  const ganttRes = computeAnalytics(
    makeStore([[Math.floor(new Date(2026, 11, 21, 9, 5, 0).getTime() / 1000), 1200, 't1', 'p1', 0]]),
    { tasks: [], archivedTasks: [], projects: [{ id: 'p1', title: 'Alpha' }], tags: [] },
    { ...DEFAULT_CONFIG, ganttRoundMinutes: 30, ganttPaddingMinutes: 10, ganttPaddingAmountMinutes: 30 },
    { tab: 'today', anchorDay: '2026-12-21', groupBy: 'project', selectedProjectId: 'all', selectedTagId: 'all', startOfNextDayDiffMs: 0, nowMs: (s + 7200) * 1000 },
  );
  assert.ok(ganttRes.charts.gantt.minMinute < 9 * 60);
  assert.ok(ganttRes.charts.gantt.maxMinute >= 9 * 60 + 30);

  const velStore = makeStore([], {
    completions: [[s + 3600, 't1', 'p1', 1800_000, 3600_000, s]],
  });
  const vel = buildVelocityData(velStore, ['2026-12-21'], 0);
  assert.equal(vel.totalCompleted, 1);
  assert.equal(vel.accuracyPctByDay[0], 50);
  assert.equal(vel.avgCycleHours, 1);

  // Precomputed dayKeys path in computeSessionMetrics & buildFocusTrend
  const preDays = ['2026-12-21', '2026-12-21', '2026-12-21', '2026-12-21'];
  assert.equal(computeSessionMetrics(sortedWork, DEFAULT_CONFIG, 0, preDays).totalSec, 2700);
  assert.equal(buildFocusTrend(['2026-12-20', '2026-12-21'], sortedWork, DEFAULT_CONFIG, 0, false, preDays).labels.length, 2);

  // deriveHybridBreaks skip-sort path (only explicit breaks, already ordered)
  const explicitOnly = deriveHybridBreaks(
    [
      [s, 600, '', '', 1],
      [s + 1200, 300, '', '', 1],
    ],
    90,
    0,
  );
  assert.equal(explicitOnly.length, 2);
  assert.equal(explicitOnly[0].explicit, true);

  // sumBothPeriodsWorkSec single scan across current and previous ranges
  const both = sumBothPeriodsWorkSec(
    ['2026-12-21'],
    ['2026-12-20'],
    new Map([['2026-12-21', 600]]),
    {
      leafTasks: [
        {
          id: 'tLeaf',
          title: 'Leaf',
          projectId: 'p1',
          tagIds: [],
          timeSpentOnDay: { '2026-12-21': 1200_000, '2026-12-20': 1800_000 },
        },
      ],
      query: { tab: 'today', anchorDay: '2026-12-21', groupBy: 'project', selectedProjectId: 'all', selectedTagId: 'all', startOfNextDayDiffMs: 0, nowMs: s * 1000 },
      allById: new Map(),
      projectById: new Map(),
      tagById: new Map(),
    } as never,
  );
  assert.equal(both.current.workSecByDay.get('2026-12-21'), 1200);
  assert.equal(both.previous.workSecByDay.get('2026-12-20'), 1800);

  // buildTagTrendData sorts by precomputed total descending
  const tagStore = makeStore([], { taskTags: { tA: ['tagLow'], tB: ['tagHigh'] } });
  const tagTrend = buildTagTrendData(
    tagStore,
    { tasks: [], archivedTasks: [], projects: [], tags: [{ id: 'tagLow', title: 'Low' }, { id: 'tagHigh', title: 'High' }] },
    ['2026-12-21'],
    [
      [s, 600, 'tA', 'p1', 0],
      [s + 1000, 1800, 'tB', 'p1', 0],
    ],
    0,
  );
  assert.equal(tagTrend.series[0].id, 'tagHigh');
  assert.equal(tagTrend.series[1].id, 'tagLow');

  // buildPlanAdherenceData deduplicates repeated task IDs inside planSnapshots
  const planStore = makeStore([], {
    planSnapshots: { '2026-12-21': ['t1', 't1', 't2'] },
    completions: [[s + 100, 't1', 'p1', 0, 0, s]],
  });
  const plan = buildPlanAdherenceData(planStore, ['2026-12-21'], 0);
  assert.equal(plan.plannedCounts[0], 2);
  assert.equal(plan.completedPlannedCounts[0], 1);
  assert.equal(plan.adherencePct, 50);

  // >31 day range exercises slice-free buildWorkdayDrift windowing & evening spillover
  const manyDaysSessions: Array<[number, number, string, string, 0]> = [];
  for (let i = 0; i < 40; i++) {
    const start = Math.floor(new Date(2026, 10, 1 + i, i === 38 ? 20 : 9, 0).getTime() / 1000);
    manyDaysSessions.push([start, 1800, 't1', 'p1', 0]);
  }
  const longRes = computeAnalytics(
    makeStore(manyDaysSessions),
    { tasks: [], archivedTasks: [], projects: [{ id: 'p1', title: 'Alpha' }], tags: [] },
    DEFAULT_CONFIG,
    { tab: 'year', anchorDay: '2026-12-10', groupBy: 'project', selectedProjectId: 'all', selectedTagId: 'all', startOfNextDayDiffMs: 0, nowMs: new Date(2026, 11, 10, 23, 0).getTime() },
  );
  assert.ok(longRes.charts.workdayDrift.labels.length <= 31);
  assert.ok(longRes.insights.workdaySpan.eveningSpilloverSec > 0);
});
