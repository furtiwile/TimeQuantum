import assert from 'node:assert/strict';
import test from 'node:test';
import { DEFAULT_CONFIG, SessionTuple } from '../../src/domain/types';
import type { SpDataInput } from '../../src/domain/interfaces';
import { computeAnalytics } from '../../src/application/analyticsService';
import { makeStore } from './fixtures';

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
        countOnDay: { '2026-12-21': 2 },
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
  assert.equal(exercise.totalValue, 4);
  assert.equal(exercise.currentStreak, 3);
  assert.equal(exercise.bestStreak, 3);
  assert.equal(exercise.avgFocusOnActiveMin, 140);
  assert.ok(exercise.focusDeltaMin !== null && exercise.focusDeltaMin > 0);

  assert.equal(meditation.isStopwatch, true);
  assert.equal(meditation.isEnabled, false);
  assert.equal(meditation.totalValue, 30);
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

test('working vs non-working classification, conflict rules, live-vs-frozen fallback, filtering, and work_status grouping', () => {
  const base = Math.floor(new Date(2026, 11, 21, 9, 0, 0).getTime() / 1000);
  const store = makeStore(
    [
      [base, 1800, 'tWork', 'p1', 0],
      [base + 2000, 1200, 'tNonWork', 'p1', 0],
      [base + 3400, 900, 'tBoth', 'p1', 0],
      [base + 4500, 600, 'tUntagged', 'p1', 0],
      [base + 5200, 600, 'tDeleted', 'p1', 0],
    ],
    {
      taskTitles: {
        tWork: 'Build feature',
        tNonWork: 'Chores',
        tBoth: 'Mixed task',
        tUntagged: 'Plain task',
        tDeleted: 'Old task',
      },
      taskTags: {
        tWork: ['tagOff'],
        tDeleted: ['tagOff'],
      },
    },
  );
  const sp = {
    tasks: [
      { id: 'tWork', title: 'Build feature', projectId: 'p1', tagIds: ['tagWork'] },
      { id: 'tNonWork', title: 'Chores', projectId: 'p1', tagIds: ['tagOff'] },
      { id: 'tBoth', title: 'Mixed task', projectId: 'p1', tagIds: ['tagWork', 'tagOff'] },
      { id: 'tUntagged', title: 'Plain task', projectId: 'p1', tagIds: [] },
    ],
    archivedTasks: [],
    projects: [{ id: 'p1', title: 'Alpha' }],
    tags: [
      { id: 'tagWork', title: 'Work' },
      { id: 'tagOff', title: 'Personal' },
    ],
  };
  const nowMs = new Date(2026, 11, 21, 18, 0).getTime();

  const allRes = computeAnalytics(store, sp, DEFAULT_CONFIG, {
    tab: 'today',
    anchorDay: '2026-12-21',
    groupBy: 'work_status',
    selectedProjectId: 'all',
    selectedTagId: 'all',
    selectedWorkMode: 'all',
    workingTagIds: ['tagWork'],
    nonWorkingTagIds: ['tagOff'],
    defaultWorkClassification: 'working',
    workTagConflictRule: 'working_wins',
    nonWorkGanttStyle: 'hollow',
    startOfNextDayDiffMs: 0,
    nowMs,
  });
  assert.equal(allRes.totals.workSec, 5100);
  assert.equal(allRes.charts.gantt.nonWorkStyle, 'hollow');
  const workingItem = allRes.charts.topTasks.items.find((i) => i.id === 'working');
  const nonWorkingItem = allRes.charts.topTasks.items.find((i) => i.id === 'non_working');
  assert.equal(workingItem?.totalMin, 55);
  assert.equal(nonWorkingItem?.totalMin, 30);
  assert.equal(allRes.charts.gantt.segments.find((s) => s.taskId === 'tNonWork')?.isNonWork, true);

  const actRes = computeAnalytics(store, sp, DEFAULT_CONFIG, {
    tab: 'activity',
    period: 'today',
    anchorDay: '2026-12-21',
    groupBy: 'work_status',
    selectedProjectId: 'all',
    selectedTagId: 'all',
    selectedWorkMode: 'all',
    workingTagIds: ['tagWork'],
    nonWorkingTagIds: ['tagOff'],
    defaultWorkClassification: 'working',
    workTagConflictRule: 'working_wins',
    nonWorkGanttStyle: 'hollow',
    startOfNextDayDiffMs: 0,
    nowMs,
  });
  assert.equal(actRes.activityLog.find((e) => e.taskId === 'tWork')?.isNonWork, false);
  assert.equal(actRes.activityLog.find((e) => e.taskId === 'tNonWork')?.isNonWork, true);
  assert.equal(actRes.activityLog.find((e) => e.taskId === 'tDeleted')?.isNonWork, true);

  const strictWorking = computeAnalytics(store, sp, DEFAULT_CONFIG, {
    tab: 'today',
    anchorDay: '2026-12-21',
    groupBy: 'project',
    selectedProjectId: 'all',
    selectedTagId: 'all',
    selectedWorkMode: 'working',
    workingTagIds: ['tagWork'],
    nonWorkingTagIds: ['tagOff'],
    defaultWorkClassification: 'non_working',
    workTagConflictRule: 'non_working_wins',
    startOfNextDayDiffMs: 0,
    nowMs,
  });
  assert.equal(strictWorking.totals.workSec, 1800);
  assert.equal(strictWorking.totals.sessionCount, 1);

  const strictNonWorking = computeAnalytics(store, sp, DEFAULT_CONFIG, {
    tab: 'today',
    anchorDay: '2026-12-21',
    groupBy: 'project',
    selectedProjectId: 'all',
    selectedTagId: 'all',
    selectedWorkMode: 'non_working',
    workingTagIds: ['tagWork'],
    nonWorkingTagIds: ['tagOff'],
    defaultWorkClassification: 'non_working',
    workTagConflictRule: 'non_working_wins',
    startOfNextDayDiffMs: 0,
    nowMs,
  });
  assert.equal(strictNonWorking.totals.workSec, 3300);
  assert.equal(strictNonWorking.totals.sessionCount, 4);
});

test('project classification applies to untagged tasks and explicit tags override projects', () => {
  const base = Math.floor(new Date(2026, 11, 21, 9, 0, 0).getTime() / 1000);
  const store = makeStore(
    [
      [base, 1800, 'tProjWork', 'pWork', 0],
      [base + 2000, 1200, 'tProjWorkOverride', 'pWork', 0],
      [base + 3400, 900, 'tProjOff', 'pOff', 0],
      [base + 4500, 600, 'tProjOffOverride', 'pOff', 0],
    ],
    {
      taskTitles: {
        tProjWork: 'Untagged work',
        tProjWorkOverride: 'Break inside work',
        tProjOff: 'Untagged personal',
        tProjOffOverride: 'Deep work inside personal',
      },
      projectTitles: { pWork: 'Work', pOff: 'Personal' },
    },
  );
  const sp = {
    tasks: [
      { id: 'tProjWork', title: 'Untagged work', projectId: 'pWork', tagIds: [] },
      { id: 'tProjWorkOverride', title: 'Break inside work', projectId: 'pWork', tagIds: ['tagOff'] },
      { id: 'tProjOff', title: 'Untagged personal', projectId: 'pOff', tagIds: [] },
      { id: 'tProjOffOverride', title: 'Deep work inside personal', projectId: 'pOff', tagIds: ['tagWork'] },
    ],
    archivedTasks: [],
    projects: [
      { id: 'pWork', title: 'Work' },
      { id: 'pOff', title: 'Personal' },
    ],
    tags: [
      { id: 'tagWork', title: 'Deep' },
      { id: 'tagOff', title: 'Break' },
    ],
  };
  const nowMs = new Date(2026, 11, 21, 18, 0).getTime();

  const grouped = computeAnalytics(store, sp, DEFAULT_CONFIG, {
    tab: 'today',
    anchorDay: '2026-12-21',
    groupBy: 'work_status',
    selectedProjectId: 'all',
    selectedTagId: 'all',
    selectedWorkMode: 'all',
    workingProjectIds: ['pWork'],
    nonWorkingProjectIds: ['pOff'],
    workingTagIds: ['tagWork'],
    nonWorkingTagIds: ['tagOff'],
    defaultWorkClassification: 'working',
    workTagConflictRule: 'working_wins',
    startOfNextDayDiffMs: 0,
    nowMs,
  });
  assert.equal(grouped.charts.topTasks.items.find((i) => i.id === 'working')?.totalMin, 40);
  assert.equal(grouped.charts.topTasks.items.find((i) => i.id === 'non_working')?.totalMin, 35);

  const onlyWork = computeAnalytics(store, sp, DEFAULT_CONFIG, {
    tab: 'today',
    anchorDay: '2026-12-21',
    groupBy: 'project',
    selectedProjectId: 'all',
    selectedTagId: 'all',
    selectedWorkMode: 'working',
    workingProjectIds: ['pWork'],
    nonWorkingProjectIds: ['pOff'],
    workingTagIds: ['tagWork'],
    nonWorkingTagIds: ['tagOff'],
    defaultWorkClassification: 'working',
    workTagConflictRule: 'working_wins',
    startOfNextDayDiffMs: 0,
    nowMs,
  });
  assert.equal(onlyWork.totals.workSec, 2400);
  assert.equal(onlyWork.totals.sessionCount, 2);

  const onlyNonWork = computeAnalytics(store, sp, DEFAULT_CONFIG, {
    tab: 'today',
    anchorDay: '2026-12-21',
    groupBy: 'project',
    selectedProjectId: 'all',
    selectedTagId: 'all',
    selectedWorkMode: 'non_working',
    workingProjectIds: ['pWork'],
    nonWorkingProjectIds: ['pOff'],
    workingTagIds: ['tagWork'],
    nonWorkingTagIds: ['tagOff'],
    defaultWorkClassification: 'working',
    workTagConflictRule: 'working_wins',
    startOfNextDayDiffMs: 0,
    nowMs,
  });
  assert.equal(onlyNonWork.totals.workSec, 2100);
  assert.equal(onlyNonWork.totals.sessionCount, 2);
});

test('habit streaks preserve yesterday streak before today check-in, reset when missed both days, and sanitize negative/NaN counts', () => {
  const store = makeStore([], {
    habits: {
      hYesterday: {
        id: 'hYesterday',
        title: 'Yesterday Streak',
        type: 'ClickCounter',
        countOnDay: { '2026-12-18': 1, '2026-12-19': 1, '2026-12-20': 1 },
      },
      hBroken: {
        id: 'hBroken',
        title: 'Broken Streak',
        type: 'ClickCounter',
        countOnDay: { '2026-12-18': 1, '2026-12-19': 1 },
      },
      hSanitized: {
        id: 'hSanitized',
        title: 'Dirty Counts',
        type: 'ClickCounter',
        countOnDay: { '2026-12-21': -5, '2026-12-20': Number.NaN, '2026-12-19': 2 },
      },
    },
  });

  const res = computeAnalytics(
    store,
    { tasks: [], archivedTasks: [], projects: [], tags: [], simpleCounters: {} },
    DEFAULT_CONFIG,
    {
      tab: 'habits',
      period: 'week',
      anchorDay: '2026-12-21',
      groupBy: 'project',
      selectedProjectId: 'all',
      selectedTagId: 'all',
      startOfNextDayDiffMs: 0,
      nowMs: new Date(2026, 11, 21, 12, 0).getTime(),
    },
  );

  const y = res.charts.habits.items.find((h) => h.id === 'hYesterday')!;
  const broken = res.charts.habits.items.find((h) => h.id === 'hBroken')!;
  const dirty = res.charts.habits.items.find((h) => h.id === 'hSanitized')!;

  assert.equal(y.currentStreak, 3);
  assert.equal(broken.currentStreak, 0);
  assert.equal(broken.bestStreak, 2);
  assert.equal(dirty.totalValue, 2);
  assert.ok(dirty.values.every((v) => Number.isFinite(v) && v >= 0));
});
