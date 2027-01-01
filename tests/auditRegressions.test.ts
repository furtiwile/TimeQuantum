import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import {
  DEFAULT_CONFIG,
  DEFAULT_PREFS,
  DEFAULT_TOGGLES,
  SESSION_KIND,
} from '../src/domain/types';
import { createEmptyDeviceBlob } from '../src/domain/config';
import { hashValue64 } from '../src/domain/hash';
import { formatDurationMinutes } from '../src/domain/time';
import { computeAnalytics } from '../src/application/analyticsService';
import { closeActiveSession } from '../src/application/tracking/sessionLogger';
import {
  applyHabitEditToBlob,
  findAvailableTimeSlots,
  mergeSessionsInBlob,
  splitSessionInBlob,
} from '../src/application/tracking/sessionEditor';
import { mergeHabits } from '../src/application/storage/habitStore';
import { extractExpiredToYearlyArchives } from '../src/application/storage/yearlyArchive';
import { computeMonthlySummaryForSessions } from '../src/application/storage/retentionService';
import { buildBackupPayload, mergeBackupIntoBlob } from '../src/application/storage/backupService';
import { buildSessionsCsv } from '../src/application/storage/exportService';
import { buildGanttOption } from '../src/infrastructure/echarts/ganttChart';
import { makeStore } from './analytics/fixtures';

function ts(dayKey: string, h: number, m = 0): number {
  const [y, mo, d] = dayKey.split('-').map(Number);
  return Math.floor(new Date(y, mo - 1, d, h, m, 0, 0).getTime() / 1000);
}

const lightTheme = {
  isDark: false,
  bg: '#fff',
  cardBg: '#fff',
  text: '#111',
  textMuted: '#666',
  divider: '#ddd',
  primary: '#3b82f6',
  success: '#10b981',
  warning: '#f59e0b',
  danger: '#ef4444',
  fontFamily: 'system-ui',
};

test('config-schema.json stays in parity with DEFAULT_CONFIG and manifest.json matches package.json version', () => {
  const root = process.cwd();
  const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')) as { version: string };
  const manifest = JSON.parse(fs.readFileSync(path.join(root, 'manifest.json'), 'utf8')) as {
    version: string;
    permissions: string[];
  };
  const schema = JSON.parse(fs.readFileSync(path.join(root, 'config-schema.json'), 'utf8')) as {
    additionalProperties?: boolean;
    properties: Record<string, { default?: unknown }>;
  };

  assert.equal(manifest.version, pkg.version);
  assert.ok(manifest.permissions.includes('updateTask'), 'manifest.json must declare updateTask permission');
  assert.equal(schema.additionalProperties, undefined);
  const schemaKeys = Object.keys(schema.properties).sort();
  const configKeys = Object.keys(DEFAULT_CONFIG).sort();
  assert.deepEqual(schemaKeys, configKeys);
  for (const key of configKeys) {
    assert.equal(
      schema.properties[key].default,
      (DEFAULT_CONFIG as unknown as Record<string, unknown>)[key],
      `Schema default mismatch for ${key}`,
    );
  }
});

test('hashValue64 distinguishes nested object boundaries, Sets, and Maps; formatDurationMinutes handles negative values', () => {
  assert.notEqual(hashValue64({ a: { b: 1 } }), hashValue64({ a: {}, b: 1 }));
  assert.notEqual(hashValue64(new Set([1, 2])), hashValue64(new Set([1, 3])));
  assert.notEqual(hashValue64(new Map([['a', 1]])), hashValue64(new Map([['a', 2]])));
  assert.equal(formatDurationMinutes(-90), '-1h 30m');
  assert.equal(formatDurationMinutes(-45), '-45m');
});

test('analytics fixes: Month periodGoalMin, live session non-double-count, filtered breaks, future-day streak, MTD pacing, taskRepeatCfgIds', () => {
  // 1. Month periodGoalMin uses elapsed calendar days, not only activeDays, and MTD pacing activates mid-month
  const s1 = ts('2026-06-02', 9, 0);
  const sPrev = ts('2026-05-02', 9, 0);
  const sPrevLate = ts('2026-05-28', 9, 0); // Outside May 1..15 paced window
  const sFuture = ts('2026-06-20', 9, 0);
  const store = makeStore(
    [
      [sPrev, 3600, 'tPrev', 'p1', SESSION_KIND.WORK],
      [sPrevLate, 7200, 'tPrev2', 'p1', SESSION_KIND.WORK],
      [s1, 3600, 't1', 'p1', SESSION_KIND.WORK],
      [sFuture, 3600, 'tFuture', 'p1', SESSION_KIND.WORK],
    ],
    {
      taskTitles: { t1: 'Alpha', tPrev: 'Prev', tPrev2: 'Late', tFuture: 'Future' },
      projectTitles: { p1: 'Core' },
      dailyGoals: { '2026-06-14': 30, '2026-06-15': 30, '2026-06-20': 30 },
      habits: {
        h1: { id: 'h1', title: 'Walk', type: 'ClickCounter', isEnabled: true, countOnDay: { '2026-06-02': 1 } },
      },
    },
  );
  const nowMidJune = ts('2026-06-15', 14, 0) * 1000;
  const monthRes = computeAnalytics(
    store,
    { tasks: [], archivedTasks: [], projects: [{ id: 'p1', title: 'Core' }], tags: [] },
    { ...DEFAULT_CONFIG, dailyGoalMinutes: 60 },
    {
      tab: 'month',
      anchorDay: '2026-06-15',
      groupBy: 'project',
      selectedProjectId: 'all',
      selectedTagId: 'all',
      startOfNextDayDiffMs: 0,
      nowMs: nowMidJune,
      toggles: { ...DEFAULT_TOGGLES },
    },
  );
  // 15 elapsed days in June 2026 -> 15 * 60 = 900m (NOT 1 activeDay * 60 = 60m)
  assert.ok(monthRes.totals.periodGoalMin >= 900, `Expected periodGoalMin >= 900, got ${monthRes.totals.periodGoalMin}`);
  assert.equal(monthRes.insights.periodComparison.isPaced, true);
  assert.equal(monthRes.insights.periodComparison.pacedDays, 15);
  // Previous paced total should include May 2 (3600s) and exclude May 28 (7200s)
  assert.equal(monthRes.insights.periodComparison.previousWorkSec, 3600);
  // Future day (2026-06-20) must not count toward goalHistory currentStreak
  assert.equal(monthRes.charts.goalHistory.currentStreak, 0);

  // 2. Live active session is not double-counted and does not trigger false dailyOnlyDays
  const liveStartMs = ts('2026-06-15', 10, 0) * 1000;
  const liveNowMs = ts('2026-06-15', 10, 30) * 1000;
  const liveStore = makeStore([], {
    activeSession: {
      taskId: 'tLive',
      taskTitle: 'Live Coding',
      projectId: 'p1',
      projectTitle: 'Core',
      startMs: liveStartMs,
      startTimeSpentMs: 0,
      lastHeartbeatMs: liveNowMs,
      dayKey: '2026-06-15',
    },
  });
  const liveRes = computeAnalytics(
    liveStore,
    {
      tasks: [{ id: 'tLive', title: 'Live Coding', projectId: 'p1', timeSpentOnDay: { '2026-06-15': 1800_000 } }],
      archivedTasks: [],
      projects: [{ id: 'p1', title: 'Core' }],
      tags: [],
    },
    DEFAULT_CONFIG,
    {
      tab: 'today',
      anchorDay: '2026-06-15',
      groupBy: 'project',
      selectedProjectId: 'all',
      selectedTagId: 'all',
      startOfNextDayDiffMs: 0,
      nowMs: liveNowMs,
      toggles: { ...DEFAULT_TOGGLES },
    },
  );
  assert.equal(liveRes.totals.workSec, 1800);
  assert.equal(liveRes.dailyOnlyDayCount, 0);
  assert.equal(liveRes.charts.gantt.segments.length, 1);
  assert.equal(liveRes.charts.gantt.segments[0].kind, 'live');
  assert.equal(liveRes.charts.gantt.segments[0].label, 'Live Coding');

  // 3. Filtered views do not fabricate fake breaks across another project's work
  const filteredStore = makeStore([
    [ts('2026-06-15', 9, 0), 3600, 'tA1', 'pA', SESSION_KIND.WORK],
    [ts('2026-06-15', 10, 0), 1800, 'tB1', 'pB', SESSION_KIND.WORK],
    [ts('2026-06-15', 10, 30), 3600, 'tA2', 'pA', SESSION_KIND.WORK],
  ]);
  const filteredRes = computeAnalytics(
    filteredStore,
    { tasks: [], archivedTasks: [], projects: [{ id: 'pA', title: 'A' }, { id: 'pB', title: 'B' }], tags: [] },
    DEFAULT_CONFIG,
    {
      tab: 'today',
      anchorDay: '2026-06-15',
      groupBy: 'project',
      selectedProjectId: 'pA',
      selectedTagId: 'all',
      startOfNextDayDiffMs: 0,
      nowMs: ts('2026-06-15', 12, 0) * 1000,
      toggles: { ...DEFAULT_TOGGLES },
    },
  );
  assert.equal(filteredRes.totals.breakSec, 0);

  // 4. taskRepeatCfgIds snapshot groups recurring tasks even when live task is deleted
  const recStore = makeStore(
    [
      [ts('2026-06-15', 9, 0), 1800, 'tRec1', 'p1', SESSION_KIND.WORK],
      [ts('2026-06-15', 10, 0), 1800, 'tRec2', 'p1', SESSION_KIND.WORK],
    ],
    {
      taskTitles: { tRec1: 'Standup', tRec2: 'Standup' },
      taskRepeatCfgIds: { tRec1: 'rcfg_standup', tRec2: 'rcfg_standup' },
    },
  );
  const recRes = computeAnalytics(
    recStore,
    { tasks: [], archivedTasks: [], projects: [], tags: [] },
    { ...DEFAULT_CONFIG, groupRecurringTasks: true },
    {
      tab: 'today',
      anchorDay: '2026-06-15',
      groupBy: 'task',
      selectedProjectId: 'all',
      selectedTagId: 'all',
      startOfNextDayDiffMs: 0,
      nowMs: ts('2026-06-15', 12, 0) * 1000,
      toggles: { ...DEFAULT_TOGGLES },
    },
  );
  assert.equal(recRes.charts.dailyBars.series.length, 1);
  assert.equal(recRes.charts.dailyBars.series[0].valuesMin[0], 60);
});

test('crash recovery preserves WORK instead of discarding as IDLE_DISCARDED when closedTask.timeSpent is stale', () => {
  const blob = createEmptyDeviceBlob('dev1');
  const startMs = ts('2026-06-15', 9, 0) * 1000;
  const endMs = ts('2026-06-15', 9, 45) * 1000;
  blob.activeSession = {
    taskId: 't1',
    taskTitle: 'Deep Work',
    projectId: 'p1',
    projectTitle: 'Core',
    startMs,
    startTimeSpentMs: 0,
    lastHeartbeatMs: endMs,
    dayKey: '2026-06-15',
  };
  // Stale SP task snapshot with timeSpent=0 during crash recovery
  closeActiveSession(blob, endMs, { id: 't1', title: 'Deep Work', timeSpent: 0 }, DEFAULT_CONFIG, true);
  assert.equal(blob.sessions.length, 1);
  assert.equal(blob.sessions[0][4], SESSION_KIND.WORK);
  assert.equal(blob.sessions[0][1], 2700);
});

test('sessionEditor honors startOfNextDayDiffMs, sourceTitles on split/merge, and habitEditUpdatedAt LWW', () => {
  const diffMs = 4 * 3_600_000; // 04:00 logical day rollover
  const lateNightSec = ts('2026-06-16', 1, 0); // Belongs to logical day 2026-06-15
  const slots = findAvailableTimeSlots(
    [[lateNightSec, 3600, 't1', 'p1', SESSION_KIND.WORK]],
    '2026-06-15',
    diffMs,
    ts('2026-06-16', 3, 0) * 1000,
  );
  assert.ok(slots.some((s) => s.startSec === lateNightSec + 3600));

  // sourceTitles preserved when splitting a remote session
  const blob = createEmptyDeviceBlob('dev1');
  const remoteSession: [number, number, string, string, 0] = [ts('2026-06-15', 9, 0), 3600, 'tRemote', 'pRemote', 0];
  const remoteKey = `${remoteSession[0]}:${remoteSession[1]}:tRemote:0`;
  const splitOk = splitSessionInBlob(blob, remoteKey, remoteSession[0] + 1800, 0, [remoteSession], {
    taskTitles: { tRemote: 'Remote Task' },
    projectTitles: { pRemote: 'Remote Project' },
  });
  assert.equal(splitOk, true);
  assert.equal(blob.taskTitles.tRemote, 'Remote Task');
  assert.equal(blob.projectTitles.pRemote, 'Remote Project');

  // mergeSessionsInBlob preserves sourceTitles too
  const blob2 = createEmptyDeviceBlob('dev2');
  const sA: [number, number, string, string, 0] = [ts('2026-06-15', 9, 0), 1800, 'tR2', 'pR2', 0];
  const sB: [number, number, string, string, 0] = [ts('2026-06-15', 9, 30), 1800, 'tR2', 'pR2', 0];
  const mergeOk = mergeSessionsInBlob(
    blob2,
    `${sA[0]}:${sA[1]}:tR2:0`,
    `${sB[0]}:${sB[1]}:tR2:0`,
    [sA, sB],
    { taskTitles: { tR2: 'Merged Task' }, projectTitles: { pR2: 'Merged Proj' } },
  );
  assert.equal(mergeOk, true);
  assert.equal(blob2.taskTitles.tR2, 'Merged Task');

  // LWW habitEditUpdatedAt allows explicit decrement to beat older higher count
  const bOld = createEmptyDeviceBlob('devOld');
  bOld.habits = { h1: { id: 'h1', title: 'Water', type: 'ClickCounter', isEnabled: true, countOnDay: { '2026-06-15': 8 } } };
  bOld.habitEditUpdatedAt = { h1: { '2026-06-15': 1000 } };

  const bNew = createEmptyDeviceBlob('devNew');
  applyHabitEditToBlob(bNew, { habitId: 'h1', title: 'Water', dayKey: '2026-06-15', value: 2 });
  assert.ok((bNew.habitEditUpdatedAt?.h1?.['2026-06-15'] ?? 0) > 1000);

  const { merged: mergedHabits } = mergeHabits(
    bOld.habits!,
    bNew.habits!,
    undefined,
    bOld.habitEditUpdatedAt,
    bNew.habitEditUpdatedAt,
  );
  assert.equal(mergedHabits.h1.countOnDay['2026-06-15'], 2);
});

test('archived notes preservation, authoritative archive summaries, backup re-import idempotency, and CSV injection escaping', () => {
  const blob = createEmptyDeviceBlob('dev1');
  const oldSec = ts('2024-03-10', 9, 30); // Spans 9:30 -> 11:00 (cross-hour)
  blob.sessions = [[oldSec, 5400, 'tOld', 'p1', SESSION_KIND.WORK]];
  blob.taskTitles = { tOld: 'Legacy Task' };
  blob.taskRepeatCfgIds = { tOld: 'rcfg_old' };

  const byYear = extractExpiredToYearlyArchives(
    blob,
    DEFAULT_CONFIG,
    ts('2026-06-15', 12, 0) * 1000,
    0,
    { tOld: 'Preserved archive note' },
  );
  assert.equal(byYear.get('2024')?.taskNotes?.tOld, 'Preserved archive note');
  assert.equal(byYear.get('2024')?.taskRepeatCfgIds?.tOld, 'rcfg_old');

  // Authoritative monthly summary slices 9:30-11:00 cleanly across hours 9 and 10
  const summariesByMonth = computeMonthlySummaryForSessions(blob.sessions, DEFAULT_CONFIG, 0);
  const summary = summariesByMonth['2024-03'];
  assert.equal(summary.workSec, 5400);
  assert.equal(summary.hourTotalsSec[9], 1800);
  assert.equal(summary.hourTotalsSec[10], 3600);

  // Backup restore onto a fresh device falls back to payload.summaries only for summary-only months (no double-counting)
  const zeroHours = Array.from({ length: 24 }, () => 0);
  const junSummary = {
    month: '2026-06',
    workSec: 3600,
    breakSec: 0,
    sessionCount: 1,
    breakCount: 0,
    deepWorkSec: 3600,
    contextSwitches: 0,
    byProject: { p1: 3600 },
    hourTotalsSec: [...zeroHours],
    sessionBuckets: [0, 0, 0, 0, 1, 0],
    breakBuckets: [0, 0, 0, 0, 0],
  };
  const janSummary = {
    month: '2024-01',
    workSec: 7200,
    breakSec: 0,
    sessionCount: 2,
    breakCount: 0,
    deepWorkSec: 7200,
    contextSwitches: 0,
    byProject: { p1: 7200 },
    hourTotalsSec: [...zeroHours],
    sessionBuckets: [0, 0, 0, 0, 2, 0],
    breakBuckets: [0, 0, 0, 0, 0],
  };
  const store = makeStore([[ts('2026-06-15', 9, 0), 3600, 'tNew', 'p1', SESSION_KIND.WORK]], {
    summaries: { '2026-06': junSummary, '2024-01': janSummary },
    summariesByDevice: { origDev: { '2026-06': junSummary, '2024-01': janSummary } },
  });
  const payload = buildBackupPayload(store, Date.now(), DEFAULT_PREFS);
  const freshDevice = createEmptyDeviceBlob('brandNewDev');
  mergeBackupIntoBlob(freshDevice, payload, 0);
  assert.equal(freshDevice.summaries['2026-06'], undefined);
  assert.equal(freshDevice.summaries['2024-01']?.workSec, 7200);

  // CSV formula injection neutralization
  const csv = buildSessionsCsv(
    [[ts('2026-06-15', 9, 0), 600, 'tFormula', 'p1', SESSION_KIND.WORK]],
    { tFormula: '=CMD|"/C calc"!A0' },
    { p1: '+SUM(A1:A2)' },
    0,
  );
  assert.ok(csv.includes("'=CMD"));
  assert.ok(csv.includes("'+SUM(A1:A2)"));
});

test('Gantt chart tooltips distinguish work, stored break, derived break, idle, and live segments', () => {
  const opt = buildGanttOption(
    {
      rows: ['2026-06-15'],
      minMinute: 540,
      maxMinute: 720,
      isLive: true,
      segments: [
        { dayKey: '2026-06-15', rowIndex: 0, startMin: 540, endMin: 570, durationSec: 1800, startSec: 1000, endSec: 2800, rawDurationSec: 1800, sessionKey: '1000:1800:t1:0', kind: 'work', label: 'Work', projectId: 'p1', color: '#3b82f6', taskId: 't1', hasNotes: false },
        { dayKey: '2026-06-15', rowIndex: 0, startMin: 570, endMin: 585, durationSec: 900, startSec: 2800, endSec: 3700, rawDurationSec: 900, sessionKey: '2800:900::1', kind: 'break', label: 'Break', projectId: '', color: '#999', taskId: '' },
        { dayKey: '2026-06-15', rowIndex: 0, startMin: 585, endMin: 600, durationSec: 900, startSec: 3700, endSec: 4600, rawDurationSec: 900, sessionKey: '', kind: 'break', label: 'Gap', projectId: '', color: '#999', taskId: '' },
        { dayKey: '2026-06-15', rowIndex: 0, startMin: 600, endMin: 615, durationSec: 900, startSec: 4600, endSec: 5500, rawDurationSec: 900, sessionKey: '4600:900:t1:2', kind: 'idle', label: 'Idle', projectId: 'p1', color: '#999', taskId: 't1' },
        { dayKey: '2026-06-15', rowIndex: 0, startMin: 615, endMin: 645, durationSec: 1800, startSec: 5500, endSec: 7300, rawDurationSec: 1800, sessionKey: '', kind: 'live', label: 'Active', projectId: 'p1', color: '#10b981', taskId: 't2', hasNotes: true },
      ],
    },
    lightTheme,
  ) as {
    tooltip: { formatter: (p: { value?: Array<number | string> }) => string };
    series: Array<{ data: Array<{ value: Array<number | string> }> }>;
  };

  const tips = opt.series[0].data.map((d) => opt.tooltip.formatter({ value: d.value }));
  assert.ok(tips[0].includes('Click to edit'));
  assert.ok(tips[1].includes('Click to edit break'));
  assert.ok(tips[2].includes('Click to fill or convert gap'));
  assert.ok(tips[3].includes('Click to recover or delete idle'));
  assert.ok(tips[4].includes('(live)') && tips[4].includes('Click to view notes'));
});

test('handleGanttEmptySlotClick clamps against cross-midnight sessions and active live session', async () => {
  const { createActionController } = await import('../src/entrypoints/ui/controllers/actionController');
  const { createUiStore } = await import('../src/entrypoints/ui/state/uiStore');
  const { createPowerPreset } = await import('../src/domain/config');

  const elements = new Map<string, Record<string, unknown>>();
  const makeFakeEl = (id = '', tag = 'DIV'): Record<string, unknown> => {
    const attrs = new Map<string, string>();
    const children: Array<Record<string, unknown>> = [];
    const el: Record<string, unknown> = {
      id,
      tagName: tag.toUpperCase(),
      children,
      value: '',
      textContent: '',
      innerHTML: '',
      hidden: false,
      disabled: false,
      open: false,
      type: '',
      title: '',
      className: '',
      dataset: {} as Record<string, string>,
      style: {} as Record<string, string>,
      classList: { add() {}, remove() {}, toggle() {}, contains: () => false },
      addEventListener() {},
      removeEventListener() {},
      setAttribute(k: string, v: string) { attrs.set(k, v); },
      getAttribute(k: string) { return attrs.get(k) ?? null; },
      removeAttribute(k: string) { attrs.delete(k); },
      append(...nodes: unknown[]) {
        for (const n of nodes) if (n && typeof n === 'object') children.push(n as Record<string, unknown>);
      },
      appendChild(c: unknown) {
        if (c && typeof c === 'object') children.push(c as Record<string, unknown>);
        return c;
      },
      replaceChildren(...nodes: unknown[]) {
        children.length = 0;
        for (const n of nodes) if (n && typeof n === 'object') children.push(n as Record<string, unknown>);
      },
      querySelector() { return makeFakeEl(); },
      querySelectorAll() { return []; },
      closest() { return null; },
      contains() { return false; },
      focus() {},
      select() {},
      showModal() { el.open = true; },
      close() { el.open = false; },
      getBoundingClientRect: () => ({ left: 0, right: 100, top: 0, bottom: 100 }),
    };
    return el;
  };
  const findInput = (node: Record<string, unknown>): Record<string, unknown> | null => {
    if (node.tagName === 'INPUT') return node;
    for (const c of (node.children as Array<Record<string, unknown>>) || []) {
      const found = findInput(c);
      if (found) return found;
    }
    return null;
  };
  const getEl = (id: string) => {
    let el = elements.get(id);
    if (!el) {
      el = makeFakeEl(id);
      elements.set(id, el);
    }
    return el;
  };

  const origDoc = (globalThis as { document?: unknown }).document;
  const origWin = (globalThis as { window?: unknown }).window;
  const origDateNow = Date.now;
  (globalThis as { document?: unknown }).document = {
    getElementById: (id: string) => getEl(id),
    createElement: (tag: string) => makeFakeEl('', tag),
    createDocumentFragment: () => makeFakeEl('', 'FRAGMENT'),
    addEventListener() {},
    removeEventListener() {},
    querySelector: () => null,
    querySelectorAll: () => [],
  };
  (globalThis as { window?: unknown }).window = {
    innerWidth: 1280,
    innerHeight: 800,
    addEventListener() {},
    removeEventListener() {},
  };

  try {
    // 1. Cross-midnight session: 2026-06-14 23:30 -> 2026-06-15 00:45, next session at 01:05 -> gap is 00:45..01:05 (20m)
    const crossStart = ts('2026-06-14', 23, 30);
    const nextStart = ts('2026-06-15', 1, 5);
    const ui = createUiStore();
    ui.setSnapshot({
      store: makeStore([
        [crossStart, 4500, 'tCross', 'p1', SESSION_KIND.WORK],
        [nextStart, 1800, 'tNext', 'p1', SESSION_KIND.WORK],
      ]),
      config: DEFAULT_CONFIG,
      prefs: { ...DEFAULT_PREFS, toggles: { ...DEFAULT_TOGGLES } },
      powerPrefs: createPowerPreset('full', false),
      registeredHooks: { actionHook: true, taskEventHooks: true },
      dayContext: { todayStr: '2026-06-15', startOfNextDayDiffMs: 0 },
    });

    const ctrl = createActionController({
      store: ui,
      mountedChartMap: new Map(),
      getTheme: () => lightTheme,
      notify: () => {},
      applyAnalyticsUpdate: () => {},
      fetchAllData: async () => {},
    });

    // Click at 00:50 (min 50): bounded between cross-midnight end (00:45) and next session start (01:05) -> 00:45–01:05
    ctrl.handleGanttEmptySlotClick('2026-06-15', 50);
    assert.equal(findInput(getEl('tiEntryStartWrap'))?.value, '00:45');
    assert.equal(findInput(getEl('tiEntryEndWrap'))?.value, '01:05');

    // 2. Active live session on todayStr (09:00..09:40): clicking at 08:45 (min 525) clamps end to 09:00 -> 08:30–09:00
    const liveStartMs = ts('2026-06-15', 9, 0) * 1000;
    const liveNowMs = ts('2026-06-15', 9, 40) * 1000;
    Date.now = () => liveNowMs;
    ui.setSnapshot({
      store: makeStore([], {
        activeSession: {
          taskId: 'tLive',
          taskTitle: 'Live',
          projectId: 'p1',
          projectTitle: 'Core',
          startMs: liveStartMs,
          startTimeSpentMs: 0,
          lastHeartbeatMs: liveNowMs,
          dayKey: '2026-06-15',
        },
      }),
      config: DEFAULT_CONFIG,
      prefs: { ...DEFAULT_PREFS, toggles: { ...DEFAULT_TOGGLES } },
      powerPrefs: createPowerPreset('full', false),
      registeredHooks: { actionHook: true, taskEventHooks: true },
      dayContext: { todayStr: '2026-06-15', startOfNextDayDiffMs: 0 },
    });

    ctrl.handleGanttEmptySlotClick('2026-06-15', 525);
    assert.equal(findInput(getEl('tiEntryStartWrap'))?.value, '08:30');
    assert.equal(findInput(getEl('tiEntryEndWrap'))?.value, '09:00');
  } finally {
    Date.now = origDateNow;
    if (origDoc === undefined) delete (globalThis as { document?: unknown }).document;
    else (globalThis as { document?: unknown }).document = origDoc;
    if (origWin === undefined) delete (globalThis as { window?: unknown }).window;
    else (globalThis as { window?: unknown }).window = origWin;
  }
});
