import assert from 'node:assert/strict';
import test from 'node:test';
import { DEFAULT_CONFIG, MergedStoreData, SessionTuple } from '../src/types';
import {
  SpDataInput,
  addDays,
  computeAnalytics,
  deriveHybridBreaks,
  formatClockFromMinutes,
  getLeafTasks,
  getRangeDays,
} from '../src/analytics';

function makeStore(sessions: SessionTuple[], overrides: Partial<MergedStoreData> = {}): MergedStoreData {
  return {
    sessions,
    summaries: {},
    taskTitles: { t1: 'Task 1', t2: 'Task 2' },
    projectTitles: { p1: 'Alpha', p2: 'Beta' },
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
  assert.equal(addDays('2026-12-31', 1), '2027-01-01');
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
    {
      tab: 'week',
      anchorDay: '2026-12-21',
      groupBy: 'project',
      selectedProjectId: 'all',
      selectedTagId: 'all',
      startOfNextDayDiffMs: 0,
      nowMs: new Date(2026, 11, 21, 12, 0, 0).getTime(),
    },
  );
  assert.equal(activeOnly.totals.activeDays, 2);
  assert.equal(activeOnly.totals.avgDailyMin, Math.round(185 / 2));
  assert.equal(activeOnly.totals.breakSec, 600);
  assert.equal(activeOnly.totals.breakCount, 2);
  assert.equal(activeOnly.hasDailyOnlyDays, true);
  assert.ok(activeOnly.insights.callouts.some((c) => c.text.includes('retroactive daily totals')));
  assert.equal(activeOnly.insights.workdaySpan.daysSampled, 1);

  const allCalendar = computeAnalytics(
    store,
    sp,
    { ...DEFAULT_CONFIG, onlyActiveDaysInAverages: false, minActiveDayMinutes: 15 },
    {
      tab: 'week',
      anchorDay: '2026-12-21',
      groupBy: 'project',
      selectedProjectId: 'all',
      selectedTagId: 'all',
      startOfNextDayDiffMs: 0,
      nowMs: new Date(2026, 11, 21, 12, 0, 0).getTime(),
    },
  );
  assert.equal(allCalendar.totals.avgDailyMin, Math.round(185 / 7));
});

test('covers idle/live Gantt segments, tag grouping, filters, evening spillover, and warning callouts', () => {
  const day = new Date(2026, 11, 21, 18, 0, 0).getTime();
  const base = Math.floor(day / 1000);
  const store = makeStore(
    [
      [base, 10 * 60, 't1', 'p1', 0], // 18:00-18:10
      [base + 600, 300, 't1', 'p1', 2], // idle discarded
      [base + 900, 10 * 60, 't2', 'p2', 0], // switch
      [base + 1600, 10 * 60, 't1', 'p1', 0], // switch
      [base + 2300, 130 * 60, 't2', 'p2', 0], // long stretch extending past 19:00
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
      projects: [
        { id: 'p1', title: 'Alpha', theme: { primary: '#3b82f6' } },
        { id: 'p2', title: 'Beta', theme: { primary: '#10b981' } },
      ],
      tags: [{ id: 'tag1', title: 'Deep', color: '#8b5cf6' }],
    },
    DEFAULT_CONFIG,
    {
      tab: 'today',
      anchorDay: '2026-12-21',
      groupBy: 'tag',
      selectedProjectId: 'all',
      selectedTagId: 'all',
      startOfNextDayDiffMs: 0,
      nowMs: (base + 10800) * 1000,
    },
  );

  assert.equal(res.charts.gantt.isLive, true);
  assert.ok(res.charts.gantt.segments.some((s) => s.kind === 'idle'));
  assert.ok(res.charts.gantt.segments.some((s) => s.kind === 'live'));
  assert.ok(res.charts.gantt.segments.some((s) => s.kind === 'break'));
  assert.ok(res.activityLog.length >= 6);
  assert.equal(res.activityLog[0].kind, 'live'); // newest first
  assert.ok(res.activityLog.some((e) => e.kind === 'work'));
  assert.ok(res.activityLog.some((e) => e.kind === 'break'));
  assert.ok(res.activityLog.some((e) => e.kind === 'idle'));
  assert.ok(res.insights.workdaySpan.eveningSpilloverSec > 0);
  assert.ok(res.insights.callouts.some((c) => c.text.includes('Fragmented focus')));
  assert.ok(res.insights.callouts.some((c) => c.text.includes('Long stretch')));
  assert.ok(res.charts.dailyBars.series.some((s) => s.id === 'tag1'));
  assert.ok(res.charts.dailyBars.series.some((s) => s.id === '__untagged__'));

  // Filtering by project & tag excludes non-matching sessions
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
    {
      tab: 'today',
      anchorDay: '2026-12-21',
      groupBy: 'project',
      selectedProjectId: 'p1',
      selectedTagId: 'tag1',
      startOfNextDayDiffMs: 0,
      nowMs: (base + 10800) * 1000,
    },
  );
  assert.equal(filtered.totals.sessionCount, 2);

  // Group by task name produces distinct series per task title (even when untagged / in Inbox)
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
    {
      tab: 'today',
      anchorDay: '2026-12-21',
      groupBy: 'task',
      selectedProjectId: 'all',
      selectedTagId: 'all',
      startOfNextDayDiffMs: 0,
      nowMs: (base + 10800) * 1000,
    },
  );
  assert.ok(byTask.charts.dailyBars.series.some((s) => s.name === 'Design UI'));
  assert.ok(byTask.charts.dailyBars.series.some((s) => s.name === 'Fix Auth'));
});

test('covers month tab with rolled-up summary fallback and hour heatmap dow mode', () => {
  const store = makeStore([], {
    summaries: {
      '2025-01': {
        month: '2025-01',
        workSec: 3600,
        breakSec: 600,
        breakCount: 1,
        sessionCount: 2,
        deepWorkSec: 1800,
        contextSwitches: 1,
        byProject: { p1: 3600 },
        sessionBuckets: [0, 0, 1, 1, 0, 0, 0],
        breakBuckets: [0, 0, 1, 0, 0, 0],
        hourTotalsSec: new Array(24).fill(0),
      },
    },
  });

  const res = computeAnalytics(
    store,
    { tasks: [], archivedTasks: [], projects: [], tags: [] },
    DEFAULT_CONFIG,
    {
      tab: 'month',
      anchorDay: '2025-01-15',
      groupBy: 'project',
      selectedProjectId: 'all',
      selectedTagId: 'all',
      startOfNextDayDiffMs: 0,
      nowMs: new Date(2026, 11, 21, 12, 0, 0).getTime(),
    },
  );
  assert.equal(res.insights.deepWorkSec, 1800);
  assert.equal(res.insights.taskSwitches, 1);
  assert.deepEqual(res.charts.hourHeatmap.days, ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun']);

  // Month tab with real sessions populates day-of-week heatmap cells
  const sessStart = Math.floor(new Date(2026, 11, 21, 10, 0, 0).getTime() / 1000);
  const resWithSess = computeAnalytics(
    makeStore([[sessStart, 1800, 't1', 'p1', 0]]),
    {
      tasks: [{ id: 't1', title: 'Task 1', projectId: 'p1', timeSpentOnDay: { '2026-12-21': 1800_000 } }],
      archivedTasks: [],
      projects: [{ id: 'p1', title: 'Alpha' }],
      tags: [],
    },
    DEFAULT_CONFIG,
    {
      tab: 'month',
      anchorDay: '2026-12-21',
      groupBy: 'project',
      selectedProjectId: 'all',
      selectedTagId: 'all',
      startOfNextDayDiffMs: 0,
      nowMs: new Date(2026, 11, 21, 12, 0, 0).getTime(),
    },
  );
  assert.ok(resWithSess.charts.hourHeatmap.cells.length > 0);
});

test('computes deep work, context switches, estimate accuracy, and peak callout', () => {
  const base = Math.floor(new Date(2026, 11, 21, 9, 0, 0).getTime() / 1000);
  const store = makeStore([
    [base, 30 * 60, 't1', 'p1', 0],
    [base + 30 * 60 + 300, 10 * 60, 't2', 'p2', 0],
    [base + 40 * 60 + 600, 40 * 60, 't1', 'p1', 0],
  ]);
  const res = computeAnalytics(
    store,
    {
      tasks: [
        { id: 't1', title: 'Task 1', projectId: 'p1', timeEstimate: 60 * 60_000, timeSpent: 70 * 60_000, timeSpentOnDay: { '2026-12-21': 70 * 60_000 } },
        { id: 't2', title: 'Task 2', projectId: 'p2', timeEstimate: 20 * 60_000, timeSpent: 10 * 60_000, timeSpentOnDay: { '2026-12-21': 10 * 60_000 } },
      ],
      archivedTasks: [],
      projects: [{ id: 'p1', title: 'Alpha' }, { id: 'p2', title: 'Beta' }],
      tags: [],
    },
    { ...DEFAULT_CONFIG, deepWorkThresholdMinutes: 25 },
    {
      tab: 'today',
      anchorDay: '2026-12-21',
      groupBy: 'project',
      selectedProjectId: 'all',
      selectedTagId: 'all',
      startOfNextDayDiffMs: 0,
      nowMs: new Date(2026, 11, 21, 12, 0, 0).getTime(),
    },
  );

  assert.equal(res.insights.taskSwitches, 2);
  assert.equal(res.insights.projectSwitches, 2);
  assert.equal(res.insights.deepWorkSec, 70 * 60);
  assert.equal(res.insights.deepWorkPct, Math.round((70 / 80) * 100));
  assert.equal(res.insights.longestSessionSec, 40 * 60);
  assert.equal(res.charts.estimateAccuracy.items.length, 2);
  assert.ok(res.insights.callouts.some((c) => c.text.includes('Peak focus window') || c.text.includes('Strong deep work')));
});

test('covers overlapping SP daily meta (sum/min/max), stdDev consistency, strong deep-work & high-switch callouts', () => {
  const d1 = new Date(2026, 11, 20, 9, 0, 0).getTime();
  const d2 = new Date(2026, 11, 21, 10, 0, 0).getTime();
  const b1 = Math.floor(d1 / 1000);
  const b2 = Math.floor(d2 / 1000);

  // Overlapping workContext + project meta for daily-only day '2026-12-19'
  const resMeta = computeAnalytics(
    makeStore([
      [b1, 30 * 60, 't1', 'p1', 0],
      [b2, 30 * 60, 't1', 'p1', 0],
    ]),
    {
      tasks: [
        {
          id: 't1',
          title: 'Task 1',
          projectId: 'p1',
          timeSpentOnDay: {
            '2026-12-19': 60 * 60_000,
            '2026-12-20': 30 * 60_000,
            '2026-12-21': 30 * 60_000,
          },
        },
      ],
      archivedTasks: [],
      projects: [
        {
          id: 'p1',
          title: 'Alpha',
          breakTime: { '2026-12-19': 300_000 },
          breakNr: { '2026-12-19': 1 },
          workStart: { '2026-12-19': new Date(2026, 11, 19, 8, 30, 0).getTime() },
          workEnd: { '2026-12-19': new Date(2026, 11, 19, 18, 0, 0).getTime() },
        },
      ],
      tags: [],
      workContextBreakTime: { '2026-12-19': 600_000 },
      workContextBreakNr: { '2026-12-19': 2 },
      workContextWorkStart: { '2026-12-19': new Date(2026, 11, 19, 9, 0, 0).getTime() },
      workContextWorkEnd: { '2026-12-19': new Date(2026, 11, 19, 17, 0, 0).getTime() },
    },
    DEFAULT_CONFIG,
    {
      tab: 'week',
      anchorDay: '2026-12-21',
      groupBy: 'project',
      selectedProjectId: 'all',
      selectedTagId: 'all',
      startOfNextDayDiffMs: 0,
      nowMs: d2 + 3600_000,
    },
  );
  assert.equal(resMeta.totals.breakSec, 900);
  assert.equal(resMeta.totals.breakCount, 3);
  assert.ok(resMeta.insights.workdaySpan.consistencyScore !== null);

  // Strong deep work callout + high context switching callout (4 sessions: 3 deep >=25m, 1 short, 3 rapid switches in ~2h)
  const s = Math.floor(new Date(2026, 11, 21, 9, 0, 0).getTime() / 1000);
  const resDeep = computeAnalytics(
    makeStore([
      [s, 30 * 60, 't1', 'p1', 0],
      [s + 1860, 30 * 60, 't2', 'p2', 0],
      [s + 3720, 30 * 60, 't1', 'p1', 0],
      [s + 5580, 10 * 60, 't2', 'p2', 0],
    ]),
    {
      tasks: [
        { id: 't1', title: 'T1', projectId: 'p1', timeSpentOnDay: { '2026-12-21': 60 * 60_000 } },
        { id: 't2', title: 'T2', projectId: 'p2', timeSpentOnDay: { '2026-12-21': 40 * 60_000 } },
      ],
      archivedTasks: [],
      projects: [{ id: 'p1', title: 'Alpha' }, { id: 'p2', title: 'Beta' }],
      tags: [],
    },
    { ...DEFAULT_CONFIG, deepWorkThresholdMinutes: 25 },
    {
      tab: 'today',
      anchorDay: '2026-12-21',
      groupBy: 'project',
      selectedProjectId: 'all',
      selectedTagId: 'all',
      startOfNextDayDiffMs: 0,
      nowMs: (s + 7200) * 1000,
    },
  );
  assert.ok(resDeep.insights.callouts.some((c) => c.text.includes('Strong deep work')));

  // High context switches (>= 4 switches/hr across 4 sessions)
  const resSwitch = computeAnalytics(
    makeStore([
      [s, 5 * 60, 't1', 'p1', 0],
      [s + 300, 5 * 60, 't2', 'p2', 0],
      [s + 600, 5 * 60, 't1', 'p1', 0],
      [s + 900, 5 * 60, 't2', 'p2', 0],
    ]),
    {
      tasks: [
        { id: 't1', title: 'T1', projectId: 'p1', timeSpentOnDay: { '2026-12-21': 10 * 60_000 } },
        { id: 't2', title: 'T2', projectId: 'p2', timeSpentOnDay: { '2026-12-21': 10 * 60_000 } },
      ],
      archivedTasks: [],
      projects: [{ id: 'p1', title: 'Alpha' }, { id: 'p2', title: 'Beta' }],
      tags: [],
    },
    DEFAULT_CONFIG,
    {
      tab: 'today',
      anchorDay: '2026-12-21',
      groupBy: 'project',
      selectedProjectId: 'all',
      selectedTagId: 'all',
      startOfNextDayDiffMs: 0,
      nowMs: (s + 3600) * 1000,
    },
  );
  assert.ok(resSwitch.insights.callouts.some((c) => c.text.includes('High context switching')));
});

test('covers all 7 new views: focusTrend, topTasks, fatigueCurve, focusRatio, workdayDrift, yearOverview, and markdownReport', () => {
  const s1 = Math.floor(new Date(2026, 11, 21, 9, 0, 0).getTime() / 1000);
  const s2 = Math.floor(new Date(2026, 11, 21, 9, 40, 0).getTime() / 1000);
  const s3 = Math.floor(new Date(2026, 11, 21, 10, 5, 0).getTime() / 1000);

  const yearRange = getRangeDays('year', '2026-12-21');
  assert.equal(yearRange.current.length, 365);
  assert.equal(yearRange.previous.length, 365);

  const store = makeStore(
    [
      [s1, 30 * 60, 't1', 'p1', 0], // deep work 30m -> 10m break
      [s2, 15 * 60, 't2', 'p2', 0], // shallow work 15m -> 10m break
      [s3, 30 * 60, 't1', 'p1', 0], // deep work 30m
      [s3 + 1800, 300, 't1', 'p1', 2], // idle discarded 5m
    ],
    {
      summaries: {
        '2026-01': {
          month: '2026-01',
          workSec: 3600,
          breakSec: 600,
          breakCount: 1,
          sessionCount: 2,
          deepWorkSec: 1800,
          contextSwitches: 1,
          byProject: { p1: 3600 },
          sessionBuckets: [0, 0, 1, 1, 0, 0, 0],
          breakBuckets: [0, 0, 1, 0, 0, 0],
          hourTotalsSec: new Array(24).fill(0),
        },
      },
    },
  );

  const sp: SpDataInput = {
    tasks: [
      {
        id: 't1',
        title: 'Build feature',
        projectId: 'p1',
        tagIds: ['tag1'],
        timeEstimate: 60 * 60_000,
        timeSpent: 60 * 60_000,
        timeSpentOnDay: { '2026-12-21': 60 * 60_000, '2026-12-19': 45 * 60_000 },
        isDone: true,
        doneOn: new Date(2026, 11, 21, 12, 0, 0).getTime(),
      },
      {
        id: 't2',
        title: 'Review PR',
        projectId: 'p2',
        tagIds: [],
        timeSpentOnDay: { '2026-12-21': 15 * 60_000 },
      },
    ],
    archivedTasks: [],
    projects: [
      {
        id: 'p1',
        title: 'Alpha',
        workStart: { '2026-12-19': new Date(2026, 11, 19, 9, 0, 0).getTime() },
        workEnd: { '2026-12-19': new Date(2026, 11, 19, 12, 0, 0).getTime() },
      },
      { id: 'p2', title: 'Beta' },
    ],
    tags: [{ id: 'tag1', title: 'Focus', color: '#8b5cf6' }],
  };

  // Year tab + tag groupBy covers monthly aggregation, summaries merge, and tag topTasks
  const yearRes = computeAnalytics(store, sp, DEFAULT_CONFIG, {
    tab: 'year',
    anchorDay: '2026-12-21',
    groupBy: 'tag',
    selectedProjectId: 'all',
    selectedTagId: 'all',
    startOfNextDayDiffMs: 0,
    nowMs: (s3 + 3600) * 1000,
  });

  assert.equal(yearRes.charts.focusTrend.labels.length, 12);
  assert.deepEqual(yearRes.charts.hourHeatmap.days, ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun']);
  assert.equal(yearRes.charts.gantt.rows.length, 7);
  assert.equal(yearRes.charts.gantt.rows[6], '2026-12-21');
  assert.ok(yearRes.charts.topTasks.items.some((x) => x.label === 'Focus'));
  assert.ok(yearRes.charts.topTasks.items.some((x) => x.label === 'Untagged'));
  assert.equal(yearRes.charts.fatigueCurve.hours.length, 24);
  assert.equal(yearRes.charts.fatigueCurve.avgBreakAfterDeepMin, 10);
  assert.equal(yearRes.charts.fatigueCurve.avgBreakAfterShallowMin, 10);
  assert.equal(yearRes.charts.focusRatio.deepWorkMin, 60);
  assert.equal(yearRes.charts.focusRatio.shallowWorkMin, 15);
  assert.equal(yearRes.charts.focusRatio.idleMin, 5);
  assert.equal(yearRes.charts.workdayDrift.labels.length, 2); // 12-19 (SP meta) + 12-21 (sessions)
  assert.equal(yearRes.charts.yearOverview.months.length, 12);
  assert.equal(yearRes.charts.yearOverview.monthTotalsMin[0], 60); // from Jan summary
  assert.equal(yearRes.insights.completedTasksCount, 1);
  assert.ok(yearRes.insights.markdownReport.includes('TimeQuantum Report — 2026'));
  assert.ok(yearRes.insights.markdownReport.includes('Top Breakdown'));

  // Week tab + project groupBy + today tab markdown label
  const weekRes = computeAnalytics(store, sp, DEFAULT_CONFIG, {
    tab: 'week',
    anchorDay: '2026-12-21',
    groupBy: 'project',
    selectedProjectId: 'all',
    selectedTagId: 'all',
    startOfNextDayDiffMs: 0,
    nowMs: (s3 + 3600) * 1000,
  });
  assert.equal(weekRes.charts.focusTrend.labels.length, 7);
  assert.ok(weekRes.charts.topTasks.items.some((x) => x.label === 'Alpha'));
  assert.ok(weekRes.insights.markdownReport.includes('→'));

  // Month tab + task groupBy markdown label
  const monthRes = computeAnalytics(store, sp, DEFAULT_CONFIG, {
    tab: 'month',
    anchorDay: '2026-12-21',
    groupBy: 'task',
    selectedProjectId: 'all',
    selectedTagId: 'all',
    startOfNextDayDiffMs: 0,
    nowMs: (s3 + 3600) * 1000,
  });
  assert.ok(monthRes.charts.topTasks.items.some((x) => x.label === 'Build feature'));
  assert.equal(monthRes.charts.gantt.rows.length, 7);
  assert.equal(monthRes.charts.gantt.rows[6], '2026-12-21');
  assert.ok(monthRes.insights.markdownReport.includes('2026-12'));

  // Today tab markdown label & no-estimate / no-top-items fallback
  const emptyToday = computeAnalytics(makeStore([]), { tasks: [], archivedTasks: [], projects: [], tags: [] }, DEFAULT_CONFIG, {
    tab: 'today',
    anchorDay: '2026-12-21',
    groupBy: 'task',
    selectedProjectId: 'all',
    selectedTagId: 'all',
    startOfNextDayDiffMs: 0,
    nowMs: (s3 + 3600) * 1000,
  });
  assert.ok(emptyToday.insights.markdownReport.includes('2026-12-21'));
  assert.equal(emptyToday.charts.topTasks.items.length, 0);
});

test('keeps local wall-clock times on Gantt and Workday Drift when startOfNextDayDiffMs is non-zero', () => {
  const offsetMs = 5 * 3600 * 1000; // 05:00 logical day rollover
  const afternoon = Math.floor(new Date(2026, 11, 21, 13, 54, 0).getTime() / 1000);
  const lateNight = Math.floor(new Date(2026, 11, 22, 1, 30, 0).getTime() / 1000); // still logical 2026-12-21

  const res = computeAnalytics(
    makeStore([
      [afternoon, 120, 't1', 'p1', 0],
      [lateNight, 1800, 't1', 'p1', 0],
    ]),
    {
      tasks: [{ id: 't1', title: 'Task 1', projectId: 'p1', timeSpentOnDay: { '2026-12-21': 1920_000 } }],
      archivedTasks: [],
      projects: [{ id: 'p1', title: 'Alpha' }],
      tags: [],
    },
    DEFAULT_CONFIG,
    {
      tab: 'today',
      anchorDay: '2026-12-21',
      groupBy: 'task',
      selectedProjectId: 'all',
      selectedTagId: 'all',
      startOfNextDayDiffMs: offsetMs,
      nowMs: (lateNight + 3600) * 1000,
    },
  );

  const workSegs = res.charts.gantt.segments.filter((s) => s.kind === 'work');
  assert.equal(workSegs.length, 2);
  assert.equal(workSegs[0].startMin, 13 * 60 + 54);
  assert.equal(formatClockFromMinutes(workSegs[0].startMin), '13:54');
  assert.equal(workSegs[1].startMin, 25 * 60 + 30);
  assert.equal(formatClockFromMinutes(workSegs[1].startMin), '01:30');
  assert.equal(res.charts.workdayDrift.startMin[0], 13 * 60 + 54);
  assert.equal(res.charts.workdayDrift.endMin[0], 26 * 60);
});
