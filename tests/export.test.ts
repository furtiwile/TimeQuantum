import assert from 'node:assert/strict';
import test from 'node:test';
import { SessionTuple } from '../src/domain/types';
import { buildSessionsCsv, parseBackupJson, serializeBackupJson } from '../src/application/storage/exportService';
import { createBrowserDownloadAdapter } from '../src/infrastructure/browserDownload';

test('serializeBackupJson and parseBackupJson validate schema & sessions', () => {
  const valid = serializeBackupJson({
    schema: 1,
    exportedAt: '2026-12-21T12:00:00.000Z',
    pluginVersion: '0.1.0',
    sessions: [[1766300000, 1800, 't1', 'p1', 0]],
    summaries: {},
    taskTitles: { t1: 'One' },
    projectTitles: { p1: 'Alpha' },
  });
  assert.equal(parseBackupJson(valid).sessions.length, 1);
  assert.throws(() => parseBackupJson('{"schema":2,"sessions":[]}'), /Invalid backup format/);
  assert.throws(() => parseBackupJson('{"schema":1}'), /missing sessions array/);
});

test('parseBackupJson sanitizes and filters malformed optional telemetry collections', () => {
  const raw = JSON.stringify({
    schema: 1,
    exportedAt: '2026-12-24T12:00:00.000Z',
    pluginVersion: '0.2.0',
    sessions: [
      [1766300000, 1800, 't1', 'p1', 0],
      ['bad', 1800, 't2', 'p1', 0],
    ],
    taskTags: { t1: ['a', '', 123], t2: 'not-array' },
    dailyGoals: { '2026-12-24': 240.4, '2026-12-23': -10, '2026-12-22': 'bad' },
    planSnapshots: { '2026-12-24': ['t1', 't1', 5] },
    completions: [[1766300000, 't1', 'p1', 60, 60, 1766290000], ['bad']],
    reschedules: [[1766300000, 't1', 'p1', '2026-12-22', '2026-12-23'], [123]],
    recurringEvents: [
      ['2026-12-24', 'r1', 0],
      ['2026-12-24', 'r2', 99],
    ],
    deviceBuckets: [
      { deviceId: 'd1', label: 'Desk', sessions: [[1766300000, 600, 't1', 'p1', 0]] },
      { deviceId: 'd2', sessions: [] },
      { label: 'MissingId', sessions: [] },
    ],
    pendingRecurring: {
      ok: { taskId: 'tr1', repeatCfgId: 'r1', dueDay: '2026-12-24', title: 'Standup' },
      noTitle: { taskId: 'tr2', repeatCfgId: 'r2', dueDay: '2026-12-24' },
      bad: { taskId: 123 },
    },
  });
  const parsed = parseBackupJson(raw);
  assert.equal(parsed.sessions.length, 1);
  assert.deepEqual(parsed.taskTags, { t1: ['a'] });
  assert.deepEqual(parsed.dailyGoals, { '2026-12-24': 240 });
  assert.deepEqual(parsed.planSnapshots, { '2026-12-24': ['t1'] });
  assert.equal(parsed.completions?.length, 1);
  assert.equal(parsed.reschedules?.length, 1);
  assert.equal(parsed.recurringEvents?.length, 1);
  assert.equal(parsed.deviceBuckets?.length, 2);
  assert.equal(parsed.deviceBuckets?.[1].label, 'd2');
  assert.equal(parsed.pendingRecurring?.noTitle.title, 'r2');
  assert.equal(parsed.pendingRecurring?.bad, undefined);
});

test('buildSessionsCsv escapes commas/quotes and labels work, break, and idle rows', () => {
  const sessions: SessionTuple[] = [
    [1766300000, 1800, 't1', 'p1', 0],
    [1766301800, 300, '', '', 1],
    [1766302100, 600, 't1', 'p1', 2],
  ];
  const csv = buildSessionsCsv(sessions, { t1: 'Fix "bug", urgently' }, { p1: 'Core' }, 0);
  assert.ok(csv.includes('"Fix ""bug"", urgently"'));
  assert.ok(csv.includes(',work'));
  assert.ok(csv.includes(',break'));
  assert.ok(csv.includes(',idle_discarded'));
});

test('browser download adapter prefers downloadApi and falls back to anchor click', async () => {
  let apiCalled = '';
  const apiAdapter = createBrowserDownloadAdapter(async (name, data) => {
    apiCalled = `${name}:${data}`;
  });
  await apiAdapter.download('test.json', '{}', 'application/json');
  assert.equal(apiCalled, 'test.json:{}');

  let clicked = false;
  const origDoc = globalThis.document;
  const origCreateObj = URL.createObjectURL;
  const origRevoke = URL.revokeObjectURL;

  URL.createObjectURL = () => 'blob:mock';
  URL.revokeObjectURL = () => {};
  Object.defineProperty(globalThis, 'document', {
    configurable: true,
    value: {
      createElement: () => ({ href: '', download: '', click: () => { clicked = true; }, remove: () => {} }),
      body: { appendChild: () => {} },
    },
  });

  try {
    const fallbackAdapter = createBrowserDownloadAdapter(async () => {
      throw new Error('api unavailable');
    });
    await fallbackAdapter.download('fallback.csv', 'a,b', 'text/csv');
    assert.equal(clicked, true);
  } finally {
    Object.defineProperty(globalThis, 'document', { configurable: true, value: origDoc });
    URL.createObjectURL = origCreateObj;
    URL.revokeObjectURL = origRevoke;
  }
});
