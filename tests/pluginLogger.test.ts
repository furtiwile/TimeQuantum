import assert from 'node:assert/strict';
import test from 'node:test';
import { createPluginLogger } from '../src/infrastructure/pluginLogger';

test('createPluginLogger calls custom hostWarn with and without detail', () => {
  const calls: Array<unknown[]> = [];
  const logger = createPluginLogger('TimeQuantum', (...args) => {
    calls.push(args);
  });

  logger.warn('simple warning');
  logger.warn('with detail', { code: 42 });

  assert.deepEqual(calls, [
    ['[TimeQuantum] simple warning'],
    ['[TimeQuantum] with detail', { code: 42 }],
  ]);
});

test('createPluginLogger falls back to console.warn when hostWarn is omitted', () => {
  const origWarn = console.warn;
  const calls: Array<unknown[]> = [];
  console.warn = (...args: unknown[]) => {
    calls.push(args);
  };
  try {
    const logger = createPluginLogger('TQ');
    logger.warn('no detail');
    logger.warn('has detail', 'err-text');
    assert.deepEqual(calls, [
      ['[TQ] no detail'],
      ['[TQ] has detail', 'err-text'],
    ]);
  } finally {
    console.warn = origWarn;
  }
});

test('createPluginLogger handles missing console.warn gracefully', () => {
  const origWarn = console.warn;
  (console as unknown as { warn?: unknown }).warn = undefined;
  try {
    const logger = createPluginLogger('TQ');
    assert.doesNotThrow(() => logger.warn('silent', new Error('boom')));
  } finally {
    console.warn = origWarn;
  }
});
