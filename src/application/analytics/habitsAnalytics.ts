import type { MergedStoreData } from '../../domain/types';
import type { HabitAnalyticsData, HabitAnalyticsItem, SpDataInput } from '../../domain/interfaces';
import { addDays } from '../../domain/time';
import { mergeHabits } from '../retentionService';
import { average } from './shared';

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
  return { days: rangeDays, items };
}
