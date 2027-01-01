import assert from 'node:assert/strict';
import test from 'node:test';
import { DEFAULT_CONFIG, DEFAULT_PREFS, RECURRING_OUTCOME, SessionTuple } from '../../src/domain/types';
import { createEmptyDeviceBlob } from '../../src/domain/config';
import {
  applyRetentionRollup,
  mergeMonthlySummaries,
  pruneTitleCaches,
} from '../../src/application/storage/retentionService';
import {
  buildBackupPayload,
  getDueAutoBackupMonth,
  mergeBackupIntoBlob,
  summarizeBackupPreview,
  verifyBackupIntegrity,
} from '../../src/application/storage/backupService';
import {
  buildHabitsCsv,
  compressBackupGzip,
  parseBackupFileBytes,
  serializeBackupJson,
} from '../../src/application/storage/exportService';
import { buildLocalBackupStatus, createHostRuntime, recordBackupReceipt } from '../../src/entrypoints/host/hostState';
import { strToU8 } from 'fflate';
import {
  deleteDisabledHabitsFromBlob,
  deleteHabitFromBlob,
  mergeHabits,
  restoreHabitInBlob,
} from '../../src/application/storage/habitStore';

test('mergeMonthlySummaries combines overlapping months cleanly', () => {
  const sA = {
    '2026-01': {
      month: '2026-01',
      workSec: 100,
      breakSec: 20,
      breakCount: 1,
      sessionCount: 2,
      deepWorkSec: 60,
      contextSwitches: 1,
      byProject: { p1: 100 },
      sessionBuckets: [1, 1, 0, 0, 0, 0, 0],
      breakBuckets: [1, 0, 0, 0, 0, 0],
      hourTotalsSec: new Array(24).fill(0),
    },
  };
  const sB = {
    '2026-01': {
      month: '2026-01',
      workSec: 200,
      breakSec: 30,
      breakCount: 2,
      sessionCount: 3,
      deepWorkSec: 120,
      contextSwitches: 2,
      byProject: { p1: 50, p2: 150 },
      sessionBuckets: [0, 2, 1, 0, 0, 0, 0],
      breakBuckets: [0, 2, 0, 0, 0, 0],
      hourTotalsSec: new Array(24).fill(10),
    },
    '2026-02': {
      month: '2026-02',
      workSec: 50,
      breakSec: 0,
      breakCount: 0,
      sessionCount: 1,
      deepWorkSec: 0,
      contextSwitches: 0,
      byProject: {},
      sessionBuckets: [1, 0, 0, 0, 0, 0, 0],
      breakBuckets: [0, 0, 0, 0, 0, 0],
      hourTotalsSec: new Array(24).fill(0),
    },
  };
  const merged = mergeMonthlySummaries(sA, sB);
  assert.equal(merged['2026-01'].workSec, 300);
  assert.equal(merged['2026-01'].byProject.p1, 150);
  assert.equal(merged['2026-02'].workSec, 50);
});

test('applyRetentionRollup avoids double-counting explicit breaks and prunes unused titles', () => {
  const blob = createEmptyDeviceBlob('dev1');
  const nowMs = new Date(2026, 11, 21, 12, 0, 0).getTime();
  assert.equal(applyRetentionRollup(blob, DEFAULT_CONFIG, nowMs, 0), 0);

  const oldStart = Math.floor(new Date(2025, 0, 10, 9, 0, 0).getTime() / 1000);
  const recentStart = Math.floor(new Date(2026, 11, 20, 9, 0, 0).getTime() / 1000);
  blob.sessions = [
    [oldStart, 1800, 'oldTask', 'oldProj', 0],
    [oldStart + 1800, 300, '', '', 1],
    [oldStart + 2400, 1800, 'oldTask2', 'oldProj', 0],
    [oldStart + 4800, 600, 'oldTask3', 'oldProj', 0],
    [recentStart, 1200, 'newTask', 'newProj', 0],
  ];
  blob.taskTitles = { oldTask: 'Old 1', oldTask2: 'Old 2', oldTask3: 'Old 3', newTask: 'New', liveTask: 'Live' };
  blob.projectTitles = { oldProj: 'Old Proj', newProj: 'New Proj', liveProj: 'Live Proj' };
  blob.activeSession = {
    taskId: 'liveTask',
    taskTitle: 'Live',
    projectId: 'liveProj',
    projectTitle: 'Live Proj',
    startMs: nowMs,
    startTimeSpentMs: 0,
    lastHeartbeatMs: nowMs,
    dayKey: '2026-12-21',
  };

  assert.equal(applyRetentionRollup(blob, { ...DEFAULT_CONFIG, retentionMonths: 12 }, nowMs, 0), 4);
  assert.equal(blob.summaries['2025-01'].workSec, 4200);
  assert.equal(blob.summaries['2025-01'].breakCount, 2);
  assert.equal(blob.summaries['2025-01'].breakSec, 900);
  assert.equal(blob.taskTitles.oldTask, undefined);
  assert.equal(blob.taskTitles.liveTask, 'Live');

  pruneTitleCaches(blob);
  assert.equal(blob.taskTitles.newTask, 'New');
});

test('backup merge is idempotent and getDueAutoBackupMonth respects toggle/marker', () => {
  const blob = createEmptyDeviceBlob('dev1');
  const s: SessionTuple = [1766300000, 1800, 't1', 'p1', 0];
  const payload = buildBackupPayload(
    {
      sessions: [s],
      summaries: {
        '2025-01': {
          month: '2025-01',
          workSec: 600,
          breakSec: 60,
          breakCount: 1,
          sessionCount: 1,
          deepWorkSec: 0,
          contextSwitches: 0,
          byProject: { p1: 600 },
          sessionBuckets: [0, 1, 0, 0, 0, 0, 0],
          breakBuckets: [1, 0, 0, 0, 0, 0],
          hourTotalsSec: new Array(24).fill(0),
        },
      },
      taskTitles: { t1: 'Fix bug' },
      projectTitles: { p1: 'Core' },
      taskParents: { t1: 'parent1' },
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
      taskNotes: { t1: 'Saved note' },
      habits: { h1: { id: 'h1', title: 'Read', type: 'ClickCounter', countOnDay: { '2026-12-21': 2 } } },
      deletedHabitIds: ['hRemoved'],
      deletedSessionKeys: [],
      activeSession: null,
      deviceCount: 1,
      pendingRollupCount: 0,
      oldestSessionMonth: '2025-12',
    },
    1766300000 * 1000,
  );
  assert.equal(mergeBackupIntoBlob(blob, payload).addedSessions, 1);
  assert.equal(mergeBackupIntoBlob(blob, payload).addedSessions, 0);
  assert.equal(blob.summaries['2025-01'].workSec, 600);
  assert.equal(blob.taskParents?.t1, 'parent1');
  assert.equal(blob.habits?.h1.countOnDay['2026-12-21'], 2);
  assert.deepEqual(blob.deletedHabitIds, ['hRemoved']);

  mergeBackupIntoBlob(blob, {
    ...payload,
    habits: { h1: { id: 'h1', title: 'Reading', type: 'StopWatch', countOnDay: { '2026-12-21': 600_000 } } },
  });
  assert.equal(blob.habits?.h1.title, 'Reading');
  assert.equal(blob.habits?.h1.type, 'StopWatch');
  assert.equal(blob.habits?.h1.countOnDay['2026-12-21'], 600_000);

  const nov = Math.floor(new Date(2026, 10, 15, 10, 0, 0).getTime() / 1000);
  const dec = Math.floor(new Date(2026, 11, 15, 10, 0, 0).getTime() / 1000);
  assert.equal(getDueAutoBackupMonth(DEFAULT_CONFIG, '2026-12', null, [[nov, 1800, 't1', 'p1', 0]], 0), null);
  const enabled = { ...DEFAULT_CONFIG, autoMonthlyBackup: true };
  assert.equal(getDueAutoBackupMonth(enabled, '2026-12', null, [[nov, 1800, 't1', 'p1', 0]], 0), '2026-11');
  assert.equal(getDueAutoBackupMonth(enabled, '2026-12', '2026-11', [[nov, 1800, 't1', 'p1', 0]], 0), null);
  assert.equal(getDueAutoBackupMonth(enabled, '2026-12', null, [[dec, 1800, 't1', 'p1', 0]], 0), null);
});

test('habit deletion, restoration, disabled cleanup, and tombstone merge', () => {
  const blob = createEmptyDeviceBlob('dev1');
  blob.habits = {
    hActive: { id: 'hActive', title: 'Read', type: 'ClickCounter', isEnabled: true, countOnDay: { '2026-12-21': 1 } },
    hDisabled: { id: 'hDisabled', title: 'Old', type: 'ClickCounter', isEnabled: false, countOnDay: { '2026-12-20': 1 } },
  };

  const merged = mergeHabits(
    blob.habits,
    {
      hActive: { id: 'hActive', title: 'Read', type: 'ClickCounter', isEnabled: false, countOnDay: {} },
      hIgnored: { id: 'hIgnored', title: 'Ignored', type: 'ClickCounter', countOnDay: { '2026-12-21': 5 } },
    },
    new Set(['hIgnored']),
  );
  assert.equal(merged.changed, true);
  assert.equal(merged.merged.hActive.isEnabled, false);
  assert.equal(merged.merged.hIgnored, undefined);

  deleteHabitFromBlob(blob, 'hActive');
  assert.equal(blob.habits.hActive, undefined);
  assert.deepEqual(blob.deletedHabitIds, ['hActive']);

  restoreHabitInBlob(blob, 'hActive');
  assert.deepEqual(blob.deletedHabitIds, []);

  assert.equal(deleteDisabledHabitsFromBlob(blob), 1);
  assert.equal(blob.habits.hDisabled, undefined);
  assert.deepEqual(blob.deletedHabitIds, ['hDisabled']);
  assert.equal(deleteDisabledHabitsFromBlob(blob), 0);
});

test('full backup round-trip preserves all telemetry fields, pendingRecurring, and recurring outcome precedence', () => {
  const blob = createEmptyDeviceBlob('dev1');
  blob.recurringEvents = [
    ['2026-12-20', 'rc1', RECURRING_OUTCOME.MISSED],
    ['2026-12-21', 'rc1', RECURRING_OUTCOME.DONE],
  ];
  const s: SessionTuple = [1766300000, 1800, 't1', 'p1', 0];
  const payload = buildBackupPayload(
    {
      sessions: [s],
      summaries: {},
      taskTitles: { t1: 'Standup' },
      projectTitles: { p1: 'Team' },
      taskParents: {},
      taskTags: { t1: ['tag1'] },
      tagTitles: { tag1: 'meeting' },
      dailyGoals: { '2026-12-21': 300 },
      completions: [[1766301800, 't1', 'p1', 1800_000, 1800_000, 1766300000]],
      reschedules: [[1766300100, 't1', 'p1', '2026-12-20', '2026-12-21']],
      recurringEvents: [
        ['2026-12-20', 'rc1', RECURRING_OUTCOME.SKIPPED],
        ['2026-12-21', 'rc1', RECURRING_OUTCOME.MISSED],
      ],
      recurringTitles: { rc1: 'Daily Standup' },
      pendingRecurring: { t2: { taskId: 't2', repeatCfgId: 'rc1', dueDay: '2026-12-24', title: 'Daily Standup' } },
      planSnapshots: { '2026-12-24': ['t1', 't2'] },
      deviceBuckets: [{ deviceId: 'dev2', label: 'Phone', sessions: [s] }],
      ownDeviceId: 'dev1',
      ownDeviceLabel: 'Laptop',
      taskNotes: { t1: 'Sync note' },
      habits: {},
      deletedHabitIds: [],
      deletedSessionKeys: [],
      activeSession: null,
      deviceCount: 2,
      pendingRollupCount: 0,
      oldestSessionMonth: '2026-12',
    },
    1766300000 * 1000,
  );

  const result = mergeBackupIntoBlob(blob, payload);
  assert.equal(result.addedSessions, 1);
  assert.deepEqual(blob.taskTags?.t1, ['tag1']);
  assert.equal(blob.tagTitles?.tag1, 'meeting');
  assert.equal(blob.dailyGoals?.['2026-12-21'], 300);
  assert.equal(blob.completions?.length, 1);
  assert.equal(blob.reschedules?.length, 1);
  assert.equal(blob.recurringTitles?.rc1, 'Daily Standup');
  assert.equal(blob.pendingRecurring?.t2?.dueDay, '2026-12-24');
  assert.deepEqual(blob.planSnapshots?.['2026-12-24'], ['t1', 't2']);

  const rc20 = blob.recurringEvents?.find((e) => e[0] === '2026-12-20');
  const rc21 = blob.recurringEvents?.find((e) => e[0] === '2026-12-21');
  assert.equal(rc20?.[2], RECURRING_OUTCOME.SKIPPED);
  assert.equal(rc21?.[2], RECURRING_OUTCOME.DONE);
});

test('mergeBackupIntoBlob respects tombstones before dedup', () => {
  const blob = createEmptyDeviceBlob('dev1');
  blob.deletedSessionKeys = ['1766300000:3600:t1:0'];
  blob.sessions = [[1766300000, 1800, 't1', 'p1', 0]];
  mergeBackupIntoBlob(blob, {
    schema: 1,
    exportedAt: '2026-12-27T00:00:00.000Z',
    pluginVersion: '0.2.0',
    sessions: [[1766300000, 3600, 't1', 'p1', 0]],
    summaries: {},
    taskTitles: {},
    projectTitles: {},
  });
  assert.equal(blob.sessions.length, 1);
  assert.equal(blob.sessions[0][1], 1800);
});

test('backup v2 preserves per-device summaries, prefs, and computes accurate preview counts', () => {
  const s1: SessionTuple = [1766300000, 1800, 't1', 'p1', 0];
  const s2: SessionTuple = [1766303600, 1800, 't2', 'p1', 0];
  const sumDev1 = {
    '2025-01': {
      month: '2025-01',
      workSec: 3600,
      breakSec: 0,
      breakCount: 0,
      sessionCount: 2,
      deepWorkSec: 0,
      contextSwitches: 0,
      byProject: { p1: 3600 },
      sessionBuckets: [],
      breakBuckets: [],
      hourTotalsSec: new Array(24).fill(0),
    },
  };
  const sumDev2 = {
    '2025-01': {
      ...sumDev1['2025-01'],
      workSec: 7200,
    },
  };
  const payload = buildBackupPayload(
    {
      sessions: [s1, s2],
      summaries: { '2025-01': { ...sumDev1['2025-01'], workSec: 10800 } },
      summariesByDevice: { dev1: sumDev1, dev2: sumDev2 },
      taskTitles: {},
      projectTitles: {},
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
      taskNotes: { t1: 'Note' },
      habits: {},
      deletedHabitIds: [],
      deletedSessionKeys: [],
      activeSession: null,
      deviceCount: 2,
      pendingRollupCount: 0,
      oldestSessionMonth: '2026-12',
    },
    Date.now(),
    { ...DEFAULT_PREFS, workingTagIds: ['w1'] },
  );

  const preview = summarizeBackupPreview(payload, [s1], 0);
  assert.equal(preview.totalSessions, 2);
  assert.equal(preview.newSessions, 1);
  assert.equal(preview.noteCount, 1);
  assert.equal(preview.hasPrefs, true);

  const ownBlob = createEmptyDeviceBlob('dev1');
  mergeBackupIntoBlob(ownBlob, payload);
  assert.equal(ownBlob.summaries['2025-01']?.workSec, 3600);
});

test('backup gzip round-trip, plain JSON auto-detect, integrity verification, selective export, and habits CSV', () => {
  const sOld: SessionTuple = [Math.floor(new Date(2025, 0, 10, 9, 0).getTime() / 1000), 1800, 'tOld', 'p1', 0];
  const sNow: SessionTuple = [Math.floor(new Date(2026, 11, 20, 10, 0).getTime() / 1000), 1800, 'tNow', 'p1', 0];
  const store = {
    sessions: [sOld, sNow],
    summaries: {},
    taskTitles: { tOld: 'Old Task', tNow: 'Recent Task' },
    projectTitles: { p1: 'Core' },
    taskParents: {},
    taskTags: {},
    tagTitles: {},
    taskRepeatCfgIds: { tNow: 'rc_1' },
    dailyGoals: { '2026-12-20': 360 },
    completions: [],
    reschedules: [],
    recurringEvents: [],
    recurringTitles: {},
    pendingRecurring: {},
    planSnapshots: {},
    deviceBuckets: [
      { deviceId: 'dev1', label: 'Laptop', sessions: [sNow] },
      { deviceId: 'dev2', label: 'Phone', sessions: [sOld] },
    ],
    ownDeviceId: 'dev1',
    ownDeviceLabel: 'Laptop',
    taskNotes: { tNow: 'Saved note' },
    noteUpdatedAt: { tNow: 12345 },
    habits: {
      h1: { id: 'h1', title: '=FormulaHabit', type: 'ClickCounter', countOnDay: { '2026-12-20': 3, '2025-01-10': 1 } },
    },
    deletedHabitIds: [],
    deletedSessionKeys: [],
    activeSession: null,
    deviceCount: 2,
    pendingRollupCount: 0,
    oldestSessionMonth: '2025-01',
  };
  const nowMs = new Date(2026, 11, 21, 12, 0).getTime();
  const fullPayload = buildBackupPayload(store, nowMs, DEFAULT_PREFS, undefined, 'dev1', 0);

  assert.ok(fullPayload.integrityHash);
  assert.equal(verifyBackupIntegrity(fullPayload), 'verified');

  // gzip round-trip
  const gz = compressBackupGzip(fullPayload);
  assert.equal(gz[0], 0x1f);
  assert.equal(gz[1], 0x8b);
  const fromGz = parseBackupFileBytes(gz);
  assert.equal(verifyBackupIntegrity(fromGz), 'verified');
  assert.equal(fromGz.taskRepeatCfgIds?.tNow, 'rc_1');
  assert.equal(fromGz.noteUpdatedAt?.tNow, 12345);

  // plain JSON auto-detect
  const fromPlain = parseBackupFileBytes(strToU8(serializeBackupJson(fullPayload)));
  assert.equal(verifyBackupIntegrity(fromPlain), 'verified');

  // tampered file fails integrity check
  const tampered = { ...fromGz, sessions: [sNow] };
  assert.equal(verifyBackupIntegrity(tampered), 'mismatch');

  // legacy backup without checksum
  const { integrityHash: _drop, ...legacy } = fromGz;
  assert.equal(verifyBackupIntegrity(legacy), 'legacy');

  // selective export: this_device + month + no notes + no prefs
  const scoped = buildBackupPayload(
    store,
    nowMs,
    DEFAULT_PREFS,
    {
      includeSessions: true,
      includeNotes: false,
      includeHabits: true,
      includeTelemetry: false,
      includePrefs: false,
      range: 'month',
      deviceScope: 'this_device',
    },
    'dev1',
    0,
  );
  assert.equal(scoped.sessions.length, 1);
  assert.equal(scoped.sessions[0][2], 'tNow');
  assert.equal(Object.keys(scoped.taskNotes || {}).length, 0);
  assert.equal(scoped.prefs, undefined);
  assert.equal(Object.keys(scoped.dailyGoals || {}).length, 0);
  assert.deepEqual(Object.keys(scoped.habits?.h1.countOnDay || {}), ['2026-12-20']);

  // habits CSV escapes formula injection
  const habitsCsv = buildHabitsCsv(store.habits);
  assert.ok(habitsCsv.startsWith('date,habit_id,habit,type,value\n'));
  assert.ok(habitsCsv.includes("'=FormulaHabit"));
});

test('local backup receipt tracking and 30-day overdue reminder logic', async () => {
  const secrets = new Map<string, string>();
  const api = {
    getSecret: async (k: string) => secrets.get(k) ?? null,
    setSecret: async (k: string, v: string) => {
      secrets.set(k, v);
    },
  };
  const rt = createHostRuntime(api as never, { warn: () => {} });
  rt.deviceId = 'dev1';
  rt.dayContext = { todayStr: '2026-12-21', startOfNextDayDiffMs: 0 };
  rt.powerPrefs = { ...rt.powerPrefs, backupReminderDays: 30 };

  const baseStore = {
    sessions: [[1766300000, 1800, 't1', 'p1', 0] as SessionTuple],
    summaries: {},
    taskTitles: { t1: 'A' },
    projectTitles: { p1: 'P' },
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
  };

  // Never backed up -> overdue immediately when data exists
  const st0 = buildLocalBackupStatus(rt, baseStore, 1766300000 * 1000);
  assert.equal(st0.lastReceipt, null);
  assert.equal(st0.isOverdue, true);

  // Record full backup right now -> up to date, not overdue
  await recordBackupReceipt(rt, {
    exportedAtMs: 1766300000 * 1000,
    exportedDay: '2026-12-21',
    filename: 'time-quantum-backup-2026-12-21.json.gz',
    scope: 'full',
    format: 'json.gz',
    byteSize: 512,
    sessionCount: 1,
    noteCount: 0,
    habitCount: 0,
    dataHash: st0.currentDataHash,
    integrityHash: 'abc123',
  });
  const st1 = buildLocalBackupStatus(rt, baseStore, 1766300000 * 1000 + 35 * 86_400_000);
  assert.equal(st1.hasChangesSinceBackup, false);
  assert.equal(st1.isOverdue, false);

  // Add a session after 35 days -> overdue with deltaSessions = +1
  const changedStore = {
    ...baseStore,
    sessions: [...baseStore.sessions, [1766303600, 1800, 't2', 'p1', 0] as SessionTuple],
  };
  const st2 = buildLocalBackupStatus(rt, changedStore, 1766300000 * 1000 + 35 * 86_400_000);
  assert.equal(st2.hasChangesSinceBackup, true);
  assert.equal(st2.deltaSessions, 1);
  assert.equal(st2.isOverdue, true);
});
