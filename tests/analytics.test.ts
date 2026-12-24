import assert from 'node:assert/strict';
import test from 'node:test';
import { DEFAULT_CONFIG, MergedStoreData, SessionTuple } from '../src/domain/types';
import type { SpDataInput } from '../src/domain/interfaces';
import {
  addDays,
  formatClockFromMinutes,
  formatClockTime,
  formatDisplayDate,
  formatDisplayMonth,
  formatDurationSeconds,
  formatHoursMinutes,
  formatShortDate,
  getRangeDays,
} from '../src/domain/time';
import { computeAnalytics, deriveHybridBreaks, getLeafTasks } from '../src/application/analyticsService';

function makeStore(sessions: SessionTuple[], overrides: Partial<MergedStoreData> = {}): MergedStoreData {
  return {
    sessions,
    summaries: {},
    taskTitles: { t1: 'Task 1', t2: 'Task 2' },
    projectTitles: { p1: 'Alpha', p2: 'Beta' },
    taskParents: {},
    taskTags: {},
    tagTitles: {},
    dailyGoals: {},
    completions: [],
    reschedules: [],
    recurringEvents: [],
    recurringTitles: {},
    pendingRecurring: {},
    planSnapshots: {},
    deviceBuckets: [],
    ownDeviceId: 'dev1',
    ownDeviceLabel: '',
    taskNotes: {},
    habits: {},
    deletedHabitIds: [],
    deletedSessionKeys: [],
    activeSession: null,
    deviceCount: 1,
    pendingRollupCount: 0,
    oldestSessionMonth: '2026-12',
    ...overrides,
  };
}

test('date helpers format clocks and compute ranges accurately', () => {
  assert.equal(formatClockFromMinutes(0), '00:00');
  assert.equal(formatClockFromMinutes(1440 + 95), '01:35');
  assert.equal(formatHoursMinutes(3900), '01:05');
  assert.equal(formatDurationSeconds(5400), '1h 30m');
  assert.match(formatClockTime(new Date(2026, 11, 21, 9, 5, 0).getTime() / 1000), /^09:05$/);
  assert.equal(addDays('2026-12-31', 1), '2027-01-01');
  assert.equal(formatDisplayDate('2026-12-21'), '21/12/26');
  assert.equal(formatDisplayDate('invalid'), 'invalid');
  assert.equal(formatShortDate('2026-12-21'), '21/12');
  assert.equal(formatShortDate('invalid'), 'invalid');
  assert.equal(formatDisplayMonth('2026-12'), '12/26');
  assert.equal(formatDisplayMonth('invalid'), 'invalid');
  assert.equal(getRangeDays('today', '2026-12-21').current.length, 1);
  assert.equal(getRangeDays('week', '2026-12-21').current.length, 7);
  assert.equal(getRangeDays('month', '2026-12-21').current.length, 31);
  assert.equal(getRangeDays('month', '2026-12-21').previous.length, 30);
});

test('getLeafTasks excludes parent tasks to avoid double-counting subtasks', () => {
  const { leafTasks } = getLeafTasks(
    [
      { id: 'parent', title: 'Parent', subTaskIds: ['sub1'], timeSpentOnDay: { '2026-12-21': 3600000 } },
      { id: 'sub1', title: 'Child', subTaskIds: [], timeSpentOnDay: { '2026-12-21': 3600000 } },
    ],
    [],
  );
  assert.equal(leafTasks.length, 1);
  assert.equal(leafTasks[0].id, 'sub1');
});

test('deriveHybridBreaks avoids double-counting gaps overlapping explicit breaks', () => {
  const base = Math.floor(new Date(2026, 11, 21, 9, 0, 0).getTime() / 1000);
  const sessions: SessionTuple[] = [
    [base, 1800, 't1', 'p1', 0],
    [base + 1800, 600, '', '', 1],
    [base + 2400, 1800, 't1', 'p1', 0],
    [base + 4800, 1800, 't2', 'p2', 0],
  ];
  const breaks = deriveHybridBreaks(sessions, 90, 0);
  assert.equal(breaks.length, 2);
  assert.equal(breaks[0].explicit, true);
  assert.equal(breaks[1].explicit, false);
  assert.equal(breaks[1].durationSec, 600);
});

test('respects onlyActiveDaysInAverages and minActiveDayMinutes', () => {
  const store = makeStore([]);
  const sp: SpDataInput = {
    tasks: [
      {
        id: 't1',
        title: 'Task 1',
        projectId: 'p1',
        subTaskIds: [],
        timeSpentOnDay: {
          '2026-12-21': 120 * 60_000,
          '2026-12-20': 5 * 60_000,
          '2026-12-19': 60 * 60_000,
        },
      },
    ],
    archivedTasks: [],
    projects: [{ id: 'p1', title: 'Alpha', breakTime: { '2026-12-21': 600_000 }, breakNr: { '2026-12-21': 2 }, workStart: { '2026-12-21': new Date(2026, 11, 21, 9, 0, 0).getTime() }, workEnd: { '2026-12-21': new Date(2026, 11, 21, 17, 0, 0).getTime() } }],
    tags: [],
  };

  const activeOnly = computeAnalytics(
    store,
    sp,
    { ...DEFAULT_CONFIG, onlyActiveDaysInAverages: true, minActiveDayMinutes: 15 },
    { tab: 'week', anchorDay: '2026-12-21', groupBy: 'project', selectedProjectId: 'all', selectedTagId: 'all', startOfNextDayDiffMs: 0, nowMs: new Date(2026, 11, 21, 12, 0, 0).getTime() },
  );
  assert.equal(activeOnly.totals.activeDays, 2);
  assert.equal(activeOnly.totals.avgDailyMin, Math.round(185 / 2));
  assert.equal(activeOnly.totals.breakSec, 600);
  assert.equal(activeOnly.totals.breakCount, 2);
  assert.equal(activeOnly.hasDailyOnlyDays, true);
  assert.ok(activeOnly.insights.callouts.some((c) => c.text.includes('retroactive daily totals')));
  assert.equal(activeOnly.insights.workdaySpan.daysSampled, 0); // Today is excluded from multi-day workday averages

  const allCalendar = computeAnalytics(
    store,
    sp,
    { ...DEFAULT_CONFIG, onlyActiveDaysInAverages: false, minActiveDayMinutes: 15 },
    { tab: 'week', anchorDay: '2026-12-21', groupBy: 'project', selectedProjectId: 'all', selectedTagId: 'all', startOfNextDayDiffMs: 0, nowMs: new Date(2026, 11, 21, 12, 0, 0).getTime() },
  );
  assert.equal(allCalendar.totals.avgDailyMin, Math.round(185 / 7));
});

test('covers idle/live Gantt segments, tag/task grouping, filters, evening spillover, and warning callouts', () => {
  const base = Math.floor(new Date(2026, 11, 21, 18, 0, 0).getTime() / 1000);
  const store = makeStore(
    [
      [base, 10 * 60, 't1', 'p1', 0],
      [base + 600, 300, 't1', 'p1', 2],
      [base + 900, 10 * 60, 't2', 'p2', 0],
      [base + 1600, 10 * 60, 't1', 'p1', 0],
      [base + 2300, 130 * 60, 't2', 'p2', 0],
    ],
    {
      activeSession: {
        taskId: 't1',
        taskTitle: 'Task 1',
        projectId: 'p1',
        projectTitle: 'Alpha',
        startMs: (base + 10200) * 1000,
        startTimeSpentMs: 0,
        lastHeartbeatMs: (base + 10800) * 1000,
        dayKey: '2026-12-21',
      },
    },
  );

  const res = computeAnalytics(
    store,
    {
      tasks: [
        { id: 't1', title: 'Task 1', projectId: 'p1', tagIds: ['tag1'], timeEstimate: 30 * 60_000, timeSpent: 20 * 60_000, timeSpentOnDay: { '2026-12-21': 20 * 60_000 } },
        { id: 't2', title: 'Task 2', projectId: 'p2', tagIds: [], timeEstimate: 60 * 60_000, timeSpent: 140 * 60_000, timeSpentOnDay: { '2026-12-21': 140 * 60_000 } },
      ],
      archivedTasks: [],
      projects: [{ id: 'p1', title: 'Alpha', theme: { primary: '#3b82f6' } }, { id: 'p2', title: 'Beta', theme: { primary: '#10b981' } }],
      tags: [{ id: 'tag1', title: 'Deep', color: '#8b5cf6' }],
    },
    DEFAULT_CONFIG,
    { tab: 'today', anchorDay: '2026-12-21', groupBy: 'tag', selectedProjectId: 'all', selectedTagId: 'all', startOfNextDayDiffMs: 0, nowMs: (base + 10800) * 1000 },
  );

  assert.equal(res.charts.gantt.isLive, true);
  assert.ok(res.charts.gantt.segments.some((s) => s.kind === 'idle'));
  assert.ok(res.charts.gantt.segments.some((s) => s.kind === 'live'));
  assert.ok(res.charts.gantt.segments.some((s) => s.kind === 'break'));
  const actRes = computeAnalytics(
    store,
    {
      tasks: [
        { id: 't1', title: 'Task 1', projectId: 'p1', tagIds: ['tag1'], timeEstimate: 30 * 60_000, timeSpent: 20 * 60_000, timeSpentOnDay: { '2026-12-21': 20 * 60_000 } },
        { id: 't2', title: 'Task 2', projectId: 'p2', tagIds: [], timeEstimate: 60 * 60_000, timeSpent: 140 * 60_000, timeSpentOnDay: { '2026-12-21': 140 * 60_000 } },
      ],
      archivedTasks: [],
      projects: [{ id: 'p1', title: 'Alpha', theme: { primary: '#3b82f6' } }, { id: 'p2', title: 'Beta', theme: { primary: '#10b981' } }],
      tags: [{ id: 'tag1', title: 'Deep', color: '#8b5cf6' }],
    },
    DEFAULT_CONFIG,
    { tab: 'activity', anchorDay: '2026-12-21', groupBy: 'tag', selectedProjectId: 'all', selectedTagId: 'all', startOfNextDayDiffMs: 0, nowMs: (base + 10800) * 1000 },
  );
  assert.equal(actRes.activityLog[0].kind, 'live');
  assert.ok(res.insights.workdaySpan.eveningSpilloverSec > 0);
  assert.ok(res.insights.callouts.some((c) => c.text.includes('Fragmented focus')));
  assert.ok(res.insights.callouts.some((c) => c.text.includes('Long stretch')));
  assert.ok(res.charts.dailyBars.series.some((s) => s.id === 'tag1'));
  assert.ok(res.charts.dailyBars.series.some((s) => s.id === '__untagged__'));

  const filtered = computeAnalytics(
    store,
    {
      tasks: [
        { id: 't1', title: 'Task 1', projectId: 'p1', tagIds: ['tag1'], timeSpentOnDay: { '2026-12-21': 20 * 60_000 } },
        { id: 't2', title: 'Task 2', projectId: 'p2', tagIds: [], timeSpentOnDay: { '2026-12-21': 140 * 60_000 } },
      ],
      archivedTasks: [],
      projects: [{ id: 'p1', title: 'Alpha' }],
      tags: [{ id: 'tag1', title: 'Deep' }],
    },
    DEFAULT_CONFIG,
    { tab: 'today', anchorDay: '2026-12-21', groupBy: 'project', selectedProjectId: 'p1', selectedTagId: 'tag1', startOfNextDayDiffMs: 0, nowMs: (base + 10800) * 1000 },
  );
  assert.equal(filtered.totals.sessionCount, 2);

  const byTask = computeAnalytics(
    store,
    {
      tasks: [
        { id: 't1', title: 'Design UI', projectId: 'INBOX_PROJECT', tagIds: [], timeSpentOnDay: { '2026-12-21': 20 * 60_000 } },
        { id: 't2', title: 'Fix Auth', projectId: 'INBOX_PROJECT', tagIds: [], timeSpentOnDay: { '2026-12-21': 140 * 60_000 } },
      ],
      archivedTasks: [],
      projects: [{ id: 'INBOX_PROJECT', title: 'Inbox' }],
      tags: [],
    },
    DEFAULT_CONFIG,
    { tab: 'today', anchorDay: '2026-12-21', groupBy: 'task', selectedProjectId: 'all', selectedTagId: 'all', startOfNextDayDiffMs: 0, nowMs: (base + 10800) * 1000 },
  );
  assert.ok(byTask.charts.dailyBars.series.some((s) => s.name === 'Design UI'));
  assert.ok(byTask.charts.dailyBars.series.some((s) => s.name === 'Fix Auth'));
});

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

  const rolledMonth = computeAnalytics(store, { tasks: [], archivedTasks: [], projects: [], tags: [] }, DEFAULT_CONFIG, { tab: 'month', anchorDay: '2025-01-15', groupBy: 'project', selectedProjectId: 'all', selectedTagId: 'all', startOfNextDayDiffMs: 0, nowMs: (s3 + 3600) * 1000 });
  assert.equal(rolledMonth.insights.deepWorkSec, 1800);
  assert.deepEqual(rolledMonth.charts.hourHeatmap.days, ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun']);

  const yearRes = computeAnalytics(store, sp, DEFAULT_CONFIG, { tab: 'year', anchorDay: '2026-12-21', groupBy: 'tag', selectedProjectId: 'all', selectedTagId: 'all', startOfNextDayDiffMs: 0, nowMs: (s3 + 3600) * 1000 });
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

  const weekRes = computeAnalytics(store, sp, DEFAULT_CONFIG, { tab: 'week', anchorDay: '2026-12-21', groupBy: 'project', selectedProjectId: 'all', selectedTagId: 'all', startOfNextDayDiffMs: 0, nowMs: (s3 + 3600) * 1000 });
  assert.equal(weekRes.charts.topTasks.items.some((x) => x.label === 'Alpha'), true);
  assert.ok(weekRes.rangeDays.length === 7);
  assert.equal(weekRes.totals.periodGoalMin, DEFAULT_CONFIG.dailyGoalMinutes * 5);
  assert.equal(weekRes.totals.daysOnTarget, 0);
  assert.equal(weekRes.charts.weeklyTrend.weeks.length, 12);
  assert.equal(weekRes.charts.weeklyTrend.weeks[11].isSelected, true);
  assert.equal(weekRes.charts.weeklyTrend.weeks[0].isSelected, false);
  assert.equal(weekRes.charts.weeklyTrend.weeklyGoalMin, DEFAULT_CONFIG.dailyGoalMinutes * 5);
  assert.ok(weekRes.charts.weeklyTrend.avgWeeklyMin > 0);

  const monthRes = computeAnalytics(store, sp, DEFAULT_CONFIG, { tab: 'month', anchorDay: '2026-12-21', groupBy: 'task', selectedProjectId: 'all', selectedTagId: 'all', startOfNextDayDiffMs: 0, nowMs: (s3 + 3600) * 1000 });
  assert.ok(monthRes.charts.topTasks.items.some((x) => x.label === 'Build feature'));
  assert.equal(monthRes.charts.gantt.rows[6], '2026-12-21');
  assert.ok(monthRes.rangeDays.length >= 28);

  const emptyToday = computeAnalytics(makeStore([]), { tasks: [], archivedTasks: [], projects: [], tags: [] }, DEFAULT_CONFIG, { tab: 'today', anchorDay: '2026-12-21', groupBy: 'task', selectedProjectId: 'all', selectedTagId: 'all', startOfNextDayDiffMs: 0, nowMs: (s3 + 3600) * 1000 });
  assert.equal(emptyToday.rangeDays[0], '2026-12-21');
  assert.equal(emptyToday.charts.topTasks.items.length, 0);
});

test('resolves subtask parent titles and notes indicators on Gantt and Activity Log', () => {
  const s = Math.floor(new Date(2026, 11, 21, 10, 0, 0).getTime() / 1000);
  const store = makeStore([[s, 1800, 'sub1', 'p1', 0]], {
    taskTitles: { parent1: 'Launch Plan', sub1: 'Write announcement' },
    taskParents: { sub1: 'parent1' },
    taskNotes: { sub1: 'Draft saved note' },
  });
  const res = computeAnalytics(
    store,
    {
      tasks: [{ id: 'sub1', title: 'Write announcement', parentId: 'parent1', projectId: 'p1', timeSpentOnDay: { '2026-12-21': 1800_000 } }],
      archivedTasks: [],
      projects: [{ id: 'p1', title: 'Alpha' }],
      tags: [],
    },
    DEFAULT_CONFIG,
    { tab: 'today', anchorDay: '2026-12-21', groupBy: 'project', selectedProjectId: 'all', selectedTagId: 'all', startOfNextDayDiffMs: 0, nowMs: (s + 3600) * 1000 },
  );
  const seg = res.charts.gantt.segments.find((x) => x.kind === 'work')!;
  assert.equal(seg.parentTitle, 'Launch Plan');
  assert.equal(seg.hasNotes, true);
  const actRes = computeAnalytics(
    store,
    {
      tasks: [{ id: 'sub1', title: 'Write announcement', parentId: 'parent1', projectId: 'p1', timeSpentOnDay: { '2026-12-21': 1800_000 } }],
      archivedTasks: [],
      projects: [{ id: 'p1', title: 'Alpha' }],
      tags: [],
    },
    DEFAULT_CONFIG,
    { tab: 'activity', anchorDay: '2026-12-21', groupBy: 'project', selectedProjectId: 'all', selectedTagId: 'all', startOfNextDayDiffMs: 0, nowMs: (s + 3600) * 1000 },
  );
  assert.equal(actRes.activityLog[0].parentTitle, 'Launch Plan');
  assert.equal(actRes.activityLog[0].hasNotes, true);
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

test('keeps local wall-clock times on Gantt and Workday Drift when startOfNextDayDiffMs is non-zero', () => {
  const offsetMs = 5 * 3600 * 1000;
  const afternoon = Math.floor(new Date(2026, 11, 21, 13, 54, 0).getTime() / 1000);
  const lateNight = Math.floor(new Date(2026, 11, 22, 1, 30, 0).getTime() / 1000);

  const res = computeAnalytics(
    makeStore([[afternoon, 120, 't1', 'p1', 0], [lateNight, 1800, 't1', 'p1', 0]]),
    { tasks: [{ id: 't1', title: 'Task 1', projectId: 'p1', timeSpentOnDay: { '2026-12-21': 1920_000 } }], archivedTasks: [], projects: [{ id: 'p1', title: 'Alpha' }], tags: [] },
    DEFAULT_CONFIG,
    { tab: 'today', anchorDay: '2026-12-21', groupBy: 'task', selectedProjectId: 'all', selectedTagId: 'all', startOfNextDayDiffMs: offsetMs, nowMs: (lateNight + 3600) * 1000 },
  );

  const workSegs = res.charts.gantt.segments.filter((s) => s.kind === 'work');
  assert.equal(workSegs[0].startMin, 13 * 60 + 54);
  assert.equal(formatClockFromMinutes(workSegs[0].startMin), '13:54');
  assert.equal(workSegs[1].startMin, 25 * 60 + 30);
  assert.equal(formatClockFromMinutes(workSegs[1].startMin), '01:30');
  assert.equal(res.charts.workdayDrift.startMin[0], 13 * 60 + 54);
  assert.equal(res.charts.workdayDrift.endMin[0], 26 * 60);
  assert.equal(res.charts.workdayDrift.startRefMin, null);
  assert.equal(res.charts.workdayDrift.endRefMin, null);
  assert.equal(res.charts.workdayDrift.startRefLabel, '');
  assert.equal(res.charts.workdayDrift.endRefLabel, '');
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

test('computes habit streaks, stopwatch conversion, tombstones, isEnabled, and focus correlation delta', () => {
  const store = makeStore([], {
    habits: {
      h1: {
        id: 'h1',
        title: 'Exercise',
        type: 'ClickCounter',
        isEnabled: true,
        countOnDay: { '2026-12-19': 1, '2026-12-20': 1, '2026-12-21': 1 },
      },
      h2: {
        id: 'h2',
        title: 'Meditation',
        type: 'StopWatch',
        isEnabled: false,
        countOnDay: { '2026-12-18': 600_000, '2026-12-21': 1_200_000 },
      },
      hDeleted: {
        id: 'hDeleted',
        title: 'Deleted',
        type: 'ClickCounter',
        countOnDay: { '2026-12-21': 9 },
      },
    },
    deletedHabitIds: ['hDeleted'],
  });

  const sp: SpDataInput = {
    tasks: [
      {
        id: 't1',
        title: 'Work',
        projectId: 'p1',
        timeSpentOnDay: {
          '2026-12-18': 60 * 60_000,
          '2026-12-19': 120 * 60_000,
          '2026-12-20': 120 * 60_000,
          '2026-12-21': 180 * 60_000,
        },
      },
    ],
    archivedTasks: [],
    projects: [{ id: 'p1', title: 'Alpha' }],
    tags: [],
    simpleCounters: {
      h1: {
        id: 'h1',
        title: 'Exercise',
        type: 'ClickCounter',
        countOnDay: { '2026-12-21': 2 }, // higher live count wins
      },
    },
  };

  const res = computeAnalytics(store, sp, DEFAULT_CONFIG, {
    tab: 'week',
    anchorDay: '2026-12-21',
    groupBy: 'project',
    selectedProjectId: 'all',
    selectedTagId: 'all',
    startOfNextDayDiffMs: 0,
    nowMs: new Date(2026, 11, 21, 12, 0, 0).getTime(),
  });

  const exercise = res.charts.habits.items.find((h) => h.id === 'h1')!;
  const meditation = res.charts.habits.items.find((h) => h.id === 'h2')!;
  assert.equal(exercise.activeDays, 3);
  assert.equal(exercise.totalValue, 4); // 1 + 1 + 2
  assert.equal(exercise.currentStreak, 3);
  assert.equal(exercise.bestStreak, 3);
  assert.equal(exercise.avgFocusOnActiveMin, 140);
  assert.ok(exercise.focusDeltaMin !== null && exercise.focusDeltaMin > 0);

  assert.equal(meditation.isStopwatch, true);
  assert.equal(meditation.isEnabled, false);
  assert.equal(meditation.totalValue, 30); // (600k + 1.2M) / 60k = 30 min
  assert.equal(meditation.currentStreak, 1);
  assert.equal(meditation.bestStreak, 1);
  assert.equal(res.charts.habits.items.find((h) => h.id === 'hDeleted'), undefined);
  assert.equal(res.charts.habits.items.some((h) => h.title === 'Exercise' && h.isEnabled), true);
  assert.equal(res.charts.habits.items.some((h) => h.title === 'Meditation' && !h.isEnabled), true);
});

test('groupRecurringTasks merges recurring instances when enabled and splits them when disabled', () => {
  const s1: SessionTuple = [Math.floor(new Date(2026, 11, 20, 9, 0).getTime() / 1000), 1800, 'r1', 'p1', 0];
  const s2: SessionTuple = [Math.floor(new Date(2026, 11, 21, 9, 0).getTime() / 1000), 1200, 'r2', 'p1', 0];
  const store = makeStore([s1, s2], {
    taskTitles: { r1: 'Daily Standup', r2: 'Daily Standup' },
    recurringTitles: { cfg_standup: 'Standup (Recurring)' },
  });
  const sp = {
    tasks: [
      { id: 'r1', title: 'Daily Standup', projectId: 'p1', repeatCfgId: 'cfg_standup' },
      { id: 'r2', title: 'Daily Standup', projectId: 'p1', repeatCfgId: 'cfg_standup' },
    ],
    archivedTasks: [],
    projects: [{ id: 'p1', title: 'Alpha' }],
    tags: [],
  };

  const grouped = computeAnalytics(store, sp, { ...DEFAULT_CONFIG, groupRecurringTasks: true }, {
    tab: 'week',
    anchorDay: '2026-12-21',
    groupBy: 'task',
    selectedProjectId: 'all',
    selectedTagId: 'all',
    startOfNextDayDiffMs: 0,
    nowMs: new Date(2026, 11, 21, 12, 0).getTime(),
  });
  assert.equal(grouped.charts.topTasks.items.length, 1);
  assert.equal(grouped.charts.topTasks.items[0].label, 'Standup (Recurring)');
  assert.equal(grouped.charts.topTasks.items[0].totalMin, 50);

  const separate = computeAnalytics(store, sp, { ...DEFAULT_CONFIG, groupRecurringTasks: false }, {
    tab: 'week',
    anchorDay: '2026-12-21',
    groupBy: 'task',
    selectedProjectId: 'all',
    selectedTagId: 'all',
    startOfNextDayDiffMs: 0,
    nowMs: new Date(2026, 11, 21, 12, 0).getTime(),
  });
  assert.equal(separate.charts.topTasks.items.length, 2);
});
