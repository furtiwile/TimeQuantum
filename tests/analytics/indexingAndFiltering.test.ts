import assert from 'node:assert/strict';
import test from 'node:test';
import { DEFAULT_CONFIG, SessionTuple } from '../../src/domain/types';
import type { SpDataInput } from '../../src/domain/interfaces';
import {
  createContiguousDayMatcher,
  findSortedRangeBounds,
  getOrBuildSpIndex,
  rangeTimeBoundsSec,
  sliceSessionsByTimeRange,
} from '../../src/application/analytics/indexing';
import {
  classifyTaskWorkStatus,
  matchesFilters,
  resolveGroupBuckets,
} from '../../src/application/analytics/filtering';
import { buildHourHeatmap } from '../../src/application/analytics/timelineBuilders';
import { buildFocusTrend } from '../../src/application/analytics/insightBuilders';
import type { LookupContext } from '../../src/application/analytics/shared';
import { makeStore } from './fixtures';

test('findSortedRangeBounds and sliceSessionsByTimeRange handle empty, sorted, unsorted, and mutated arrays', () => {
  assert.deepEqual(findSortedRangeBounds([], 0, 100), [0, 0]);
  assert.deepEqual(sliceSessionsByTimeRange([], 0, 100), []);

  const sorted: SessionTuple[] = [
    [100, 60, 't1', 'p1', 0],
    [200, 60, 't2', 'p1', 0],
    [200, 30, 't3', 'p1', 0],
    [300, 60, 't4', 'p1', 0],
  ];
  assert.deepEqual(findSortedRangeBounds(sorted, 200, 200), [1, 3]);
  assert.equal(sliceSessionsByTimeRange(sorted, 150, 250).length, 2);
  assert.equal(sliceSessionsByTimeRange(sorted, 400, 500).length, 0);
  assert.equal(sliceSessionsByTimeRange(sorted, 0, 50).length, 0);

  // In-place mutation invalidates WeakMap sortedness cache
  sorted.push([50, 60, 'tLate', 'p1', 0]);
  assert.equal(findSortedRangeBounds(sorted, 0, 400), null);
  assert.equal(sliceSessionsByTimeRange(sorted, 40, 120).length, 2);

  // Same length, mutated first/last element invalidates cache
  const mutFirstLast: SessionTuple[] = [
    [100, 60, 'a', 'p1', 0],
    [200, 60, 'b', 'p1', 0],
    [300, 60, 'c', 'p1', 0],
  ];
  assert.deepEqual(findSortedRangeBounds(mutFirstLast, 100, 300), [0, 3]);
  mutFirstLast[0] = [500, 60, 'a', 'p1', 0];
  assert.equal(findSortedRangeBounds(mutFirstLast, 100, 500), null);

  assert.deepEqual(rangeTimeBoundsSec([], 0), [Infinity, -Infinity]);
  const [minSec, maxSec] = rangeTimeBoundsSec(['2026-12-21', '2026-12-22'], 0);
  assert.ok(minSec < maxSec);
});

test('getOrBuildSpIndex reuses WeakMap cache until array ref or length mutates', () => {
  const sp: SpDataInput = {
    tasks: [{ id: 't1', title: 'One', projectId: 'p1' }],
    archivedTasks: [],
    projects: [{ id: 'p1', title: 'Alpha' }],
    tags: [],
  };

  const idx1 = getOrBuildSpIndex(sp);
  const idx2 = getOrBuildSpIndex(sp);
  assert.equal(idx1, idx2);

  // In-place push invalidates by length check
  sp.tasks.push({ id: 't2', title: 'Two', projectId: 'p1' });
  const idx3 = getOrBuildSpIndex(sp);
  assert.notEqual(idx3, idx1);
  assert.equal(idx3.allById.size, 2);

  // Replacing array reference invalidates even with same length
  sp.tasks = [...sp.tasks];
  const idx4 = getOrBuildSpIndex(sp);
  assert.notEqual(idx4, idx3);
});

test('LookupContext memoizes statusCache, filterCache, and bucketCache safely with null-byte keys', () => {
  const store = makeStore([], {
    taskTitles: { 'a|b': 'Pipe Task', a: 'Plain A' },
    projectTitles: { c: 'Proj C', 'b|c': 'Proj BC' },
    taskTags: { 'a|b': ['tagWork'], a: ['tagOff'] },
  });
  const ctx: LookupContext = {
    store,
    sp: { tasks: [], archivedTasks: [], projects: [], tags: [] },
    config: DEFAULT_CONFIG,
    query: {
      tab: 'today',
      anchorDay: '2026-12-21',
      groupBy: 'work_status',
      selectedProjectId: 'all',
      selectedTagId: 'all',
      selectedWorkMode: 'working',
      workingTagIds: ['tagWork'],
      nonWorkingTagIds: ['tagOff'],
      defaultWorkClassification: 'working',
      workTagConflictRule: 'working_wins',
      startOfNextDayDiffMs: 0,
      nowMs: 0,
    },
    allById: new Map(),
    leafTasks: [],
    matchingLeafTasks: [],
    projectById: new Map(),
    tagById: new Map(),
    workingTagSet: new Set(['tagWork']),
    nonWorkingTagSet: new Set(['tagOff']),
    workingProjectSet: new Set(),
    nonWorkingProjectSet: new Set(),
    statusCache: new Map(),
    filterCache: new Map(),
    bucketCache: new Map(),
  };

  // Keys 'a|b' + 'c' vs 'a' + 'b|c' must not collide
  assert.equal(classifyTaskWorkStatus('a|b', 'c', ctx), 'working');
  assert.equal(classifyTaskWorkStatus('a', 'b|c', ctx), 'non_working');
  assert.equal(ctx.statusCache?.size, 2);

  assert.equal(matchesFilters('a|b', 'c', ctx), true);
  assert.equal(matchesFilters('a', 'b|c', ctx), false);
  // workMode-only skips duplicating entries into filterCache
  assert.equal(ctx.filterCache?.size, 0);

  const b1 = resolveGroupBuckets('a|b', 'c', ctx);
  const b2 = resolveGroupBuckets('a|b', 'c', ctx);
  assert.equal(b1, b2);
  assert.equal(b1[0].id, 'working');
  assert.equal(resolveGroupBuckets('a', 'b|c', ctx)[0].id, 'non_working');
  assert.equal(ctx.bucketCache?.size, 2);
});

test('buildHourHeatmap handles Float64Array across midnight, multi-hour spans, daily vs DoW modes', () => {
  const lateStart = Math.floor(new Date(2026, 11, 21, 23, 30, 0).getTime() / 1000);
  const sessions: SessionTuple[] = [
    [lateStart, 90 * 60, 't1', 'p1', 0], // spans 23:30–01:00 across midnight
  ];

  const makeHeatCtx = (tab: 'week' | 'month'): LookupContext => ({
    store: makeStore([]),
    sp: { tasks: [], archivedTasks: [], projects: [], tags: [] },
    config: DEFAULT_CONFIG,
    query: {
      tab,
      anchorDay: '2026-12-22',
      groupBy: 'project',
      selectedProjectId: 'all',
      selectedTagId: 'all',
      startOfNextDayDiffMs: 0,
      nowMs: 0,
    },
    allById: new Map(),
    leafTasks: [],
    projectById: new Map(),
    tagById: new Map(),
    workingTagSet: new Set(),
    nonWorkingTagSet: new Set(),
    workingProjectSet: new Set(),
    nonWorkingProjectSet: new Set(),
  });

  const daily = buildHourHeatmap(['2026-12-21', '2026-12-22'], sessions, makeHeatCtx('week'));
  assert.deepEqual(daily.days, ['2026-12-21', '2026-12-22']);
  assert.equal(daily.cells.find(([h, r]) => h === 23 && r === 0)?.[2], 30);
  assert.equal(daily.cells.find(([h, r]) => h === 0 && r === 1)?.[2], 60);
  assert.equal(daily.maxMinutes, 60);

  const dow = buildHourHeatmap(['2026-12-21', '2026-12-22'], sessions, makeHeatCtx('month'));
  assert.deepEqual(dow.days, ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun']);
  // 2026-12-21 is Monday (row 0), 2026-12-22 is Tuesday (row 1)
  assert.equal(dow.cells.find(([h, r]) => h === 23 && r === 0)?.[2], 30);
  assert.equal(dow.cells.find(([h, r]) => h === 0 && r === 1)?.[2], 60);
});

test('buildFocusTrend uses singleDay fast path on daily mode and per-bucket dayKeys on year mode', () => {
  const d1 = Math.floor(new Date(2026, 0, 10, 9, 0).getTime() / 1000);
  const d2 = Math.floor(new Date(2026, 0, 11, 10, 0).getTime() / 1000);
  const d3 = Math.floor(new Date(2026, 1, 5, 9, 0).getTime() / 1000);
  const work: SessionTuple[] = [
    [d1, 1800, 't1', 'p1', 0],
    [d2, 600, 't2', 'p1', 0],
    [d3, 1800, 't1', 'p1', 0],
  ];

  const daily = buildFocusTrend(['2026-01-10', '2026-01-11'], work, DEFAULT_CONFIG, 0, false, ['2026-01-10', '2026-01-11', '2026-02-05']);
  assert.deepEqual(daily.deepWorkPct, [100, 0]);
  assert.deepEqual(daily.avgSessionMin, [30, 10]);

  const yearly = buildFocusTrend(['2026-01-10', '2026-02-05'], work, DEFAULT_CONFIG, 0, true, ['2026-01-10', '2026-01-11', '2026-02-05']);
  assert.equal(yearly.labels.length, 2);
  assert.equal(yearly.deepWorkPct[0], 75);
  assert.equal(yearly.deepWorkPct[1], 100);
});

test('createContiguousDayMatcher handles interior fast-path, boundaries, and empty arrays', () => {
  const empty = createContiguousDayMatcher([], 0);
  assert.equal(empty.matches(1766300000), false);

  const matcher = createContiguousDayMatcher(['2026-12-20', '2026-12-21', '2026-12-22'], 0);
  const start20 = Math.floor(new Date(2026, 11, 20, 0, 30).getTime() / 1000);
  const mid21 = Math.floor(new Date(2026, 11, 21, 12, 0).getTime() / 1000);
  const end22 = Math.floor(new Date(2026, 11, 22, 23, 30).getTime() / 1000);
  const before = Math.floor(new Date(2026, 11, 19, 23, 59).getTime() / 1000);
  const after = Math.floor(new Date(2026, 11, 23, 0, 1).getTime() / 1000);

  assert.equal(matcher.matches(start20), true); // boundary fallback
  assert.equal(matcher.matches(mid21), true); // interior fast path
  assert.equal(matcher.matches(end22), true); // boundary fallback
  assert.equal(matcher.matches(before), false);
  assert.equal(matcher.matches(after), false);
});

test('classifyTaskWorkStatus uses direct taskId key when projectId is empty without colliding', () => {
  const store = makeStore([], { taskTags: { t1: ['tagOff'] } });
  const statusCache = new Map<string, 'working' | 'non_working'>();
  const ctx: LookupContext = {
    store,
    sp: { tasks: [], archivedTasks: [], projects: [{ id: 'pWork', title: 'Work' }], tags: [] },
    config: DEFAULT_CONFIG,
    query: {
      tab: 'today',
      anchorDay: '2026-12-21',
      groupBy: 'project',
      selectedProjectId: 'all',
      selectedTagId: 'all',
      workingTagIds: [],
      nonWorkingTagIds: [],
      workingProjectIds: ['pWork'],
      nonWorkingProjectIds: [],
      defaultWorkClassification: 'non_working',
      startOfNextDayDiffMs: 0,
      nowMs: 0,
    },
    allById: new Map(),
    leafTasks: [],
    projectById: new Map(),
    tagById: new Map(),
    workingTagSet: new Set(),
    nonWorkingTagSet: new Set(),
    workingProjectSet: new Set(['pWork']),
    nonWorkingProjectSet: new Set(),
    statusCache,
  };
  assert.equal(classifyTaskWorkStatus('t1', '', ctx), 'non_working');
  assert.equal(classifyTaskWorkStatus('t1', 'pWork', ctx), 'working');
  assert.equal(statusCache.has('t1'), true);
  assert.equal(statusCache.has('t1\0pWork'), true);
});
