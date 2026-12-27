import assert from 'node:assert/strict';
import test from 'node:test';
import { DEFAULT_CONFIG, SessionTuple } from '../../src/domain/types';
import type { SpDataInput } from '../../src/domain/interfaces';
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
  minuteOfDay,
} from '../../src/domain/time';
import { computeAnalytics, deriveHybridBreaks, getLeafTasks } from '../../src/application/analyticsService';
import { makeStore } from './fixtures';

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
    projects: [
      {
        id: 'p1',
        title: 'Alpha',
        breakTime: { '2026-12-21': 600_000 },
        breakNr: { '2026-12-21': 2 },
        workStart: { '2026-12-21': new Date(2026, 11, 21, 9, 0, 0).getTime() },
        workEnd: { '2026-12-21': new Date(2026, 11, 21, 17, 0, 0).getTime() },
      },
    ],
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
  assert.equal(activeOnly.insights.workdaySpan.daysSampled, 0);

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

  const sp: SpDataInput = {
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
  };

  const res = computeAnalytics(store, sp, DEFAULT_CONFIG, {
    tab: 'today',
    anchorDay: '2026-12-21',
    groupBy: 'tag',
    selectedProjectId: 'all',
    selectedTagId: 'all',
    startOfNextDayDiffMs: 0,
    nowMs: (base + 10800) * 1000,
  });

  assert.equal(res.charts.gantt.isLive, true);
  assert.ok(res.charts.gantt.segments.some((s) => s.kind === 'idle'));
  assert.ok(res.charts.gantt.segments.some((s) => s.kind === 'live'));
  assert.ok(res.charts.gantt.segments.some((s) => s.kind === 'break'));

  const actRes = computeAnalytics(store, sp, DEFAULT_CONFIG, {
    tab: 'activity',
    anchorDay: '2026-12-21',
    groupBy: 'tag',
    selectedProjectId: 'all',
    selectedTagId: 'all',
    startOfNextDayDiffMs: 0,
    nowMs: (base + 10800) * 1000,
  });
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

test('resolves subtask parent titles and notes indicators on Gantt and Activity Log', () => {
  const s = Math.floor(new Date(2026, 11, 21, 10, 0, 0).getTime() / 1000);
  const store = makeStore([[s, 1800, 'sub1', 'p1', 0]], {
    taskTitles: { parent1: 'Launch Plan', sub1: 'Write announcement' },
    taskParents: { sub1: 'parent1' },
    taskNotes: { sub1: 'Draft saved note' },
  });
  const sp: SpDataInput = {
    tasks: [{ id: 'sub1', title: 'Write announcement', parentId: 'parent1', projectId: 'p1', timeSpentOnDay: { '2026-12-21': 1800_000 } }],
    archivedTasks: [],
    projects: [{ id: 'p1', title: 'Alpha' }],
    tags: [],
  };
  const res = computeAnalytics(store, sp, DEFAULT_CONFIG, {
    tab: 'today',
    anchorDay: '2026-12-21',
    groupBy: 'project',
    selectedProjectId: 'all',
    selectedTagId: 'all',
    startOfNextDayDiffMs: 0,
    nowMs: (s + 3600) * 1000,
  });
  const seg = res.charts.gantt.segments.find((x) => x.kind === 'work')!;
  assert.equal(seg.parentTitle, 'Launch Plan');
  assert.equal(seg.hasNotes, true);
  const actRes = computeAnalytics(store, sp, DEFAULT_CONFIG, {
    tab: 'activity',
    anchorDay: '2026-12-21',
    groupBy: 'project',
    selectedProjectId: 'all',
    selectedTagId: 'all',
    startOfNextDayDiffMs: 0,
    nowMs: (s + 3600) * 1000,
  });
  assert.equal(actRes.activityLog[0].parentTitle, 'Launch Plan');
  assert.equal(actRes.activityLog[0].hasNotes, true);
});

test('keeps local wall-clock times on Gantt and Workday Drift when startOfNextDayDiffMs is non-zero', () => {
  const offsetMs = 5 * 3600 * 1000;
  const afternoon = Math.floor(new Date(2026, 11, 21, 13, 54, 0).getTime() / 1000);
  const lateNight = Math.floor(new Date(2026, 11, 22, 1, 30, 0).getTime() / 1000);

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

test('minuteOfDay stays wall-clock accurate and rolled-up month summaries populate derived KPIs', () => {
  const nineAm = new Date(2026, 2, 29, 9, 15, 0).getTime();
  assert.equal(Math.round(minuteOfDay(nineAm, '2026-03-29')), 9 * 60 + 15);
  const nextDayOneAm = new Date(2026, 2, 30, 1, 0, 0).getTime();
  assert.equal(Math.round(minuteOfDay(nextDayOneAm, '2026-03-29')), 25 * 60);

  const store = makeStore([], {
    summaries: {
      '2026-01': {
        month: '2026-01',
        workSec: 7200,
        breakSec: 600,
        breakCount: 2,
        sessionCount: 4,
        deepWorkSec: 3600,
        contextSwitches: 6,
        byProject: { p1: 7200 },
        sessionBuckets: [0, 1, 1, 1, 1, 0, 0],
        breakBuckets: [0, 1, 1, 0, 0, 0],
        hourTotalsSec: new Array(24).fill(0),
      },
    },
  });
  const res = computeAnalytics(store, { tasks: [], archivedTasks: [], projects: [{ id: 'p1', title: 'Alpha' }], tags: [] }, DEFAULT_CONFIG, {
    tab: 'month',
    anchorDay: '2026-01-15',
    groupBy: 'project',
    selectedProjectId: 'all',
    selectedTagId: 'all',
    startOfNextDayDiffMs: 0,
    nowMs: new Date(2026, 11, 27, 12, 0).getTime(),
  });
  assert.equal(res.totals.sessionCount, 4);
  assert.equal(res.totals.breakSec, 600);
  assert.equal(res.totals.breakCount, 2);
  assert.equal(res.insights.deepWorkPct, 50);
  assert.equal(res.insights.switchesPerHour, 3);
  assert.equal(res.totals.avgSessionSec, 1800);
});
