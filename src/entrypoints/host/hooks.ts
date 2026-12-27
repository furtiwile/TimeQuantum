import { RECURRING_OUTCOME } from '../../domain/types';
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
  invalidateMergedStore,
  refreshDayContext,
  refreshPrefs,
  refreshProjectTitles,
} from './hostState';
import { runMaintenance } from './maintenance';

export function registerActionHookIfNeeded(rt: HostRuntime): void {
  if (rt.registeredHooks.actionHook || !rt.powerPrefs.enableActionHook) return;
  rt.registeredHooks.actionHook = true;
  rt.api.registerHook(rt.api.Hooks.ACTION, ({ action }) => {
    if (!rt.initialized || !action || !rt.powerPrefs.enableActionHook) return;
    if (WATCHED_BREAK_ACTIONS.has(action.type)) {
      const { dirty } = handleWatchedAction(rt.ownBlob, rt.loggerState, action.type, Date.now(), rt.config);
      if (dirty) void enqueuePersistOwnBlob(rt);
      syncHeartbeatTimer(rt);
      return;
    }
    const act = action as unknown as {
      type: string;
      task?: { id?: string; projectId?: string; changes?: { dueDay?: string | null } };
    };
    if (act.task?.id && act.task.changes && typeof act.task.changes.dueDay === 'string') {
      const prevDue = rt.ownBlob.pendingRecurring?.[act.task.id]?.dueDay;
      if (prevDue && recordRescheduleIfLater(rt.ownBlob, act.task.id, act.task.projectId || '', prevDue, act.task.changes.dueDay, Date.now())) {
        rt.ownBlob.updatedAt = Date.now();
        void enqueuePersistOwnBlob(rt);
      }
    }
  });
}

export function registerTaskEventHooksIfNeeded(rt: HostRuntime): void {
  if (rt.registeredHooks.taskEventHooks || !rt.powerPrefs.enableTaskEventHooks) return;
  rt.registeredHooks.taskEventHooks = true;
  if (rt.api.Hooks.TASK_COMPLETE) {
    rt.api.registerHook(rt.api.Hooks.TASK_COMPLETE, ({ task }) => {
      if (!rt.initialized || !task?.id || !rt.powerPrefs.enableTaskEventHooks) return;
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
      const pending = rt.ownBlob.pendingRecurring?.[taskId];
      if (!pending) return;
      if (recordRecurringOutcome(rt.ownBlob, pending.dueDay, pending.repeatCfgId, pending.title, RECURRING_OUTCOME.SKIPPED)) {
        delete rt.ownBlob.pendingRecurring?.[taskId];
        rt.ownBlob.updatedAt = Date.now();
        void enqueuePersistOwnBlob(rt);
      }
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
      if (!rt.powerPrefs.deferMaintenanceToUiOpen) {
        await runMaintenance(rt, false);
      }
    });
  }

  rt.api.registerHook(rt.api.Hooks.PERSISTED_DATA_CHANGED, async () => {
    if (!rt.initialized) return;
    invalidateMergedStore(rt);
    await refreshPrefs(rt);
  });

  rt.api.onUnload?.(() => {
    stopHeartbeatTimer(rt);
    const hasActive = Boolean(rt.initialized && rt.deviceId && rt.ownBlob.activeSession);
    if (hasActive) {
      touchHeartbeat(rt.ownBlob, Date.now());
      if (rt.powerPrefs.localOnlyHeartbeat) {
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
