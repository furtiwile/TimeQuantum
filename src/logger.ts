/**
 * Pure session & break state machine for real-time tracking.
 *
 * Handles start/switch/pause transitions, midnight-safe idle clamping against
 * total `task.timeSpent`, micro-click filtering, best-effort explicit break
 * actions, and heartbeat crash recovery.
 */
import {
  ActiveSessionCheckpoint,
  DeviceBlob,
  PluginConfig,
  SessionTuple,
} from './types';
import { formatDayKey } from './storage';

export interface MinimalTaskRef {
  id: string;
  title?: string;
  projectId?: string | null;
  timeSpent?: number;
}

export interface LoggerContext {
  config: PluginConfig;
  startOfNextDayDiffMs: number;
  projectTitles: Record<string, string>;
}

const IDLE_TOLERANCE_SEC = 15;

/**
 * Fast-path set of known SP action types for explicit Pomodoro / Take-a-Break events.
 * Treated as best-effort enrichment; implicit gap detection in analytics.ts is the reliable backbone.
 */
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

export interface ActiveBreakState {
  startMs: number;
}

export interface LoggerState {
  activeBreak: ActiveBreakState | null;
}

export function createLoggerState(): LoggerState {
  return { activeBreak: null };
}

export function closeActiveSession(
  blob: DeviceBlob,
  endMs: number,
  closedTask: MinimalTaskRef | null,
  config: PluginConfig,
): SessionTuple[] {
  const active = blob.activeSession;
  if (!active) return [];
  blob.activeSession = null;

  const wallClockSec = Math.max(0, Math.round((endMs - active.startMs) / 1000));
  if (wallClockSec <= 0) return [];

  let workSec = wallClockSec;
  let idleDiscardedSec = 0;

  // Midnight-safe idle clamping: compare against total task.timeSpent delta
  if (closedTask && typeof closedTask.timeSpent === 'number' && Number.isFinite(closedTask.timeSpent)) {
    const spDeltaSec = Math.max(0, Math.round((closedTask.timeSpent - active.startTimeSpentMs) / 1000));
    if (wallClockSec > spDeltaSec + IDLE_TOLERANCE_SEC) {
      workSec = spDeltaSec;
      idleDiscardedSec = wallClockSec - spDeltaSec;
    }
  }

  const emitted: SessionTuple[] = [];
  const startSec = Math.floor(active.startMs / 1000);

  if (workSec >= config.minSessionSeconds && workSec > 0) {
    const workTuple: SessionTuple = [startSec, workSec, active.taskId, active.projectId, 0];
    blob.sessions.push(workTuple);
    emitted.push(workTuple);
    if (active.taskTitle) blob.taskTitles[active.taskId] = active.taskTitle;
    if (active.projectId && active.projectTitle) {
      blob.projectTitles[active.projectId] = active.projectTitle;
    }
  }

  if (idleDiscardedSec >= config.minSessionSeconds && idleDiscardedSec > 0) {
    const idleStartSec = startSec + workSec;
    const idleTuple: SessionTuple = [idleStartSec, idleDiscardedSec, active.taskId, active.projectId, 2];
    blob.sessions.push(idleTuple);
    emitted.push(idleTuple);
  }

  if (emitted.length > 0) {
    blob.updatedAt = endMs;
  }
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
  if (projectId && projectTitle) blob.projectTitles[projectId] = projectTitle;
  blob.updatedAt = startMs;
  return checkpoint;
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

  // Close any open explicit break if a task starts
  if (current && loggerState.activeBreak) {
    const breakSec = Math.round((nowMs - loggerState.activeBreak.startMs) / 1000);
    if (breakSec >= ctx.config.minSessionSeconds && breakSec <= ctx.config.maxBreakGapMinutes * 60) {
      const tuple: SessionTuple = [Math.floor(loggerState.activeBreak.startMs / 1000), breakSec, '', '', 1];
      blob.sessions.push(tuple);
      emitted.push(tuple);
      dirty = true;
    }
    loggerState.activeBreak = null;
  }

  // Close existing active session if task changed or stopped
  if (blob.activeSession) {
    if (current && blob.activeSession.taskId === current.id) {
      blob.activeSession.lastHeartbeatMs = nowMs;
      return { dirty, emitted };
    }
    const closed = closeActiveSession(blob, nowMs, previous, ctx.config);
    emitted.push(...closed);
    dirty = true;
  }

  // Start new active session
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
  if (!WATCHED_BREAK_ACTIONS.has(actionType)) {
    return { dirty: false };
  }

  const lower = actionType.toLowerCase();
  if (lower.includes('start break') || lower.includes('finish pomodoro')) {
    if (!loggerState.activeBreak) {
      loggerState.activeBreak = { startMs: nowMs };
    }
    return { dirty: false };
  }

  if (lower.includes('end break') || lower.includes('start pomodoro') || lower.includes('stop pomodoro')) {
    if (loggerState.activeBreak) {
      const breakSec = Math.round((nowMs - loggerState.activeBreak.startMs) / 1000);
      loggerState.activeBreak = null;
      if (breakSec >= config.minSessionSeconds && breakSec <= config.maxBreakGapMinutes * 60) {
        blob.sessions.push([Math.floor(nowMs / 1000) - breakSec, breakSec, '', '', 1]);
        blob.updatedAt = nowMs;
        return { dirty: true };
      }
    }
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
  const taskRef = currentTasksById[active.taskId] || null;
  closeActiveSession(blob, endMs, taskRef, config);
  return true;
}

export function touchHeartbeat(blob: DeviceBlob, nowMs: number): boolean {
  if (!blob.activeSession) return false;
  blob.activeSession.lastHeartbeatMs = nowMs;
  blob.updatedAt = nowMs;
  return true;
}
