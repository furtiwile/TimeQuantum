import assert from 'node:assert/strict';
import test from 'node:test';
import {
  compressNotesMap,
  decompressNotesMap,
  mergeTaskNotes,
  pruneTaskNotes,
} from '../src/application/compression';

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
