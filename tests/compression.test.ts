import assert from 'node:assert/strict';
import test from 'node:test';
import {
  compressNotesMap,
  decompressNotesMap,
  estimateNotesStorage,
  isCompressedNotesPayload,
  mergeTaskNotes,
  partitionNotesByAge,
  pruneTaskNotes,
  serializeNotesPlain,
} from '../src/application/storage/compression';

test('compressNotesMap and decompressNotesMap round-trip and shrink repetitive text', () => {
  assert.equal(compressNotesMap({}), '');
  assert.equal(compressNotesMap({ empty: '' }), '');
  assert.deepEqual(decompressNotesMap(null), {});
  assert.deepEqual(decompressNotesMap(''), {});
  assert.deepEqual(decompressNotesMap('{bad'), {});
  assert.deepEqual(decompressNotesMap('deflate1:!!!'), {});
  assert.deepEqual(decompressNotesMap(JSON.stringify({ legacy: 'plain text' })), { legacy: 'plain text' });

  const notes = {
    t1: 'Meeting notes: '.repeat(120) + 'action item A',
    t2: 'Second task with markdown\n- item 1\n- item 2',
  };
  const compressed = compressNotesMap(notes);
  assert.ok(compressed.startsWith('deflate1:'));
  assert.ok(compressed.length < JSON.stringify(notes).length * 0.5);
  assert.deepEqual(decompressNotesMap(compressed), notes);
});

test('mergeTaskNotes and pruneTaskNotes deduplicate and respect used task IDs', () => {
  const merged = mergeTaskNotes(
    { t1: 'short', t2: 'kept' },
    { t1: 'much longer note text', t2: 'x', t3: 'brand new', t4: '' },
  );
  assert.equal(merged.changed, true);
  assert.deepEqual(merged.merged, {
    t1: 'much longer note text',
    t2: 'kept',
    t3: 'brand new',
  });

  const noop = mergeTaskNotes(merged.merged, { t1: 'short', t4: '' });
  assert.equal(noop.changed, false);

  const pruned = pruneTaskNotes({ t1: 'keep', t2: 'drop', t3: '' }, new Set(['t1']));
  assert.equal(pruned.changed, true);
  assert.deepEqual(pruned.pruned, { t1: 'keep' });

  const noPrune = pruneTaskNotes({ t1: 'keep' }, new Set(['t1']));
  assert.equal(noPrune.changed, false);
});

test('serializeNotesPlain, partitionNotesByAge, and estimateNotesStorage handle all modes', () => {
  assert.equal(serializeNotesPlain({}), '');
  assert.equal(serializeNotesPlain({ a: '' }), '');
  const plain = serializeNotesPlain({ a: 'hello', b: '' });
  assert.equal(plain, JSON.stringify({ a: 'hello' }));
  assert.equal(isCompressedNotesPayload(plain), false);
  assert.equal(isCompressedNotesPayload('deflate1:abc'), true);
  assert.equal(isCompressedNotesPayload(null), false);

  const nowSec = 100 * 86400;
  const sessions: Array<[number, number, string, string, 0]> = [
    [nowSec - 2 * 86400, 600, 'recent', 'p1', 0],
    [nowSec - 10 * 86400, 600, 'old', 'p1', 0],
  ];
  const notes = {
    recent: 'Recent note '.repeat(20),
    old: 'Older archived note '.repeat(40),
    orphan: 'No session note',
    empty: '',
  };

  const off = partitionNotesByAge(notes, sessions, 'off', 7, nowSec);
  assert.deepEqual(Object.keys(off.recent).sort(), ['orphan', 'recent', 'old'].sort());
  assert.deepEqual(off.archive, {});

  const always = partitionNotesByAge(notes, sessions, 'always', 7, nowSec);
  assert.deepEqual(always.recent, {});
  assert.deepEqual(Object.keys(always.archive).sort(), ['old', 'orphan', 'recent'].sort());

  const split = partitionNotesByAge(notes, sessions, 'after_days', 7, nowSec);
  assert.deepEqual(Object.keys(split.recent), ['recent']);
  assert.deepEqual(Object.keys(split.archive).sort(), ['old', 'orphan'].sort());

  const report = estimateNotesStorage(
    notes,
    sessions,
    { recentBytes: 1000, archiveBytes: 500, archiveCompressed: true, lastRollupDay: '2026-12-22' },
    nowSec,
  );
  assert.equal(report.totalNotesCount, 3);
  assert.equal(report.estimates.length, 5);
  const estOff = report.estimates.find((e) => e.mode === 'off');
  const estAlways = report.estimates.find((e) => e.mode === 'always');
  assert.ok(estOff && estAlways);
  assert.equal(estOff.archiveBytes, 0);
  assert.equal(estAlways.recentBytes, 0);
  assert.ok(estAlways.totalBytes < estOff.totalBytes);

  // Precomputed lastSeenByTask yields identical partitioning across presets
  const precomputed = new Map<string, number>([
    ['recent', nowSec - 2 * 86400],
    ['old', nowSec - 10 * 86400],
  ]);
  assert.deepEqual(
    partitionNotesByAge(notes, sessions, 'after_days', 7, nowSec, precomputed),
    split,
  );
  assert.deepEqual(
    partitionNotesByAge(notes, sessions, 'always', 7, nowSec, precomputed),
    always,
  );
});
