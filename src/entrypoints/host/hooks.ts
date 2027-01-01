import { RECURRING_OUTCOME, STORAGE_KEYS } from '../../domain/types';
import {
  WATCHED_BREAK_ACTIONS,
  handleCurrentTaskChange,
  handleWatchedAction,
  touchHeartbeat,
} from '../../application/tracking/sessionLogger';
import {
  recordRecurringOutcome,
  recordRescheduleIfLater,
  recordTaskCompletion,
} from '../../application/tracking/telemetryTracker';
import { persistLocalCheckpoint, stopHeartbeatTimer, syncHeartbeatTimer } from './heartbeat';
import {
  enqueuePersistOwnBlob,
  flushPersistOwnBlob,
  HostRuntime,
  invalidateRemoteStore,
  refreshDayContext,
  refreshPrefs,
  refreshProjectTitles,
} from './hostState';

function handleDueDayChange(
  rt: HostRuntime,
  taskId: string | undefined,
  projectId: string | null | undefined,
  changes: { dueDay?: string | null } | undefined,
): void {
  if (!taskId || !changes || !('dueDay' in changes)) return;
  const newDue = changes.dueDay;
  if (typeof newDue === 'string' && newDue.length > 0) {
    const prevDue = rt.knownTaskDueDays.get(taskId) ?? rt.ownBlob.pendingRecurring?.[taskId]?.dueDay;
    if (prevDue && recordRescheduleIfLater(rt.ownBlob, taskId, projectId || '', prevDue, newDue, Date.now())) {
      rt.ownBlob.updatedAt = Date.now();
      void enqueuePersistOwnBlob(rt);
    }
    rt.knownTaskDueDays.set(taskId, newDue);
  } else {
    rt.knownTaskDueDays.delete(taskId);
  }
}

export function registerActionHookIfNeeded(rt: HostRuntime): void {
  if (rt.registeredHooks.actionHook || !rt.powerPrefs.enableActionHook) return;
  rt.registeredHooks.actionHook = true;
  rt.api.registerHook(rt.api.Hooks.ACTION, ({ action }) => {
    if (!rt.initialized || !action || !rt.powerPrefs.enableActionHook) return;
    if (WATCHED_BREAK_ACTIONS.has(action.type)) {
      const hadActive = Boolean(rt.ownBlob.activeSession);
      const { dirty } = handleWatchedAction(rt.ownBlob, rt.loggerState, action.type, Date.now(), rt.config);
      if (dirty) void enqueuePersistOwnBlob(rt);
      if (hadActive !== Boolean(rt.ownBlob.activeSession)) syncHeartbeatTimer(rt);
      return;
    }
    const act = action as unknown as {
      type: string;
      task?: { id?: string; projectId?: string; changes?: { dueDay?: string | null } };
    };
    handleDueDayChange(rt, act.task?.id, act.task?.projectId, act.task?.changes);
  });
}

export function registerTaskEventHooksIfNeeded(rt: HostRuntime): void {
  if (rt.registeredHooks.taskEventHooks || !rt.powerPrefs.enableTaskEventHooks) return;
  rt.registeredHooks.taskEventHooks = true;
  if (rt.api.Hooks.TASK_COMPLETE) {
    rt.api.registerHook(rt.api.Hooks.TASK_COMPLETE, ({ task }) => {
      if (!rt.initialized || !task?.id || !rt.powerPrefs.enableTaskEventHooks) return;
      rt.knownTaskDueDays.delete(task.id);
      let changed = recordTaskCompletion(rt.ownBlob, task, Date.now(), rt.dayContext.todayStr, rt.dayContext.startOfNextDayDiffMs);
      if (task.repeatCfgId) {
        const due = task.dueDay || rt.dayContext.todayStr;
        if (recordRecurringOutcome(rt.ownBlob, due, task.repeatCfgId, task.title || '', RECURRING_OUTCOME.DONE)) {
          changed = true;
        }
      }
      if (changed) {
        rt.ownBlob.updatedAt = Date.now();
        void enqueuePersistOwnBlob(rt);
      }
    });
  }

  if (rt.api.Hooks.TASK_DELETE) {
    rt.api.registerHook(rt.api.Hooks.TASK_DELETE, ({ taskId }) => {
      if (!rt.initialized || !taskId || !rt.powerPrefs.enableTaskEventHooks) return;
      rt.knownTaskDueDays.delete(taskId);
      const pending = rt.ownBlob.pendingRecurring?.[taskId];
      if (!pending) return;
      if (recordRecurringOutcome(rt.ownBlob, pending.dueDay, pending.repeatCfgId, pending.title, RECURRING_OUTCOME.SKIPPED)) {
        delete rt.ownBlob.pendingRecurring?.[taskId];
        rt.ownBlob.updatedAt = Date.now();
        void enqueuePersistOwnBlob(rt);
      }
    });
  }

  const taskUpdateHook = (rt.api.Hooks as Record<string, string | undefined>).TASK_UPDATE;
  if (taskUpdateHook && !rt.powerPrefs.enableActionHook) {
    (rt.api.registerHook as (hook: string, cb: (payload: {
      taskId?: string;
      task?: { id?: string; projectId?: string | null };
      changes?: { dueDay?: string | null };
    }) => void) => void)(taskUpdateHook, (payload) => {
      if (!rt.initialized || !rt.powerPrefs.enableTaskEventHooks || rt.powerPrefs.enableActionHook) return;
      if (!payload?.changes || !('dueDay' in payload.changes)) return;
      const taskId = payload.taskId ?? payload.task?.id;
      handleDueDayChange(rt, taskId, payload.task?.projectId, payload.changes);
    });
  }
}

export function registerCoreHooks(rt: HostRuntime): void {
  rt.api.registerHook(rt.api.Hooks.CURRENT_TASK_CHANGE, ({ previous, current }) => {
    if (!rt.initialized) return;
    const nowMs = Date.now();
    const { dirty } = handleCurrentTaskChange(rt.ownBlob, rt.loggerState, previous, current, nowMs, {
      config: rt.config,
      startOfNextDayDiffMs: rt.dayContext.startOfNextDayDiffMs,
      projectTitles: rt.projectTitles,
    });
    if (dirty) void enqueuePersistOwnBlob(rt);
    syncHeartbeatTimer(rt);
    const missingProjectId = current?.projectId && !rt.projectTitles[current.projectId] ? current.projectId : '';
    if (missingProjectId) {
      void refreshProjectTitles(rt).then(() => {
        const title = rt.projectTitles[missingProjectId];
        if (!title) return;
        let updated = false;
        if (rt.ownBlob.projectTitles[missingProjectId] !== title) {
          rt.ownBlob.projectTitles[missingProjectId] = title;
          updated = true;
        }
        if (rt.ownBlob.activeSession?.projectId === missingProjectId && !rt.ownBlob.activeSession.projectTitle) {
          rt.ownBlob.activeSession.projectTitle = title;
          updated = true;
        }
        if (updated) void enqueuePersistOwnBlob(rt);
      });
    }
  });

  if (rt.api.Hooks.DAY_CHANGE) {
    rt.api.registerHook(rt.api.Hooks.DAY_CHANGE, async ({ todayStr }) => {
      if (todayStr) rt.dayContext = { ...rt.dayContext, todayStr };
      await refreshDayContext(rt);
    });
  }

  rt.api.registerHook(rt.api.Hooks.PERSISTED_DATA_CHANGED, async () => {
    if (!rt.initialized || rt.pendingSelfPersists > 0) return;
    invalidateRemoteStore(rt);
    await refreshPrefs(rt);
  });

  rt.api.onUnload?.(() => {
    stopHeartbeatTimer(rt);
    const hasActive = Boolean(rt.initialized && rt.deviceId && rt.ownBlob.activeSession);
    if (hasActive) {
      touchHeartbeat(rt.ownBlob, Date.now(), !rt.powerPrefs.localOnlyHeartbeat);
      if (rt.powerPrefs.localOnlyHeartbeat) {
        try {
          if (typeof globalThis.localStorage !== 'undefined' && rt.ownBlob.activeSession) {
            globalThis.localStorage.setItem(
              STORAGE_KEYS.ACTIVE_CHECKPOINT_KEY,
              JSON.stringify(rt.ownBlob.activeSession),
            );
          }
        } catch {
          // Ignore synchronous localStorage failures
        }
        void persistLocalCheckpoint(rt);
        if (rt.persistTimer !== null) void flushPersistOwnBlob(rt);
        return;
      }
      void flushPersistOwnBlob(rt);
      return;
    }
    if (rt.persistTimer !== null) {
      void flushPersistOwnBlob(rt);
    }
  });
}
