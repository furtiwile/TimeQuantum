import {
  CompletionTuple,
  DeviceBlob,
  PendingRecurringEntry,
  RECURRING_OUTCOME,
  RecurringEventTuple,
  RecurringOutcome,
  RescheduleTuple,
} from '../../domain/types';
import { formatDayKey } from '../../domain/time';

export interface TelemetryTaskLike {
  id: string;
  title?: string;
  projectId?: string | null;
  tagIds?: string[];
  dueDay?: string | null;
  repeatCfgId?: string | null;
  timeEstimate?: number;
  timeSpent?: number;
  created?: number;
  doneOn?: number | null;
  isDone?: boolean;
}

export interface TelemetryTagLike {
  id: string;
  title?: string;
}

export interface TelemetryRepeatCfgLike {
  id?: string;
  title?: string;
}

const MAX_COMPLETIONS = 5000;
const MAX_RESCHEDULES = 3000;
const MAX_RECURRING_EVENTS = 5000;

/** Records the configured daily focus goal for a logical day if not yet stored. */
export function recordDailyGoalSnapshot(blob: DeviceBlob, dayKey: string, goalMinutes: number): boolean {
  if (!dayKey || !Number.isFinite(goalMinutes) || goalMinutes <= 0) return false;
  if (!blob.dailyGoals) blob.dailyGoals = {};
  if (blob.dailyGoals[dayKey] === goalMinutes) return false;
  blob.dailyGoals[dayKey] = goalMinutes;
  return true;
}

/** Freezes task tag IDs and tag titles for referenced tasks so history doesn't drift. */
export function snapshotTaskTags(
  blob: DeviceBlob,
  tasks: TelemetryTaskLike[],
  tags: TelemetryTagLike[],
  usedTaskIds: ReadonlySet<string>,
): boolean {
  let changed = false;
  if (!blob.tagTitles) blob.tagTitles = {};
  if (!blob.taskTags) blob.taskTags = {};

  for (const tag of tags) {
    if (tag.id && tag.title && blob.tagTitles[tag.id] !== tag.title) {
      blob.tagTitles[tag.id] = tag.title;
      changed = true;
    }
  }

  for (const t of tasks) {
    if (!usedTaskIds.has(t.id) || !Array.isArray(t.tagIds) || t.tagIds.length === 0) continue;
    const prev = blob.taskTags[t.id];
    const same = prev && prev.length === t.tagIds.length && prev.every((id, i) => id === t.tagIds![i]);
    if (!same) {
      blob.taskTags[t.id] = [...t.tagIds];
      changed = true;
    }
  }
  return changed;
}

/** Appends a task completion snapshot, deduplicated by taskId + completion day. */
export function recordTaskCompletion(
  blob: DeviceBlob,
  task: TelemetryTaskLike,
  nowMs: number,
  dayKey: string,
  startOfNextDayDiffMs = 0,
): boolean {
  if (!task?.id) return false;
  if (!blob.completions) blob.completions = [];
  const completedSec = Math.floor((task.doneOn && task.doneOn > 0 ? task.doneOn : nowMs) / 1000);
  const existingIdx = blob.completions.findIndex(
    (c) => c[1] === task.id && formatDayKey(c[0] * 1000, startOfNextDayDiffMs) === dayKey,
  );
  if (existingIdx >= 0) return false;

  const tuple: CompletionTuple = [
    completedSec,
    task.id,
    task.projectId || '',
    Math.max(0, Math.round(task.timeEstimate || 0)),
    Math.max(0, Math.round(task.timeSpent || 0)),
    task.created && task.created > 0 ? Math.floor(task.created / 1000) : 0,
  ];
  blob.completions.push(tuple);
  if (blob.completions.length > MAX_COMPLETIONS) {
    blob.completions = blob.completions.slice(-MAX_COMPLETIONS);
  }
  if (task.title && !blob.taskTitles[task.id]) blob.taskTitles[task.id] = task.title;
  return true;
}

/** Logs a reschedule event only when a task's dueDay moves forward to a later date. */
export function recordRescheduleIfLater(
  blob: DeviceBlob,
  taskId: string,
  projectId: string,
  fromDay: string | null | undefined,
  toDay: string | null | undefined,
  nowMs: number,
): boolean {
  if (!taskId || !fromDay || !toDay || toDay <= fromDay) return false;
  if (!blob.reschedules) blob.reschedules = [];
  const last = blob.reschedules[blob.reschedules.length - 1];
  if (last && last[1] === taskId && last[3] === fromDay && last[4] === toDay) return false;

  const tuple: RescheduleTuple = [Math.floor(nowMs / 1000), taskId, projectId || '', fromDay, toDay];
  blob.reschedules.push(tuple);
  if (blob.reschedules.length > MAX_RESCHEDULES) {
    blob.reschedules = blob.reschedules.slice(-MAX_RESCHEDULES);
  }
  return true;
}

/** Records a recurring task outcome per dayKey + repeatCfgId (done overrides skipped/missed). */
export function recordRecurringOutcome(
  blob: DeviceBlob,
  dayKey: string,
  repeatCfgId: string,
  title: string,
  outcome: RecurringOutcome,
): boolean {
  if (!dayKey || !repeatCfgId) return false;
  if (!blob.recurringEvents) blob.recurringEvents = [];
  if (!blob.recurringTitles) blob.recurringTitles = {};
  let changed = false;

  if (title && blob.recurringTitles[repeatCfgId] !== title) {
    blob.recurringTitles[repeatCfgId] = title;
    changed = true;
  }

  const idx = blob.recurringEvents.findIndex((e) => e[0] === dayKey && e[1] === repeatCfgId);
  if (idx >= 0) {
    const existing = blob.recurringEvents[idx][2];
    if (existing === outcome || existing === RECURRING_OUTCOME.DONE) return changed;
    if (outcome === RECURRING_OUTCOME.DONE || outcome === RECURRING_OUTCOME.SKIPPED) {
      blob.recurringEvents[idx] = [dayKey, repeatCfgId, outcome];
      return true;
    }
    return changed;
  }

  const tuple: RecurringEventTuple = [dayKey, repeatCfgId, outcome];
  blob.recurringEvents.push(tuple);
  if (blob.recurringEvents.length > MAX_RECURRING_EVENTS) {
    blob.recurringEvents = blob.recurringEvents.slice(-MAX_RECURRING_EVENTS);
  }
  return true;
}

/**
 * Reconciles tracked pending recurring instances against live SP tasks/archives.
 * Any previously open instance whose dueDay is before todayStr and vanished without
 * completion is recorded as MISSED (auto-replaced when SP keeps only the latest copy).
 */
export function reconcilePendingRecurring(
  blob: DeviceBlob,
  openTasks: TelemetryTaskLike[],
  archivedTasks: TelemetryTaskLike[],
  repeatCfgs: Record<string, TelemetryRepeatCfgLike | undefined> | undefined,
  todayStr: string,
): boolean {
  let changed = false;
  if (!blob.pendingRecurring) blob.pendingRecurring = {};
  if (!blob.recurringTitles) blob.recurringTitles = {};

  if (repeatCfgs) {
    for (const [id, cfg] of Object.entries(repeatCfgs)) {
      if (cfg?.title && blob.recurringTitles[id] !== cfg.title) {
        blob.recurringTitles[id] = cfg.title;
        changed = true;
      }
    }
  }

  const openById = new Map(openTasks.map((t) => [t.id, t]));
  const archivedById = new Map(archivedTasks.map((t) => [t.id, t]));
  const nextPending: Record<string, PendingRecurringEntry> = {};

  for (const [key, entry] of Object.entries(blob.pendingRecurring)) {
    const live = openById.get(entry.taskId) || archivedById.get(entry.taskId);
    if (live?.isDone || (live?.doneOn && live.doneOn > 0)) {
      if (recordRecurringOutcome(blob, entry.dueDay, entry.repeatCfgId, entry.title, RECURRING_OUTCOME.DONE)) {
        changed = true;
      }
      continue;
    }
    if (!live && entry.dueDay < todayStr) {
      if (recordRecurringOutcome(blob, entry.dueDay, entry.repeatCfgId, entry.title, RECURRING_OUTCOME.MISSED)) {
        changed = true;
      }
      continue;
    }
    if (live) {
      nextPending[key] = entry;
    }
  }

  for (const t of openTasks) {
    if (!t.repeatCfgId) continue;
    const due = t.dueDay || todayStr;
    const title = t.title || repeatCfgs?.[t.repeatCfgId]?.title || blob.recurringTitles[t.repeatCfgId] || t.repeatCfgId;
    if (t.isDone) {
      if (recordRecurringOutcome(blob, due, t.repeatCfgId, title, RECURRING_OUTCOME.DONE)) changed = true;
    } else {
      nextPending[t.id] = { taskId: t.id, repeatCfgId: t.repeatCfgId, dueDay: due, title };
    }
  }

  const prevKeys = Object.keys(blob.pendingRecurring);
  const nextKeys = Object.keys(nextPending);
  if (
    prevKeys.length !== nextKeys.length ||
    nextKeys.some((k) => {
      const a = blob.pendingRecurring?.[k];
      const b = nextPending[k];
      return !a || a.dueDay !== b.dueDay || a.repeatCfgId !== b.repeatCfgId;
    })
  ) {
    blob.pendingRecurring = nextPending;
    changed = true;
  }

  return changed;
}

/** Snapshots the task IDs planned for today once per day for plan adherence tracking. */
export function snapshotDailyPlan(
  blob: DeviceBlob,
  openTasks: TelemetryTaskLike[],
  todayStr: string,
): boolean {
  if (!todayStr) return false;
  if (!blob.planSnapshots) blob.planSnapshots = {};
  if (blob.planSnapshots[todayStr]) return false;
  const planned = openTasks
    .filter((t) => t.dueDay === todayStr && !t.isDone)
    .map((t) => t.id);
  if (planned.length === 0) return false;
  blob.planSnapshots[todayStr] = Array.from(new Set(planned));
  return true;
}
