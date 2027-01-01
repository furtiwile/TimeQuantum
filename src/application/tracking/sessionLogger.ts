import {
  ActiveSessionCheckpoint,
  DeviceBlob,
  PluginConfig,
  SESSION_KIND,
  SessionTuple,
} from '../../domain/types';
import { formatDayKey } from '../../domain/time';

export interface MinimalTaskRef {
  id: string;
  title?: string;
  parentId?: string | null;
  projectId?: string | null;
  timeSpent?: number;
}

export interface LoggerContext {
  config: PluginConfig;
  startOfNextDayDiffMs: number;
  projectTitles: Record<string, string>;
}

const IDLE_TOLERANCE_SEC = 15;

export const WATCHED_BREAK_ACTIONS = new Set<string>([
  '[Pomodoro] Start Pomodoro',
  '[Pomodoro] Pause Pomodoro',
  '[Pomodoro] Finish Pomodoro Session',
  '[Pomodoro] Stop Pomodoro',
  '[TakeABreak] Start Break',
  '[TakeABreak] End Break',
  '[Idle] Trigger Idle',
  '[Idle] Reset',
]);

export interface LoggerState {
  activeBreak: { startMs: number } | null;
}

export function createLoggerState(): LoggerState {
  return { activeBreak: null };
}

/** Inserts a session tuple keeping `sessions` sorted ascending by `START_SEC`. */
export function insertSessionSorted(sessions: SessionTuple[], tuple: SessionTuple): void {
  const sec = tuple[0];
  const len = sessions.length;
  if (len === 0 || sec >= sessions[len - 1][0]) {
    sessions.push(tuple);
    return;
  }
  let lo = 0;
  let hi = len;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (sessions[mid][0] <= sec) lo = mid + 1;
    else hi = mid;
  }
  sessions.splice(lo, 0, tuple);
}

/** Closes the running session, clamping discarded idle time against total `task.timeSpent` unless crash-recovering. */
export function closeActiveSession(
  blob: DeviceBlob,
  endMs: number,
  closedTask: MinimalTaskRef | null,
  config: PluginConfig,
  isCrashRecovery = false,
): SessionTuple[] {
  const active = blob.activeSession;
  if (!active) return [];
  blob.activeSession = null;

  const wallClockSec = Math.max(0, Math.round((endMs - active.startMs) / 1000));
  if (wallClockSec <= 0) return [];

  let workSec = wallClockSec;
  let idleDiscardedSec = 0;

  if (
    !isCrashRecovery &&
    closedTask &&
    closedTask.id === active.taskId &&
    typeof closedTask.timeSpent === 'number' &&
    Number.isFinite(closedTask.timeSpent)
  ) {
    const spDeltaSec = Math.max(0, Math.round((closedTask.timeSpent - active.startTimeSpentMs) / 1000));
    if (wallClockSec > spDeltaSec + IDLE_TOLERANCE_SEC) {
      workSec = spDeltaSec;
      idleDiscardedSec = wallClockSec - spDeltaSec;
    }
  }

  const emitted: SessionTuple[] = [];
  const startSec = Math.floor(active.startMs / 1000);

  if (workSec >= config.minSessionSeconds && workSec > 0) {
    const workTuple: SessionTuple = [startSec, workSec, active.taskId, active.projectId, SESSION_KIND.WORK];
    insertSessionSorted(blob.sessions, workTuple);
    emitted.push(workTuple);
    if (active.taskTitle) blob.taskTitles[active.taskId] = active.taskTitle;
    if (active.projectId && active.projectTitle) {
      blob.projectTitles[active.projectId] = active.projectTitle;
    }
  }

  if (idleDiscardedSec >= config.minSessionSeconds && idleDiscardedSec > 0) {
    const idleTuple: SessionTuple = [startSec + workSec, idleDiscardedSec, active.taskId, active.projectId, SESSION_KIND.IDLE_DISCARDED];
    insertSessionSorted(blob.sessions, idleTuple);
    emitted.push(idleTuple);
  }

  if (emitted.length > 0) blob.updatedAt = endMs;
  return emitted;
}

export function startActiveSession(
  blob: DeviceBlob,
  task: MinimalTaskRef,
  startMs: number,
  ctx: LoggerContext,
): ActiveSessionCheckpoint {
  const projectId = task.projectId || '';
  const projectTitle = projectId ? ctx.projectTitles[projectId] || '' : '';
  const taskTitle = task.title || '';

  const checkpoint: ActiveSessionCheckpoint = {
    taskId: task.id,
    taskTitle,
    projectId,
    projectTitle,
    startMs,
    startTimeSpentMs: typeof task.timeSpent === 'number' && Number.isFinite(task.timeSpent) ? task.timeSpent : 0,
    lastHeartbeatMs: startMs,
    dayKey: formatDayKey(startMs, ctx.startOfNextDayDiffMs),
  };

  blob.activeSession = checkpoint;
  if (taskTitle) blob.taskTitles[task.id] = taskTitle;
  if (task.parentId) {
    if (!blob.taskParents) blob.taskParents = {};
    blob.taskParents[task.id] = task.parentId;
  }
  if (projectId && projectTitle) blob.projectTitles[projectId] = projectTitle;
  blob.updatedAt = startMs;
  return checkpoint;
}

function flushActiveBreak(
  blob: DeviceBlob,
  loggerState: LoggerState,
  nowMs: number,
  config: PluginConfig,
): SessionTuple | null {
  if (!loggerState.activeBreak) return null;
  const breakSec = Math.round((nowMs - loggerState.activeBreak.startMs) / 1000);
  const startSec = Math.floor(loggerState.activeBreak.startMs / 1000);
  loggerState.activeBreak = null;

  if (breakSec >= config.minSessionSeconds && breakSec <= config.maxBreakGapMinutes * 60) {
    const tuple: SessionTuple = [startSec, breakSec, '', '', SESSION_KIND.BREAK];
    insertSessionSorted(blob.sessions, tuple);
    blob.updatedAt = nowMs;
    return tuple;
  }
  return null;
}

export function handleCurrentTaskChange(
  blob: DeviceBlob,
  loggerState: LoggerState,
  previous: MinimalTaskRef | null,
  current: MinimalTaskRef | null,
  nowMs: number,
  ctx: LoggerContext,
): { dirty: boolean; emitted: SessionTuple[] } {
  const emitted: SessionTuple[] = [];
  let dirty = false;

  if (current && loggerState.activeBreak) {
    const breakTuple = flushActiveBreak(blob, loggerState, nowMs, ctx.config);
    if (breakTuple) {
      emitted.push(breakTuple);
      dirty = true;
    }
  }

  if (blob.activeSession) {
    if (current && blob.activeSession.taskId === current.id) {
      blob.activeSession.lastHeartbeatMs = nowMs;
      return { dirty, emitted };
    }
    const closed = closeActiveSession(blob, nowMs, previous, ctx.config);
    if (closed.some((t) => t[4] === SESSION_KIND.IDLE_DISCARDED)) {
      loggerState.activeBreak = null;
    }
    emitted.push(...closed);
    dirty = true;
  }

  if (current) {
    startActiveSession(blob, current, nowMs, ctx);
    dirty = true;
  }

  return { dirty, emitted };
}

export function handleWatchedAction(
  blob: DeviceBlob,
  loggerState: LoggerState,
  actionType: string,
  nowMs: number,
  config: PluginConfig,
): { dirty: boolean } {
  if (!WATCHED_BREAK_ACTIONS.has(actionType)) return { dirty: false };

  const lower = actionType.toLowerCase();
  if (
    lower.includes('start break') ||
    lower.includes('finish pomodoro') ||
    lower.includes('pause pomodoro') ||
    lower.includes('trigger idle')
  ) {
    if (lower.includes('trigger idle') && blob.activeSession) {
      return { dirty: false };
    }
    if (!loggerState.activeBreak) loggerState.activeBreak = { startMs: nowMs };
    return { dirty: false };
  }

  if (
    lower.includes('end break') ||
    lower.includes('start pomodoro') ||
    lower.includes('stop pomodoro') ||
    lower.includes('[idle] reset')
  ) {
    return { dirty: flushActiveBreak(blob, loggerState, nowMs, config) !== null };
  }

  return { dirty: false };
}

export function recoverOrphanedSession(
  blob: DeviceBlob,
  currentTasksById: Record<string, MinimalTaskRef>,
  config: PluginConfig,
): boolean {
  const active = blob.activeSession;
  if (!active) return false;
  const endMs = Math.max(active.startMs, active.lastHeartbeatMs || active.startMs);
  closeActiveSession(blob, endMs, currentTasksById[active.taskId] || null, config, true);
  return true;
}

export function touchHeartbeat(blob: DeviceBlob, nowMs: number, bumpUpdatedAt = true): boolean {
  if (!blob.activeSession) return false;
  blob.activeSession.lastHeartbeatMs = nowMs;
  if (bumpUpdatedAt) blob.updatedAt = nowMs;
  return true;
}
