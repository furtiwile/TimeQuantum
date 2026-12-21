import type { PluginAPI as PluginAPIType } from '@super-productivity/plugin-api';
import {
  DEFAULT_CONFIG,
  DEFAULT_PREFS,
  DayContext,
  DeviceBlob,
  HostMessage,
  HostSnapshot,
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
  deleteDisabledHabitsFromBlob,
  deleteHabitFromBlob,
  getDueAutoBackupMonth,
  mergeBackupIntoBlob,
  mergeHabits,
  restoreHabitInBlob,
} from '../application/retentionService';
import { serializeBackupJson } from '../application/exportService';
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

function ownBlobKey(): string {
  return `${STORAGE_KEYS.DEVICE_KEY_PREFIX}${deviceId}`;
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

async function performDeviceMonthlyBackup(dueMonth: string): Promise<void> {
  if (typeof PluginAPI.downloadFile !== 'function') return;
  try {
    const store = await loadMergedStore(PluginAPI, deviceId, ownBlob, config, Date.now(), dayContext.startOfNextDayDiffMs);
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

async function buildHostSnapshot(): Promise<HostSnapshot> {
  await Promise.all([refreshConfig(), refreshDayContext(), refreshPrefs()]);
  if (await syncHabitsSnapshot()) {
    await enqueuePersistOwnBlob();
  }
  const store = await loadMergedStore(PluginAPI, deviceId, ownBlob, config, Date.now(), dayContext.startOfNextDayDiffMs);
  return { config, prefs, dayContext, store };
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
  if (!initialized || !action || !WATCHED_BREAK_ACTIONS.has(action.type)) return;
  const { dirty } = handleWatchedAction(ownBlob, loggerState, action.type, Date.now(), config);
  if (dirty) void enqueuePersistOwnBlob();
  syncHeartbeatTimer();
});

if (PluginAPI.Hooks.DAY_CHANGE) {
  PluginAPI.registerHook(PluginAPI.Hooks.DAY_CHANGE, async ({ todayStr }) => {
    if (todayStr) dayContext = { ...dayContext, todayStr };
    await refreshDayContext();
    if (await syncHabitsSnapshot()) await enqueuePersistOwnBlob();
    await maybePromptAutoMonthlyBackup();
  });
}

PluginAPI.registerHook(PluginAPI.Hooks.PERSISTED_DATA_CHANGED, async () => {
  if (!initialized) return;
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
        return buildHostSnapshot();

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
        await enqueuePersistOwnBlob();
        return { ok: true, addedSessions: result.addedSessions, snapshot: await buildHostSnapshot() };
      }

      case 'pruneNow': {
        const rolledUp = applyRetentionRollup(ownBlob, config, Date.now(), dayContext.startOfNextDayDiffMs);
        if (rolledUp > 0) await enqueuePersistOwnBlob();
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

  let needsSave = false;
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

  initialized = true;
  if (needsSave) await enqueuePersistOwnBlob();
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
