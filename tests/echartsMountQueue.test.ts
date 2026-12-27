import assert from 'node:assert/strict';
import test from 'node:test';
import type { ChartTheme } from '../src/domain/interfaces';
import { createManagedChart, echarts } from '../src/infrastructure/echarts/chartCore';

const theme: ChartTheme = {
  isDark: false,
  bg: '#fff',
  cardBg: '#fff',
  text: '#000',
  textMuted: '#666',
  divider: '#ddd',
  primary: '#3b82f6',
  success: '#10b981',
  warning: '#f59e0b',
  danger: '#ef4444',
  fontFamily: 'system-ui',
};

function makeFakeCanvas() {
  const ctx = {
    canvas: null as unknown,
    save: () => {},
    restore: () => {},
    scale: () => {},
    translate: () => {},
    rotate: () => {},
    transform: () => {},
    setTransform: () => {},
    beginPath: () => {},
    closePath: () => {},
    moveTo: () => {},
    lineTo: () => {},
    arc: () => {},
    rect: () => {},
    fill: () => {},
    stroke: () => {},
    clip: () => {},
    clearRect: () => {},
    fillRect: () => {},
    strokeRect: () => {},
    fillText: () => {},
    strokeText: () => {},
    measureText: (t: string) => ({ width: t.length * 6 }),
    createLinearGradient: () => ({ addColorStop: () => {} }),
    createRadialGradient: () => ({ addColorStop: () => {} }),
    setLineDash: () => {},
  };
  const canvas = {
    width: 300,
    height: 200,
    style: {},
    setAttribute: () => {},
    getAttribute: () => null,
    getContext: () => ctx,
    addEventListener: () => {},
    removeEventListener: () => {},
    getBoundingClientRect: () => ({ left: 0, top: 0, right: 300, bottom: 200, width: 300, height: 200 }),
  };
  ctx.canvas = canvas;
  return canvas as unknown as HTMLCanvasElement;
}

function makeFakeEl(top: number, height: number): HTMLElement {
  return {
    nodeName: 'DIV',
    nodeType: 1,
    clientWidth: 300,
    clientHeight: 200,
    offsetWidth: 300,
    offsetHeight: 200,
    style: {},
    innerHTML: '',
    children: [],
    childNodes: [],
    firstChild: null,
    parentNode: null,
    appendChild: () => {},
    removeChild: () => {},
    setAttribute: () => {},
    getAttribute: () => null,
    getBoundingClientRect: () => ({ top, height, bottom: top + height, left: 0, right: 300, width: 300 }),
    addEventListener: () => {},
    removeEventListener: () => {},
  } as unknown as HTMLElement;
}

test('createManagedChart staggers below-the-fold mounts at 2 per rAF, updates pending, and cancels on dispose', () => {
  const origWin = (globalThis as { window?: unknown }).window;
  const origDoc = (globalThis as { document?: unknown }).document;
  const origRaf = (globalThis as { requestAnimationFrame?: unknown }).requestAnimationFrame;
  const origCaf = (globalThis as { cancelAnimationFrame?: unknown }).cancelAnimationFrame;

  let nextRafId = 1;
  const rafQueue = new Map<number, () => void>();
  const cancelledIds: number[] = [];
  const builtValues: number[] = [];

  (globalThis as { window?: unknown }).window = { innerHeight: 800, devicePixelRatio: 1 };
  (globalThis as { document?: unknown }).document = {
    createElement: (tag: string) => (tag === 'canvas' ? makeFakeCanvas() : makeFakeEl(0, 200)),
    defaultView: {
      getComputedStyle: () => ({
        width: '300px',
        height: '200px',
        paddingLeft: '0px',
        paddingRight: '0px',
        paddingTop: '0px',
        paddingBottom: '0px',
      }),
    },
  };
  (globalThis as { requestAnimationFrame?: unknown }).requestAnimationFrame = (cb: () => void) => {
    const id = nextRafId++;
    rafQueue.set(id, cb);
    return id;
  };
  (globalThis as { cancelAnimationFrame?: unknown }).cancelAnimationFrame = (id: number) => {
    cancelledIds.push(id);
    rafQueue.delete(id);
  };
  echarts.setPlatformAPI({ createCanvas: makeFakeCanvas });

  const flushOneFrame = () => {
    const entries = Array.from(rafQueue.entries());
    rafQueue.clear();
    for (const [, cb] of entries) cb();
  };

  try {
    const opts = () => ({ disableAnimations: true, capDpr: true, lazyMount: false });
    const buildOpt = (n: number) => {
      builtValues.push(n);
      return { series: [] };
    };

    // Above-the-fold and zero-height mount synchronously
    const above = createManagedChart<number>(makeFakeEl(100, 200), 1, theme, buildOpt, () => 0, opts);
    const zeroH = createManagedChart<number>(makeFakeEl(2000, 0), 2, theme, buildOpt, () => 0, opts);
    assert.deepEqual(builtValues, [1, 2]);
    assert.equal(rafQueue.size, 0);

    // Three below-the-fold charts wait for rAF (batch size = 2)
    const b1 = createManagedChart<number>(makeFakeEl(1200, 200), 10, theme, buildOpt, () => 0, opts);
    const b2 = createManagedChart<number>(makeFakeEl(1500, 200), 20, theme, buildOpt, () => 0, opts);
    const b3 = createManagedChart<number>(makeFakeEl(1800, 200), 30, theme, buildOpt, () => 0, opts);
    assert.deepEqual(builtValues, [1, 2]);
    assert.equal(rafQueue.size, 1);

    // Updating queued chart replaces pending payload before it mounts
    b2.update(22, theme);

    // Frame 1 mounts b1 and b2 (not b3 yet)
    flushOneFrame();
    assert.deepEqual(builtValues, [1, 2, 10, 22]);
    assert.equal(rafQueue.size, 1);

    // Disposing b3 cancels its queued entry and calls cancelAnimationFrame
    b3.dispose();
    assert.equal(rafQueue.size, 0);
    assert.ok(cancelledIds.length >= 1);

    // Extra flush mounts nothing else
    flushOneFrame();
    assert.deepEqual(builtValues, [1, 2, 10, 22]);

    above.dispose();
    zeroH.dispose();
    b1.dispose();
    b2.dispose();
  } finally {
    if (origWin === undefined) delete (globalThis as { window?: unknown }).window;
    else (globalThis as { window?: unknown }).window = origWin;
    if (origDoc === undefined) delete (globalThis as { document?: unknown }).document;
    else (globalThis as { document?: unknown }).document = origDoc;
    if (origRaf === undefined) delete (globalThis as { requestAnimationFrame?: unknown }).requestAnimationFrame;
    else (globalThis as { requestAnimationFrame?: unknown }).requestAnimationFrame = origRaf;
    if (origCaf === undefined) delete (globalThis as { cancelAnimationFrame?: unknown }).cancelAnimationFrame;
    else (globalThis as { cancelAnimationFrame?: unknown }).cancelAnimationFrame = origCaf;
  }
});
