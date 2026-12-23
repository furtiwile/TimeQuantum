import type { PluginAPI as PluginAPIType } from '@super-productivity/plugin-api';
import {
  DEFAULT_CONFIG,
  DEFAULT_PREFS,
  DayContext,
  DeviceBlob,
  HostMessage,
  HostSnapshot,
  MergedStoreData,
  PluginConfig,
  STORAGE_KEYS,
  UiPreferences,
} from '../domain/types';
import { createEmptyDeviceBlob, normalizeConfig, normalizePrefs, parseDeviceBlob, sanitizeHabitsMap } from '../domain/config';
import { formatDayKey } from '../domain/time';
import {
  WATCHED_BREAK_ACTIONS,
  createLoggerState,
  handleCurrentTaskChange,
  handleWatchedAction,
  recoverOrphanedSession,
  touchHeartbeat,
} from '../application/sessionLogger';
import {
  applyRetentionRollup,
  buildBackupPayload,
  collectUsedTaskIds,
  deleteDisabledHabitsFromBlob,
  deleteHabitFromBlob,
  getDueAutoBackupMonth,
  mergeBackupIntoBlob,
  mergeHabits,
  restoreHabitInBlob,
} from '../application/retentionService';
import {
  compressNotesMap,
  decompressNotesMap,
  estimateNotesStorage,
  isCompressedNotesPayload,
  mergeTaskNotes,
  partitionNotesByAge,
  pruneTaskNotes,
  serializeNotesPlain,
} from '../application/compression';
import {
  applyHabitEditToBlob,
  deleteSessionFromBlob,
  mergeSessionsInBlob,
  splitSessionInBlob,
  upsertManualSession,
} from '../application/sessionEditor';
import { serializeBackupJson } from '../application/exportService';
import {
  reconcilePendingRecurring,
  recordDailyGoalSnapshot,
  recordRecurringOutcome,
  recordRescheduleIfLater,
  recordTaskCompletion,
  snapshotDailyPlan,
  snapshotTaskTags,
} from '../application/telemetryTracker';
import { RECURRING_OUTCOME } from '../domain/types';
import {
  getOrCreateDeviceId,
  loadMergedStore,
  readLocalMeta,
  writeLocalMeta,
} from '../infrastructure/syncedStorage';
import { createPluginLogger } from '../infrastructure/pluginLogger';

declare const PluginAPI: PluginAPIType;

const HEARTBEAT_MS = 5 * 60 * 1000;
const logger = createPluginLogger('TimeQuantum', PluginAPI.log?.warn?.bind(PluginAPI.log));

let deviceId = '';
let ownBlob: DeviceBlob = createEmptyDeviceBlob('init');
let ownRecentNotes: Record<string, string> = {};
let ownArchiveNotes: Record<string, string> = {};
let lastPersistedRecentPayload = '';
let lastPersistedArchivePayload = '';
let lastNotesRollupDay: string | null = null;
let config: PluginConfig = { ...DEFAULT_CONFIG };
let prefs: UiPreferences = { ...DEFAULT_PREFS };
let dayContext: DayContext = { todayStr: formatDayKey(Date.now(), 0), startOfNextDayDiffMs: 0 };
let projectTitles: Record<string, string> = {};
const loggerState = createLoggerState();
let heartbeatTimer: ReturnType<typeof setInterval> | null = null;
let initialized = false;
let initPromise: Promise<void> | null = null;
let saveQueue: Promise<void> = Promise.resolve();
let promptShownForMonth = '';
let cachedMergedStore: MergedStoreData | null = null;
let mergedStoreDirty = true;

function invalidateMergedStore(): void {
  mergedStoreDirty = true;
}

function ownBlobKey(): string {
  return `${STORAGE_KEYS.DEVICE_KEY_PREFIX}${deviceId}`;
}

function ownNotesArchiveKey(): string {
  return `${STORAGE_KEYS.NOTES_KEY_PREFIX}${deviceId}`;
}

function ownNotesRecentKey(): string {
  return `${STORAGE_KEYS.NOTES_RECENT_KEY_PREFIX}${deviceId}`;
}

function combinedOwnNotes(): Record<string, string> {
  return { ...ownArchiveNotes, ...ownRecentNotes };
}

function currentNotesStorageInfo() {
  return {
    recentBytes: lastPersistedRecentPayload.length,
    archiveBytes: lastPersistedArchivePayload.length,
    archiveCompressed: isCompressedNotesPayload(lastPersistedArchivePayload),
    lastRollupDay: lastNotesRollupDay,
  };
}

function notesRollupMetaKey(): string {
  return `${STORAGE_KEYS.LAST_NOTES_ROLLUP_DAY_KEY}:${deviceId}`;
}

function deviceAutoBackupKey(): string {
  return `${STORAGE_KEYS.LAST_AUTO_BACKUP_KEY}:${deviceId}`;
}

function syncHeartbeatTimer(): void {
  const shouldRun = initialized && Boolean(ownBlob.activeSession);
  if (shouldRun && heartbeatTimer === null) {
    heartbeatTimer = setInterval(() => {
      if (touchHeartbeat(ownBlob, Date.now())) {
        void enqueuePersistOwnBlob();
      } else {
        syncHeartbeatTimer();
      }
    }, HEARTBEAT_MS);
  } else if (!shouldRun && heartbeatTimer !== null) {
    clearInterval(heartbeatTimer);
    heartbeatTimer = null;
  }
}

function enqueuePersistOwnBlob(): Promise<void> {
  if (!deviceId) return Promise.resolve();
  invalidateMergedStore();
  const snapshotStr = JSON.stringify(ownBlob);
  const key = ownBlobKey();
  saveQueue = saveQueue
    .then(() => PluginAPI.persistDataSynced(snapshotStr, key))
    .catch((err) => logger.warn('persist failed:', err));
  return saveQueue;
}

async function refreshDayContext(): Promise<void> {
  if (typeof PluginAPI.getDayContext === 'function') {
    try {
      const ctx = await PluginAPI.getDayContext();
      if (ctx && typeof ctx.todayStr === 'string') {
        dayContext = {
          todayStr: ctx.todayStr,
          startOfNextDayDiffMs: typeof ctx.startOfNextDayDiffMs === 'number' ? ctx.startOfNextDayDiffMs : 0,
        };
        return;
      }
    } catch {
      // Fallback below
    }
  }
  dayContext = { todayStr: formatDayKey(Date.now(), 0), startOfNextDayDiffMs: 0 };
}

async function refreshConfig(): Promise<void> {
  try {
    config = normalizeConfig(await PluginAPI.getConfig());
  } catch {
    config = { ...DEFAULT_CONFIG };
  }
}

async function refreshProjectTitles(): Promise<void> {
  try {
    const projects = await PluginAPI.getAllProjects();
    projectTitles = Object.fromEntries(projects.map((p) => [p.id, p.title]));
  } catch {
    // Keep existing map
  }
}

async function refreshPrefs(): Promise<void> {
  try {
    const raw = await PluginAPI.loadSyncedData(STORAGE_KEYS.PREFS_KEY);
    prefs = normalizePrefs(raw ? JSON.parse(raw) : null);
  } catch {
    prefs = normalizePrefs(null);
  }
}

function enqueuePersistRecentNotes(): Promise<void> {
  if (!deviceId) return Promise.resolve();
  const payload = serializeNotesPlain(ownRecentNotes);
  if (payload === lastPersistedRecentPayload) return Promise.resolve();
  invalidateMergedStore();
  lastPersistedRecentPayload = payload;
  const key = ownNotesRecentKey();
  saveQueue = saveQueue
    .then(() => PluginAPI.persistDataSynced(payload, key))
    .catch((err) => logger.warn('recent notes persist failed:', err));
  return saveQueue;
}

function enqueuePersistArchiveNotes(): Promise<void> {
  if (!deviceId) return Promise.resolve();
  const payload = compressNotesMap(ownArchiveNotes);
  if (payload === lastPersistedArchivePayload) return Promise.resolve();
  invalidateMergedStore();
  lastPersistedArchivePayload = payload;
  const key = ownNotesArchiveKey();
  saveQueue = saveQueue
    .then(() => PluginAPI.persistDataSynced(payload, key))
    .catch((err) => logger.warn('archive notes persist failed:', err));
  return saveQueue;
}

async function runNotesRollup(force = false): Promise<boolean> {
  if (!deviceId) return false;
  const today = dayContext.todayStr;
  if (!force && lastNotesRollupDay === today) return false;

  const combined = combinedOwnNotes();
  const pruned = pruneTaskNotes(combined, collectUsedTaskIds(ownBlob));
  const partitioned = partitionNotesByAge(
    pruned.pruned,
    ownBlob.sessions,
    prefs.notesCompressionMode,
    prefs.notesCompressionDays,
    Math.floor(Date.now() / 1000),
  );
  ownRecentNotes = partitioned.recent;
  ownArchiveNotes = partitioned.archive;
  await Promise.all([enqueuePersistRecentNotes(), enqueuePersistArchiveNotes()]);
  lastNotesRollupDay = today;
  await writeLocalMeta(PluginAPI, notesRollupMetaKey(), today);
  return true;
}

async function syncNotesAndParentsSnapshot(): Promise<{ blobChanged: boolean; notesChanged: boolean }> {
  try {
    const [tasks, archived] = await Promise.all([
      PluginAPI.getTasks().catch(() => []),
      PluginAPI.getArchivedTasks().catch(() => []),
    ]);
    const allTasks = [...archived, ...tasks];
    const taskById = new Map(allTasks.map((t) => [t.id, t]));
    const usedIds = collectUsedTaskIds(ownBlob);
    let blobChanged = false;
    let notesChanged = false;

    const incomingNotes: Record<string, string> = {};
    for (const t of allTasks) {
      if (!usedIds.has(t.id)) continue;
      if (t.parentId && ownBlob.taskParents?.[t.id] !== t.parentId) {
        if (!ownBlob.taskParents) ownBlob.taskParents = {};
        ownBlob.taskParents[t.id] = t.parentId;
        blobChanged = true;
      }
      if (t.parentId) {
        const parent = taskById.get(t.parentId);
        if (parent?.title && ownBlob.taskTitles[t.parentId] !== parent.title) {
          ownBlob.taskTitles[t.parentId] = parent.title;
          blobChanged = true;
        }
      }
      const note = (t as { notes?: string }).notes;
      if (typeof note === 'string' && note.length > 0) {
        incomingNotes[t.id] = note;
      }
    }

    for (const [id, text] of Object.entries(incomingNotes)) {
      const currentText = ownRecentNotes[id] ?? ownArchiveNotes[id];
      if (currentText !== text) {
        ownRecentNotes[id] = text;
        notesChanged = true;
      }
    }

    if (blobChanged) ownBlob.updatedAt = Date.now();
    return { blobChanged, notesChanged };
  } catch {
    return { blobChanged: false, notesChanged: false };
  }
}

async function performDeviceMonthlyBackup(dueMonth: string): Promise<void> {
  if (typeof PluginAPI.downloadFile !== 'function') return;
  try {
    const store = await loadMergedStore(
      PluginAPI,
      deviceId,
      ownBlob,
      config,
      Date.now(),
      dayContext.startOfNextDayDiffMs,
      combinedOwnNotes(),
      currentNotesStorageInfo(),
    );
    const filename = `time-quantum-backup-${deviceId}-${dueMonth}.json`;
    await PluginAPI.downloadFile(filename, serializeBackupJson(buildBackupPayload(store, Date.now())));
    await writeLocalMeta(PluginAPI, deviceAutoBackupKey(), dueMonth);
    promptShownForMonth = dueMonth;
    PluginAPI.showSnack({ msg: `Monthly backup downloaded: ${filename}`, type: 'SUCCESS' });
  } catch (err) {
    logger.warn('monthly backup failed:', err);
    PluginAPI.showSnack({ msg: `Monthly backup failed: ${String(err)}`, type: 'ERROR' });
  }
}

async function maybePromptAutoMonthlyBackup(): Promise<void> {
  if (!config.autoMonthlyBackup || !deviceId) return;
  const lastBackedUp = await readLocalMeta(PluginAPI, deviceAutoBackupKey());
  const dueMonth = getDueAutoBackupMonth(
    config,
    dayContext.todayStr.slice(0, 7),
    lastBackedUp,
    ownBlob.sessions,
    dayContext.startOfNextDayDiffMs,
  );
  if (!dueMonth || promptShownForMonth === dueMonth) return;

  promptShownForMonth = dueMonth;
  PluginAPI.showSnack({
    msg: `No backup from this device for ${dueMonth} yet.`,
    type: 'INFO',
    ico: 'download',
    action: { label: 'Backup', onClick: () => void performDeviceMonthlyBackup(dueMonth) },
  });
}

async function syncHabitsSnapshot(): Promise<boolean> {
  if (typeof PluginAPI.getAppState !== 'function') return false;
  try {
    const state = await PluginAPI.getAppState();
    const incoming = sanitizeHabitsMap(state?.simpleCounters);
    if (Object.keys(incoming).length === 0) return false;
    const { merged, changed } = mergeHabits(ownBlob.habits || {}, incoming, new Set(ownBlob.deletedHabitIds || []));
    if (changed) {
      ownBlob.habits = merged;
      ownBlob.updatedAt = Date.now();
    }
    return changed;
  } catch {
    return false;
  }
}

async function syncTelemetrySnapshot(): Promise<boolean> {
  try {
    const [tasks, archived, tags, appState] = await Promise.all([
      PluginAPI.getTasks().catch(() => []),
      PluginAPI.getArchivedTasks().catch(() => []),
      PluginAPI.getAllTags().catch(() => []),
      typeof PluginAPI.getAppState === 'function' ? PluginAPI.getAppState().catch(() => null) : Promise.resolve(null),
    ]);
    let changed = false;
    if (recordDailyGoalSnapshot(ownBlob, dayContext.todayStr, config.dailyGoalMinutes)) changed = true;
    if (snapshotTaskTags(ownBlob, [...archived, ...tasks], tags, collectUsedTaskIds(ownBlob))) changed = true;
    if (
      reconcilePendingRecurring(
        ownBlob,
        tasks,
        archived,
        (appState?.taskRepeatCfgs || undefined) as Record<string, { id?: string; title?: string } | undefined> | undefined,
        dayContext.todayStr,
      )
    ) {
      changed = true;
    }
    if (snapshotDailyPlan(ownBlob, tasks, dayContext.todayStr)) changed = true;
    if (changed) ownBlob.updatedAt = Date.now();
    return changed;
  } catch {
    return false;
  }
}

async function buildHostSnapshot(isBackground = false): Promise<HostSnapshot> {
  if (!isBackground) {
    await Promise.all([refreshConfig(), refreshDayContext(), refreshPrefs()]);
    const habitChanged = await syncHabitsSnapshot();
    const telemetryChanged = await syncTelemetrySnapshot();
    const { blobChanged, notesChanged } = await syncNotesAndParentsSnapshot();
    if (habitChanged || telemetryChanged || blobChanged) {
      await enqueuePersistOwnBlob();
    }
    if (notesChanged) {
      await enqueuePersistRecentNotes();
    }
  }
  if (!cachedMergedStore || mergedStoreDirty || !isBackground) {
    cachedMergedStore = await loadMergedStore(
      PluginAPI,
      deviceId,
      ownBlob,
      config,
      Date.now(),
      dayContext.startOfNextDayDiffMs,
      combinedOwnNotes(),
      currentNotesStorageInfo(),
    );
    mergedStoreDirty = false;
  }
  return { config, prefs, dayContext, store: cachedMergedStore };
}

PluginAPI.registerHeaderButton({
  label: 'TimeQuantum',
  icon: 'insights',
  onClick: () => PluginAPI.showIndexHtmlAsView(),
});

PluginAPI.registerHook(PluginAPI.Hooks.CURRENT_TASK_CHANGE, async ({ previous, current }) => {
  if (!initialized) return;
  if (current?.projectId && !projectTitles[current.projectId]) {
    await refreshProjectTitles();
  }
  const { dirty } = handleCurrentTaskChange(ownBlob, loggerState, previous, current, Date.now(), {
    config,
    startOfNextDayDiffMs: dayContext.startOfNextDayDiffMs,
    projectTitles,
  });
  if (dirty) void enqueuePersistOwnBlob();
  syncHeartbeatTimer();
});

PluginAPI.registerHook(PluginAPI.Hooks.ACTION, ({ action }) => {
  if (!initialized || !action) return;
  if (WATCHED_BREAK_ACTIONS.has(action.type)) {
    const { dirty } = handleWatchedAction(ownBlob, loggerState, action.type, Date.now(), config);
    if (dirty) void enqueuePersistOwnBlob();
    syncHeartbeatTimer();
    return;
  }
  const act = action as unknown as {
    type: string;
    task?: { id?: string; projectId?: string; changes?: { dueDay?: string | null } };
    id?: string;
    targetDay?: string;
  };
  if (act.task?.id && act.task.changes && typeof act.task.changes.dueDay === 'string') {
    const prevDue = ownBlob.pendingRecurring?.[act.task.id]?.dueDay || dayContext.todayStr;
    if (recordRescheduleIfLater(ownBlob, act.task.id, act.task.projectId || '', prevDue, act.task.changes.dueDay, Date.now())) {
      ownBlob.updatedAt = Date.now();
      void enqueuePersistOwnBlob();
    }
  }
});

if (PluginAPI.Hooks.TASK_COMPLETE) {
  PluginAPI.registerHook(PluginAPI.Hooks.TASK_COMPLETE, ({ task }) => {
    if (!initialized || !task?.id) return;
    let changed = recordTaskCompletion(ownBlob, task, Date.now(), dayContext.todayStr, dayContext.startOfNextDayDiffMs);
    if (task.repeatCfgId) {
      const due = task.dueDay || dayContext.todayStr;
      if (recordRecurringOutcome(ownBlob, due, task.repeatCfgId, task.title || '', RECURRING_OUTCOME.DONE)) {
        changed = true;
      }
    }
    if (changed) {
      ownBlob.updatedAt = Date.now();
      void enqueuePersistOwnBlob();
    }
  });
}

if (PluginAPI.Hooks.TASK_DELETE) {
  PluginAPI.registerHook(PluginAPI.Hooks.TASK_DELETE, ({ taskId }) => {
    if (!initialized || !taskId) return;
    const pending = ownBlob.pendingRecurring?.[taskId];
    if (!pending) return;
    if (recordRecurringOutcome(ownBlob, pending.dueDay, pending.repeatCfgId, pending.title, RECURRING_OUTCOME.SKIPPED)) {
      delete ownBlob.pendingRecurring?.[taskId];
      ownBlob.updatedAt = Date.now();
      void enqueuePersistOwnBlob();
    }
  });
}

if (PluginAPI.Hooks.DAY_CHANGE) {
  PluginAPI.registerHook(PluginAPI.Hooks.DAY_CHANGE, async ({ todayStr }) => {
    if (todayStr) dayContext = { ...dayContext, todayStr };
    await refreshDayContext();
    const h = await syncHabitsSnapshot();
    const t = await syncTelemetrySnapshot();
    if (h || t) await enqueuePersistOwnBlob();
    await runNotesRollup();
    await maybePromptAutoMonthlyBackup();
  });
}

PluginAPI.registerHook(PluginAPI.Hooks.PERSISTED_DATA_CHANGED, async () => {
  if (!initialized) return;
  invalidateMergedStore();
  await refreshPrefs();
});

if (typeof PluginAPI.onMessage === 'function') {
  PluginAPI.onMessage(async (rawMsg: unknown) => {
    if (initPromise) await initPromise;
    const msg = rawMsg as HostMessage | null;
    if (!msg || typeof msg !== 'object' || typeof msg.type !== 'string') {
      return { ok: false, error: 'Invalid message' };
    }

    switch (msg.type) {
      case 'getSnapshot':
        return buildHostSnapshot(Boolean(msg.isBackground));

      case 'savePrefs':
        prefs = normalizePrefs(msg.prefs);
        await PluginAPI.persistDataSynced(JSON.stringify(prefs), STORAGE_KEYS.PREFS_KEY);
        return { ok: true, prefs };

      case 'exportBackup': {
        const snap = await buildHostSnapshot();
        return buildBackupPayload(snap.store, Date.now());
      }

      case 'importBackup': {
        const result = mergeBackupIntoBlob(ownBlob, msg.payload);
        applyRetentionRollup(ownBlob, config, Date.now(), dayContext.startOfNextDayDiffMs);
        let notesChanged = false;
        if (msg.payload.taskNotes) {
          const merged = mergeTaskNotes(ownRecentNotes, msg.payload.taskNotes);
          ownRecentNotes = merged.merged;
          notesChanged = merged.changed;
        }
        await enqueuePersistOwnBlob();
        if (notesChanged) await runNotesRollup(true);
        return { ok: true, addedSessions: result.addedSessions, snapshot: await buildHostSnapshot() };
      }

      case 'pruneNow': {
        const rolledUp = applyRetentionRollup(ownBlob, config, Date.now(), dayContext.startOfNextDayDiffMs);
        if (rolledUp > 0) await enqueuePersistOwnBlob();
        await runNotesRollup(true);
        return { ok: true, rolledUp, snapshot: await buildHostSnapshot() };
      }

      case 'deleteHabit': {
        deleteHabitFromBlob(ownBlob, msg.habitId);
        await enqueuePersistOwnBlob();
        return { ok: true, snapshot: await buildHostSnapshot() };
      }

      case 'restoreHabit': {
        restoreHabitInBlob(ownBlob, msg.habitId);
        await syncHabitsSnapshot();
        await enqueuePersistOwnBlob();
        return { ok: true, snapshot: await buildHostSnapshot() };
      }

      case 'deleteDisabledHabits': {
        const removed = deleteDisabledHabitsFromBlob(ownBlob);
        if (removed > 0) await enqueuePersistOwnBlob();
        return { ok: true, removed, snapshot: await buildHostSnapshot() };
      }

      case 'upsertSession': {
        upsertManualSession(ownBlob, {
          originalKey: msg.originalKey,
          startSec: msg.startSec,
          durationSec: msg.durationSec,
          taskId: msg.taskId,
          title: msg.title,
          projectId: msg.projectId,
          projectTitle: msg.projectTitle,
          kind: msg.kind,
        });
        await enqueuePersistOwnBlob();
        if (msg.taskId && typeof msg.note === 'string') {
          if (msg.note.length > 0) {
            ownRecentNotes[msg.taskId] = msg.note;
            await enqueuePersistRecentNotes();
          } else {
            delete ownRecentNotes[msg.taskId];
            if (msg.taskId in ownArchiveNotes) {
              delete ownArchiveNotes[msg.taskId];
              await enqueuePersistArchiveNotes();
            }
            await enqueuePersistRecentNotes();
          }
        }
        return { ok: true, snapshot: await buildHostSnapshot() };
      }

      case 'deleteSession': {
        deleteSessionFromBlob(ownBlob, msg.key);
        await enqueuePersistOwnBlob();
        return { ok: true, snapshot: await buildHostSnapshot() };
      }

      case 'splitSession': {
        const ok = splitSessionInBlob(ownBlob, msg.key, msg.splitAtSec, msg.gapSec ?? 0);
        if (ok) await enqueuePersistOwnBlob();
        return { ok, snapshot: await buildHostSnapshot() };
      }

      case 'mergeSessions': {
        const ok = mergeSessionsInBlob(ownBlob, msg.keyA, msg.keyB);
        if (ok) await enqueuePersistOwnBlob();
        return { ok, snapshot: await buildHostSnapshot() };
      }

      case 'editHabit': {
        applyHabitEditToBlob(ownBlob, {
          habitId: msg.habitId,
          title: msg.title,
          dayKey: msg.dayKey,
          value: msg.value,
        });
        await enqueuePersistOwnBlob();
        const extApi = PluginAPI as PluginAPIType & {
          setSimpleCounterDate?: (id: string, date: string, value: number) => Promise<void>;
          updateSimpleCounter?: (id: string, updates: { title?: string }) => Promise<void>;
        };
        if (typeof extApi.setSimpleCounterDate === 'function') {
          try {
            await extApi.setSimpleCounterDate(msg.habitId, msg.dayKey, msg.value);
          } catch (err) {
            logger.warn('setSimpleCounterDate failed:', err);
          }
        } else if (msg.dayKey === dayContext.todayStr && typeof PluginAPI.setCounter === 'function') {
          try {
            await PluginAPI.setCounter(msg.habitId, msg.value);
          } catch (err) {
            logger.warn('setCounter failed:', err);
          }
        }
        if (msg.title && typeof extApi.updateSimpleCounter === 'function') {
          try {
            await extApi.updateSimpleCounter(msg.habitId, { title: msg.title });
          } catch (err) {
            logger.warn('updateSimpleCounter failed:', err);
          }
        }
        return { ok: true, snapshot: await buildHostSnapshot() };
      }

      case 'estimateNotesStorage': {
        const report = estimateNotesStorage(
          combinedOwnNotes(),
          ownBlob.sessions,
          currentNotesStorageInfo(),
          Math.floor(Date.now() / 1000),
        );
        return { ok: true, report };
      }

      case 'applyNotesCompression': {
        prefs = normalizePrefs({
          ...prefs,
          notesCompressionMode: msg.mode,
          notesCompressionDays: msg.days,
        });
        await PluginAPI.persistDataSynced(JSON.stringify(prefs), STORAGE_KEYS.PREFS_KEY);
        await runNotesRollup(true);
        return { ok: true, snapshot: await buildHostSnapshot() };
      }

      case 'setDeviceLabel': {
        ownBlob.deviceLabel = typeof msg.label === 'string' ? msg.label.trim().slice(0, 32) : '';
        ownBlob.updatedAt = Date.now();
        await enqueuePersistOwnBlob();
        return { ok: true, snapshot: await buildHostSnapshot() };
      }

      default:
        return { ok: false, error: 'Unknown message type' };
    }
  });
}

PluginAPI.onUnload?.(() => {
  if (heartbeatTimer !== null) {
    clearInterval(heartbeatTimer);
    heartbeatTimer = null;
  }
  if (initialized && deviceId && ownBlob.activeSession) {
    touchHeartbeat(ownBlob, Date.now());
    void PluginAPI.persistDataSynced(JSON.stringify(ownBlob), ownBlobKey());
  }
});

const init = async (): Promise<void> => {
  await Promise.all([refreshConfig(), refreshDayContext(), refreshProjectTitles(), refreshPrefs()]);
  deviceId = await getOrCreateDeviceId(PluginAPI);
  ownBlob = parseDeviceBlob(await PluginAPI.loadSyncedData(ownBlobKey()), deviceId);
  const [rawArchiveNotes, rawRecentNotes, storedRollupDay] = await Promise.all([
    PluginAPI.loadSyncedData(ownNotesArchiveKey()),
    PluginAPI.loadSyncedData(ownNotesRecentKey()),
    readLocalMeta(PluginAPI, notesRollupMetaKey()),
  ]);
  ownArchiveNotes = decompressNotesMap(rawArchiveNotes);
  ownRecentNotes = decompressNotesMap(rawRecentNotes);
  lastPersistedArchivePayload = rawArchiveNotes || '';
  lastPersistedRecentPayload = rawRecentNotes || '';
  lastNotesRollupDay = storedRollupDay;

  let needsSave = false;
  let needsNotesSave = false;
  if (ownBlob.activeSession) {
    const [tasks, archived] = await Promise.all([
      PluginAPI.getTasks().catch(() => []),
      PluginAPI.getArchivedTasks().catch(() => []),
    ]);
    const byId = Object.fromEntries([...archived, ...tasks].map((t) => [t.id, t]));
    if (recoverOrphanedSession(ownBlob, byId, config)) needsSave = true;
  }
  if (applyRetentionRollup(ownBlob, config, Date.now(), dayContext.startOfNextDayDiffMs) > 0) {
    needsSave = true;
  }
  if (await syncHabitsSnapshot()) {
    needsSave = true;
  }
  if (await syncTelemetrySnapshot()) {
    needsSave = true;
  }
  const notesSync = await syncNotesAndParentsSnapshot();
  if (notesSync.blobChanged) needsSave = true;
  if (notesSync.notesChanged) needsNotesSave = true;

  initialized = true;
  if (needsSave) await enqueuePersistOwnBlob();
  if (lastNotesRollupDay !== dayContext.todayStr) {
    await runNotesRollup(true);
  } else if (needsNotesSave) {
    await enqueuePersistRecentNotes();
  }
  syncHeartbeatTimer();
  await maybePromptAutoMonthlyBackup();
};

if (typeof PluginAPI.onReady === 'function') {
  PluginAPI.onReady(() => {
    initPromise = init();
    return initPromise;
  });
} else {
  initPromise = init();
}
