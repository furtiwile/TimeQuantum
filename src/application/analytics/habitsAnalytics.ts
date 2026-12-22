import type { MergedStoreData, RangePeriod } from '../../domain/types';
import type { HabitAnalyticsData, HabitAnalyticsItem, HabitTrendBucket, SpDataInput } from '../../domain/interfaces';
import { addDays } from '../../domain/time';
import { mergeHabits } from '../retentionService';
import { average } from './shared';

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

function computeStreaks(countOnDay: Record<string, number>, anchorDay: string): { currentStreak: number; bestStreak: number } {
  let currentStreak = 0;
  let cursor = anchorDay;
  while ((countOnDay[cursor] || 0) > 0) {
    currentStreak += 1;
    cursor = addDays(cursor, -1);
  }

  const activeDays = Object.keys(countOnDay)
    .filter((d) => (countOnDay[d] || 0) > 0)
    .sort();
  let bestStreak = 0;
  let run = 0;
  let prev = '';
  for (const d of activeDays) {
    run = prev && addDays(prev, 1) === d ? run + 1 : 1;
    if (run > bestStreak) bestStreak = run;
    prev = d;
  }
  return { currentStreak, bestStreak };
}

export function buildHabitAnalytics(
  store: MergedStoreData,
  sp: SpDataInput,
  rangeDays: string[],
  workSecByDay: Map<string, number>,
  anchorDay: string,
  period: RangePeriod = 'month',
): HabitAnalyticsData {
  const deletedSet = new Set(store.deletedHabitIds || []);
  const { merged } = mergeHabits(store.habits || {}, sp.simpleCounters || {}, deletedSet);
  const items: HabitAnalyticsItem[] = Object.values(merged).map((h) => {
    const isStopwatch = h.type === 'StopWatch';
    const values = rangeDays.map((d) => {
      const raw = h.countOnDay[d] || 0;
      return isStopwatch ? Math.round(raw / 60000) : raw;
    });
    const activeFocusMin: number[] = [];
    const inactiveFocusMin: number[] = [];
    let activeDays = 0;
    let totalValue = 0;

    rangeDays.forEach((d, i) => {
      const val = values[i];
      totalValue += val;
      const focusMin = (workSecByDay.get(d) || 0) / 60;
      if ((h.countOnDay[d] || 0) > 0) {
        activeDays += 1;
        activeFocusMin.push(focusMin);
      } else {
        inactiveFocusMin.push(focusMin);
      }
    });

    const avgActive = average(activeFocusMin);
    const avgInactive = average(inactiveFocusMin);
    const { currentStreak, bestStreak } = computeStreaks(h.countOnDay, anchorDay);
    return {
      id: h.id,
      title: h.title,
      type: h.type,
      isEnabled: h.isEnabled ?? true,
      isStopwatch,
      activeDays,
      totalValue,
      currentStreak,
      bestStreak,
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
