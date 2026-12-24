import { MergedStoreData, RECURRING_OUTCOME, SESSION_IDX, SESSION_KIND, SessionTuple } from '../../domain/types';
import type {
  DeviceBreakdownData,
  DeviceBreakdownItem,
  GoalHistoryData,
  PlanAdherenceData,
  RescheduleRecurringData,
  RescheduleRecurringItem,
  SpDataInput,
  TagTrendData,
  TagTrendSeries,
  TaskLike,
  VelocityData,
} from '../../domain/interfaces';
import { colorForKey } from '../../domain/config';
import { formatDayKey } from '../../domain/time';

export function buildVelocityData(
  store: MergedStoreData,
  rangeDays: string[],
  diffMs: number,
): VelocityData {
  const dayIdx = new Map(rangeDays.map((d, i) => [d, i]));
  const completedCounts = new Array<number>(rangeDays.length).fill(0);
  const estByDay = new Array<number>(rangeDays.length).fill(0);
  const spentByDay = new Array<number>(rangeDays.length).fill(0);
  let totalCompleted = 0;
  let cycleSumSec = 0;
  let cycleCount = 0;

  for (const c of store.completions || []) {
    const [completedSec, , , estMs, spentMs, createdSec] = c;
    const d = formatDayKey(completedSec * 1000, diffMs);
    const idx = dayIdx.get(d);
    if (idx === undefined) continue;
    completedCounts[idx] += 1;
    totalCompleted += 1;
    if (estMs > 0 && spentMs > 0) {
      estByDay[idx] += estMs;
      spentByDay[idx] += spentMs;
    }
    if (createdSec > 0 && completedSec >= createdSec) {
      cycleSumSec += completedSec - createdSec;
      cycleCount += 1;
    }
  }

  const accuracyPctByDay = rangeDays.map((_, i) => {
    if (estByDay[i] <= 0 || spentByDay[i] <= 0) return null;
    const ratio = Math.min(spentByDay[i], estByDay[i]) / Math.max(spentByDay[i], estByDay[i]);
    return Math.round(ratio * 100);
  });

  return {
    days: rangeDays,
    completedCounts,
    accuracyPctByDay,
    totalCompleted,
    avgCycleHours: cycleCount > 0 ? Math.round((cycleSumSec / cycleCount / 3600) * 10) / 10 : null,
  };
}

export function buildTagTrendData(
  store: MergedStoreData,
  sp: SpDataInput,
  rangeDays: string[],
  sortedWork: SessionTuple[],
  diffMs: number,
  allTasksById?: Map<string, TaskLike>,
): TagTrendData {
  const dayIdx = new Map(rangeDays.map((d, i) => [d, i]));
  const liveTagById = new Map(sp.tags.map((t) => [t.id, t]));
  const resolveLiveTags = (taskId: string): string[] | undefined => {
    if (allTasksById) {
      const tags = allTasksById.get(taskId)?.tagIds;
      return Array.isArray(tags) && tags.length > 0 ? tags : undefined;
    }
    return undefined;
  };
  let fallbackMap: Map<string, string[]> | null = null;
  const getTaskTags = (taskId: string): string[] => {
    const snap = store.taskTags?.[taskId];
    if (snap) return snap;
    if (allTasksById) return resolveLiveTags(taskId) || ['__untagged__'];
    if (!fallbackMap) {
      fallbackMap = new Map<string, string[]>();
      for (const t of sp.archivedTasks) {
        if (Array.isArray(t.tagIds) && t.tagIds.length > 0) fallbackMap.set(t.id, t.tagIds);
      }
      for (const t of sp.tasks) {
        if (Array.isArray(t.tagIds) && t.tagIds.length > 0) fallbackMap.set(t.id, t.tagIds);
      }
    }
    return fallbackMap.get(taskId) || ['__untagged__'];
  };

  const seriesMap = new Map<string, TagTrendSeries>();
  for (const s of sortedWork) {
    const d = formatDayKey(s[SESSION_IDX.START_SEC] * 1000, diffMs);
    const idx = dayIdx.get(d);
    if (idx === undefined) continue;
    const taskId = s[SESSION_IDX.TASK_ID];
    const tags = getTaskTags(taskId);
    const shareMin = s[SESSION_IDX.DURATION_SEC] / 60 / tags.length;
    for (const tagId of tags) {
      let ser = seriesMap.get(tagId);
      if (!ser) {
        const live = liveTagById.get(tagId);
        const name =
          tagId === '__untagged__'
            ? 'Untagged'
            : live?.title || store.tagTitles?.[tagId] || tagId;
        const color =
          tagId === '__untagged__'
            ? '#64748b'
            : colorForKey(tagId, (live as { color?: string } | undefined)?.color);
        ser = { id: tagId, name, color, valuesMin: new Array(rangeDays.length).fill(0) };
        seriesMap.set(tagId, ser);
      }
      ser.valuesMin[idx] += shareMin;
    }
  }

  const series = Array.from(seriesMap.values())
    .sort((a, b) => b.valuesMin.reduce((x, y) => x + y, 0) - a.valuesMin.reduce((x, y) => x + y, 0))
    .slice(0, 8);
  return { days: rangeDays, series };
}

export function buildRescheduleRecurringData(
  store: MergedStoreData,
  rangeDays: string[],
  diffMs: number,
): RescheduleRecurringData {
  const daySet = new Set(rangeDays);
  const dayIdx = new Map(rangeDays.map((d, i) => [d, i]));
  const counts = new Array<number>(rangeDays.length).fill(0);
  let totalReschedules = 0;

  for (const r of store.reschedules || []) {
    const d = formatDayKey(r[0] * 1000, diffMs);
    const idx = dayIdx.get(d);
    if (idx === undefined) continue;
    counts[idx] += 1;
    totalReschedules += 1;
  }

  const itemMap = new Map<string, RescheduleRecurringItem>();
  let doneCount = 0;
  let skippedCount = 0;
  let missedCount = 0;

  for (const [dayKey, repeatCfgId, outcome] of store.recurringEvents || []) {
    if (!daySet.has(dayKey)) continue;
    let item = itemMap.get(repeatCfgId);
    if (!item) {
      item = {
        repeatCfgId,
        title: store.recurringTitles?.[repeatCfgId] || repeatCfgId,
        done: 0,
        skipped: 0,
        missed: 0,
      };
      itemMap.set(repeatCfgId, item);
    }
    if (outcome === RECURRING_OUTCOME.DONE) {
      item.done += 1;
      doneCount += 1;
    } else if (outcome === RECURRING_OUTCOME.SKIPPED) {
      item.skipped += 1;
      skippedCount += 1;
    } else {
      item.missed += 1;
      missedCount += 1;
    }
  }

  const recurringItems = Array.from(itemMap.values()).sort(
    (a, b) => b.missed + b.skipped - (a.missed + a.skipped) || b.done - a.done,
  );
  return {
    totalReschedules,
    doneCount,
    skippedCount,
    missedCount,
    recurringItems,
    rescheduleByDay: { days: rangeDays, counts },
  };
}

export function buildGoalHistoryData(
  store: MergedStoreData,
  rangeDays: string[],
  workSecByDay: Map<string, number>,
  defaultGoalMin: number,
): GoalHistoryData {
  const actualMin: number[] = [];
  const goalMin: number[] = [];
  let hitCount = 0;
  let bestStreak = 0;
  let run = 0;

  for (const d of rangeDays) {
    const actual = Math.round((workSecByDay.get(d) || 0) / 60);
    const goal = store.dailyGoals?.[d] ?? defaultGoalMin;
    actualMin.push(actual);
    goalMin.push(goal);
    if (actual >= goal && goal > 0) {
      hitCount += 1;
      run += 1;
      if (run > bestStreak) bestStreak = run;
    } else {
      run = 0;
    }
  }

  let currentStreak = 0;
  for (let i = rangeDays.length - 1; i >= 0; i--) {
    if (actualMin[i] >= goalMin[i] && goalMin[i] > 0) currentStreak += 1;
    else break;
  }

  return { days: rangeDays, actualMin, goalMin, hitCount, currentStreak, bestStreak };
}

export function buildDeviceBreakdownData(
  store: MergedStoreData,
  rangeDays: string[],
  diffMs: number,
): DeviceBreakdownData {
  const rangeSet = new Set(rangeDays);
  const items: DeviceBreakdownItem[] = [];
  let totalMin = 0;

  for (const bucket of store.deviceBuckets || []) {
    let sec = 0;
    for (const s of bucket.sessions) {
      if (s[SESSION_IDX.KIND] !== SESSION_KIND.WORK) continue;
      if (rangeSet.has(formatDayKey(s[SESSION_IDX.START_SEC] * 1000, diffMs))) {
        sec += s[SESSION_IDX.DURATION_SEC];
      }
    }
    if (sec <= 0) continue;
    const workMin = Math.round(sec / 60);
    totalMin += workMin;
    items.push({
      deviceId: bucket.deviceId,
      label: bucket.label,
      workMin,
      color: colorForKey(bucket.deviceId),
    });
  }

  items.sort((a, b) => b.workMin - a.workMin);
  return { items, totalMin };
}

export function buildPlanAdherenceData(
  store: MergedStoreData,
  rangeDays: string[],
  diffMs: number,
): PlanAdherenceData {
  const completedByDay = new Map<string, Set<string>>();
  for (const c of store.completions || []) {
    const d = formatDayKey(c[0] * 1000, diffMs);
    let set = completedByDay.get(d);
    if (!set) {
      set = new Set();
      completedByDay.set(d, set);
    }
    set.add(c[1]);
  }

  const plannedCounts: number[] = [];
  const completedPlannedCounts: number[] = [];
  const unplannedCompletedCounts: number[] = [];
  let totalPlanned = 0;
  let totalDonePlanned = 0;

  for (const d of rangeDays) {
    const plannedIds = store.planSnapshots?.[d] || [];
    const doneSet = completedByDay.get(d) || new Set<string>();
    const plannedSet = new Set(plannedIds);
    let donePlanned = 0;
    for (const id of plannedIds) {
      if (doneSet.has(id)) donePlanned += 1;
    }
    let doneUnplanned = 0;
    for (const id of doneSet) {
      if (!plannedSet.has(id)) doneUnplanned += 1;
    }
    plannedCounts.push(plannedIds.length);
    completedPlannedCounts.push(donePlanned);
    unplannedCompletedCounts.push(doneUnplanned);
    totalPlanned += plannedIds.length;
    totalDonePlanned += donePlanned;
  }

  return {
    days: rangeDays,
    plannedCounts,
    completedPlannedCounts,
    unplannedCompletedCounts,
    adherencePct: totalPlanned > 0 ? Math.round((totalDonePlanned / totalPlanned) * 100) : null,
  };
}
