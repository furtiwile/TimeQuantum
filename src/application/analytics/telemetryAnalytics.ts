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
import { createContiguousDayMatcher, findSortedRangeBounds, rangeTimeBoundsSec } from './indexing';
import { LookupContext, matchesFilters } from './shared';

export function buildVelocityData(
  store: MergedStoreData,
  rangeDays: string[],
  diffMs: number,
  ctx?: LookupContext,
): VelocityData {
  const dayIdx = new Map(rangeDays.map((d, i) => [d, i]));
  const completedCounts = new Array<number>(rangeDays.length).fill(0);
  const estByDay = new Array<number>(rangeDays.length).fill(0);
  const spentByDay = new Array<number>(rangeDays.length).fill(0);
  let totalCompleted = 0;
  let cycleSumSec = 0;
  let cycleCount = 0;

  const completions = store.completions || [];
  const [minSec, maxSec] = rangeTimeBoundsSec(rangeDays, diffMs);
  const bounds = findSortedRangeBounds(completions, minSec, maxSec);
  const scanStart = bounds ? bounds[0] : 0;
  const scanEnd = bounds ? bounds[1] : completions.length;

  for (let i = scanStart; i < scanEnd; i++) {
    const [completedSec, taskId, projectId, estMs, spentMs, createdSec] = completions[i];
    if (!bounds && (completedSec < minSec || completedSec > maxSec)) continue;
    if (ctx && !matchesFilters(taskId, projectId, ctx)) continue;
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
  precomputedDayKeys?: string[],
): TagTrendData {
  const dayIdx = new Map(rangeDays.map((d, i) => [d, i]));
  const liveTagById = new Map(sp.tags.map((t) => [t.id, t]));
  let fallbackMap: Map<string, string[]> | null = null;
  const getTaskTags = (taskId: string): string[] => {
    if (allTasksById) {
      const live = allTasksById.get(taskId);
      if (live && Array.isArray(live.tagIds) && live.tagIds.length > 0) {
        return live.tagIds;
      }
      const snap = store.taskTags?.[taskId];
      return snap && snap.length > 0 ? snap : ['__untagged__'];
    }
    if (!fallbackMap) {
      fallbackMap = new Map<string, string[]>();
      for (const t of sp.archivedTasks) {
        if (Array.isArray(t.tagIds) && t.tagIds.length > 0) fallbackMap.set(t.id, t.tagIds);
      }
      for (const t of sp.tasks) {
        if (Array.isArray(t.tagIds) && t.tagIds.length > 0) fallbackMap.set(t.id, t.tagIds);
      }
    }
    const liveTags = fallbackMap.get(taskId);
    if (liveTags && liveTags.length > 0) return liveTags;
    const snap = store.taskTags?.[taskId];
    return snap && snap.length > 0 ? snap : ['__untagged__'];
  };

  const seriesMap = new Map<string, TagTrendSeries>();
  for (let i = 0; i < sortedWork.length; i++) {
    const s = sortedWork[i];
    const d = precomputedDayKeys ? precomputedDayKeys[i] : formatDayKey(s[SESSION_IDX.START_SEC] * 1000, diffMs);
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
    .map((ser) => {
      let total = 0;
      for (let i = 0; i < ser.valuesMin.length; i++) total += ser.valuesMin[i];
      return { ser, total };
    })
    .sort((a, b) => b.total - a.total)
    .slice(0, 8)
    .map((entry) => ({
      ...entry.ser,
      valuesMin: entry.ser.valuesMin.map((v) => Math.round(v * 10) / 10),
    }));
  return { days: rangeDays, series };
}

export function buildRescheduleRecurringData(
  store: MergedStoreData,
  rangeDays: string[],
  diffMs: number,
  ctx?: LookupContext,
): RescheduleRecurringData {
  const daySet = new Set(rangeDays);
  const dayIdx = new Map(rangeDays.map((d, i) => [d, i]));
  const counts = new Array<number>(rangeDays.length).fill(0);
  let totalReschedules = 0;

  const reschedules = store.reschedules || [];
  const [minSec, maxSec] = rangeTimeBoundsSec(rangeDays, diffMs);
  const bounds = findSortedRangeBounds(reschedules, minSec, maxSec);
  const scanStart = bounds ? bounds[0] : 0;
  const scanEnd = bounds ? bounds[1] : reschedules.length;

  for (let i = scanStart; i < scanEnd; i++) {
    const r = reschedules[i];
    if (!bounds && (r[0] < minSec || r[0] > maxSec)) continue;
    if (ctx && !matchesFilters(r[1], r[2], ctx)) continue;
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

  let repeatCfgMatches: Map<string, boolean> | null = null;
  const hasFilters =
    ctx &&
    ((ctx.query.selectedWorkMode || 'all') !== 'all' ||
      ctx.query.selectedProjectId !== 'all' ||
      ctx.query.selectedTagId !== 'all');
  if (hasFilters && ctx) {
    repeatCfgMatches = new Map();
    for (const t of ctx.allById.values()) {
      const cfgId = t.repeatCfgId || store.taskRepeatCfgIds?.[t.id];
      if (!cfgId || repeatCfgMatches.get(cfgId) === true) continue;
      repeatCfgMatches.set(cfgId, matchesFilters(t.id, t.projectId || '', ctx));
    }
    if (store.taskRepeatCfgIds) {
      for (const taskId in store.taskRepeatCfgIds) {
        const cfgId = store.taskRepeatCfgIds[taskId];
        if (!cfgId || repeatCfgMatches.has(cfgId)) continue;
        repeatCfgMatches.set(cfgId, matchesFilters(taskId, '', ctx));
      }
    }
  }

  for (const [dayKey, repeatCfgId, outcome] of store.recurringEvents || []) {
    if (!daySet.has(dayKey)) continue;
    if (repeatCfgMatches && !(repeatCfgMatches.get(repeatCfgId) ?? matchesFilters(repeatCfgId, '', ctx!))) continue;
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
  todayStr?: string,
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
    if (todayStr && d > todayStr) {
      run = 0;
      continue;
    }
    if (actual >= goal && goal > 0) {
      hitCount += 1;
      run += 1;
      if (run > bestStreak) bestStreak = run;
    } else {
      run = 0;
    }
  }

  let lastIdx = rangeDays.length - 1;
  if (todayStr) {
    while (lastIdx >= 0 && rangeDays[lastIdx] > todayStr) lastIdx -= 1;
  }
  let currentStreak = 0;
  if (lastIdx >= 0) {
    let cursor = lastIdx;
    if (
      todayStr &&
      rangeDays[cursor] === todayStr &&
      !(actualMin[cursor] >= goalMin[cursor] && goalMin[cursor] > 0)
    ) {
      cursor -= 1;
    }
    for (let i = cursor; i >= 0; i--) {
      if (actualMin[i] >= goalMin[i] && goalMin[i] > 0) currentStreak += 1;
      else break;
    }
  }

  return { days: rangeDays, actualMin, goalMin, hitCount, currentStreak, bestStreak };
}

export function buildDeviceBreakdownData(
  store: MergedStoreData,
  rangeDays: string[],
  diffMs: number,
  ctx?: LookupContext,
): DeviceBreakdownData {
  const matcher = createContiguousDayMatcher(rangeDays, diffMs);
  const { minSec, maxSec } = matcher;
  const items: DeviceBreakdownItem[] = [];
  let totalMin = 0;

  for (const bucket of store.deviceBuckets || []) {
    const bounds = findSortedRangeBounds(bucket.sessions, minSec, maxSec);
    const scanStart = bounds ? bounds[0] : 0;
    const scanEnd = bounds ? bounds[1] : bucket.sessions.length;
    let sec = 0;
    for (let i = scanStart; i < scanEnd; i++) {
      const s = bucket.sessions[i];
      if (s[SESSION_IDX.KIND] !== SESSION_KIND.WORK) continue;
      const startSec = s[SESSION_IDX.START_SEC];
      if (!bounds && (startSec < minSec || startSec > maxSec)) continue;
      if (ctx && !matchesFilters(s[SESSION_IDX.TASK_ID], s[SESSION_IDX.PROJECT_ID], ctx)) continue;
      if (matcher.matches(startSec)) {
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
  ctx?: LookupContext,
): PlanAdherenceData {
  const completedByDay = new Map<string, Set<string>>();
  const completions = store.completions || [];
  const [minSec, maxSec] = rangeTimeBoundsSec(rangeDays, diffMs);
  const bounds = findSortedRangeBounds(completions, minSec, maxSec);
  const scanStart = bounds ? bounds[0] : 0;
  const scanEnd = bounds ? bounds[1] : completions.length;

  for (let i = scanStart; i < scanEnd; i++) {
    const c = completions[i];
    if (!bounds && (c[0] < minSec || c[0] > maxSec)) continue;
    if (ctx && !matchesFilters(c[1], c[2], ctx)) continue;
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
    const rawPlanned = store.planSnapshots?.[d] || [];
    const plannedIds = ctx ? rawPlanned.filter((id) => matchesFilters(id, '', ctx)) : rawPlanned;
    const doneSet = completedByDay.get(d) || new Set<string>();
    const plannedSet = new Set(plannedIds);
    let donePlanned = 0;
    for (const id of plannedSet) {
      if (doneSet.has(id)) donePlanned += 1;
    }
    let doneUnplanned = 0;
    for (const id of doneSet) {
      if (!plannedSet.has(id)) doneUnplanned += 1;
    }
    plannedCounts.push(plannedSet.size);
    completedPlannedCounts.push(donePlanned);
    unplannedCompletedCounts.push(doneUnplanned);
    totalPlanned += plannedSet.size;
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
