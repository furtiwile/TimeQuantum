import type { HabitRecord, MergedStoreData, RangePeriod } from '../../domain/types';
import type { HabitAnalyticsData, HabitAnalyticsItem, HabitTrendBucket, SpDataInput } from '../../domain/interfaces';
import { mergeHabits } from '../storage/habitStore';

const MS_PER_DAY = 86_400_000;

function dayKeyToEpochDay(dayKey: string): number {
  const y = Number(dayKey.slice(0, 4));
  const m = Number(dayKey.slice(5, 7));
  const d = Number(dayKey.slice(8, 10));
  return Math.round(Date.UTC(y, m - 1, d) / MS_PER_DAY);
}

const SHORT_MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

function buildTrendBuckets(
  rangeDays: string[],
  items: HabitAnalyticsItem[],
  period: RangePeriod,
): { trendBuckets: HabitTrendBucket[]; trendKind: 'week' | 'month' | 'none' } {
  if (period === 'today' || period === 'week' || rangeDays.length === 0) {
    return { trendBuckets: [], trendKind: 'none' };
  }
  const bucketMap = new Map<string, HabitTrendBucket>();
  const keyFor = (day: string, idx: number): string => {
    if (period === 'year') {
      const mIdx = Math.max(0, Math.min(11, Number(day.slice(5, 7)) - 1));
      return SHORT_MONTHS[mIdx];
    }
    return `W${Math.floor(idx / 7) + 1}`;
  };

  rangeDays.forEach((day, idx) => {
    const label = keyFor(day, idx);
    let bucket = bucketMap.get(label);
    if (!bucket) {
      bucket = { label, activeEntries: 0, totalValue: 0 };
      bucketMap.set(label, bucket);
    }
    for (const item of items) {
      const v = item.values[idx] || 0;
      if (v > 0) {
        bucket.activeEntries += 1;
        bucket.totalValue += v;
      }
    }
  });
  return {
    trendBuckets: Array.from(bucketMap.values()),
    trendKind: period === 'year' ? 'month' : 'week',
  };
}

interface CachedHabitEntry {
  id: string;
  title: string;
  type: string;
  isEnabled: boolean;
  countOnDay: Record<string, number>;
  activeSet: Set<number>;
  bestStreak: number;
}

interface HabitsCacheEntry {
  spCountersRef: SpDataInput['simpleCounters'];
  deletedSig: string;
  entries: CachedHabitEntry[];
}

const habitsCache = new WeakMap<object, HabitsCacheEntry>();

function buildHabitCacheEntry(h: HabitRecord): CachedHabitEntry {
  const activeEpochs: number[] = [];
  const activeSet = new Set<number>();
  let isSorted = true;
  let lastEp = -Infinity;
  for (const d in h.countOnDay) {
    const count = h.countOnDay[d];
    if (count > 0) {
      const ep = dayKeyToEpochDay(d);
      if (ep < lastEp) isSorted = false;
      lastEp = ep;
      activeEpochs.push(ep);
      activeSet.add(ep);
    }
  }
  if (!isSorted) activeEpochs.sort((a, b) => a - b);
  let bestStreak = 0;
  let run = 0;
  let prev = -Infinity;
  for (let i = 0; i < activeEpochs.length; i++) {
    const ep = activeEpochs[i];
    run = ep === prev + 1 ? run + 1 : 1;
    if (run > bestStreak) bestStreak = run;
    prev = ep;
  }
  return {
    id: h.id,
    title: h.title,
    type: h.type,
    isEnabled: h.isEnabled ?? true,
    countOnDay: h.countOnDay,
    activeSet,
    bestStreak,
  };
}

function getOrBuildCachedHabits(
  ownHabits: Record<string, HabitRecord>,
  spCounters: SpDataInput['simpleCounters'],
  deletedHabitIds?: string[],
): CachedHabitEntry[] {
  const deletedSig = deletedHabitIds?.length ? deletedHabitIds.join('\0') : '';
  const cached = habitsCache.get(ownHabits);
  if (cached && cached.spCountersRef === spCounters && cached.deletedSig === deletedSig) {
    return cached.entries;
  }
  const deletedSet = deletedHabitIds?.length ? new Set(deletedHabitIds) : null;
  let merged: Record<string, HabitRecord>;
  if (!spCounters || Object.keys(spCounters).length === 0) {
    if (!deletedSet) {
      merged = ownHabits;
    } else {
      merged = {};
      for (const id in ownHabits) {
        if (!deletedSet.has(id)) merged[id] = ownHabits[id];
      }
    }
  } else {
    merged = mergeHabits(ownHabits, spCounters, deletedSet ?? undefined).merged;
  }
  const entries = Object.values(merged).map(buildHabitCacheEntry);
  habitsCache.set(ownHabits, { spCountersRef: spCounters, deletedSig, entries });
  return entries;
}

function computeCurrentStreak(activeSet: Set<number>, anchorDay: string): number {
  const anchorEpoch = dayKeyToEpochDay(anchorDay);
  let cursor = activeSet.has(anchorEpoch)
    ? anchorEpoch
    : activeSet.has(anchorEpoch - 1)
      ? anchorEpoch - 1
      : NaN;
  let currentStreak = 0;
  while (!Number.isNaN(cursor) && activeSet.has(cursor)) {
    currentStreak += 1;
    cursor -= 1;
  }
  return currentStreak;
}

export function buildHabitAnalytics(
  store: MergedStoreData,
  sp: SpDataInput,
  rangeDays: string[],
  workSecByDay: Map<string, number>,
  anchorDay: string,
  period: RangePeriod = 'month',
  todayStr?: string,
): HabitAnalyticsData {
  const ownHabits = store.habits || {};
  const entries = getOrBuildCachedHabits(ownHabits, sp.simpleCounters, store.deletedHabitIds);
  const items: HabitAnalyticsItem[] = entries.map((h) => {
    const isStopwatch = h.type === 'StopWatch';
    const values = rangeDays.map((d) => {
      const rawVal = h.countOnDay[d];
      const raw = typeof rawVal === 'number' && Number.isFinite(rawVal) && rawVal > 0 ? rawVal : 0;
      if (!isStopwatch) return raw;
      return raw > 0 ? Math.max(1, Math.round(raw / 60000)) : 0;
    });
    let activeFocusSum = 0;
    let activeFocusCount = 0;
    let inactiveFocusSum = 0;
    let inactiveFocusCount = 0;
    let activeDays = 0;
    let totalValue = 0;

    for (let i = 0; i < rangeDays.length; i++) {
      const d = rangeDays[i];
      const val = values[i];
      totalValue += val;
      const focusMin = (workSecByDay.get(d) || 0) / 60;
      if ((h.countOnDay[d] || 0) > 0) {
        activeDays += 1;
        activeFocusSum += focusMin;
        activeFocusCount += 1;
      } else if (!todayStr || d <= todayStr) {
        inactiveFocusSum += focusMin;
        inactiveFocusCount += 1;
      }
    }

    const avgActive = activeFocusCount > 0 ? activeFocusSum / activeFocusCount : null;
    const avgInactive = inactiveFocusCount > 0 ? inactiveFocusSum / inactiveFocusCount : null;
    const currentStreak = computeCurrentStreak(h.activeSet, anchorDay);
    return {
      id: h.id,
      title: h.title,
      type: h.type,
      isEnabled: h.isEnabled,
      isStopwatch,
      activeDays,
      totalValue,
      currentStreak,
      bestStreak: h.bestStreak,
      avgFocusOnActiveMin: avgActive !== null ? Math.round(avgActive) : null,
      avgFocusOnInactiveMin: avgInactive !== null ? Math.round(avgInactive) : null,
      focusDeltaMin: avgActive !== null && avgInactive !== null ? Math.round(avgActive - avgInactive) : null,
      values,
    };
  });

  items.sort((a, b) => Number(b.isEnabled) - Number(a.isEnabled) || b.activeDays - a.activeDays || b.totalValue - a.totalValue);

  const calendarCells: Array<[string, number]> = rangeDays.map((d, i) => {
    let activeCount = 0;
    for (const item of items) {
      if ((item.values[i] || 0) > 0) activeCount += 1;
    }
    return [d, activeCount];
  });
  const maxDayValue = calendarCells.reduce((max, [, v]) => Math.max(max, v), 1);
  const { trendBuckets, trendKind } = buildTrendBuckets(rangeDays, items, period);

  return { period, days: rangeDays, items, calendarCells, maxDayValue, trendBuckets, trendKind };
}
