/**
 * Host-side plugin entry point (`plugin.js`, bundled as an IIFE).
 *
 * Owns all writes to `persistDataSynced` (single-writer model), registers the
 * header button and lifecycle hooks synchronously, and handles iframe requests
 * via `onMessage`.
 */
import type { PluginAPI as PluginAPIType } from '@super-productivity/plugin-api';
import {
  DEFAULT_CONFIG,
  DEFAULT_PREFS,
  DeviceBlob,
  HostMessage,
  HostSnapshot,
  PluginConfig,
  UiPreferences,
} from './types';
import {
  DEVICE_KEY_PREFIX,
  LAST_AUTO_BACKUP_KEY,
  PREFS_KEY,
  applyRetentionRollup,
  buildBackupPayload,
  createEmptyDeviceBlob,
  formatDayKey,
  getDueAutoBackupMonth,
  getOrCreateDeviceId,
  loadMergedStore,
  mergeBackupIntoBlob,
  normalizeConfig,
  normalizePrefs,
  parseDeviceBlob,
} from './storage';
import { serializeBackupJson } from './export';
import {
  WATCHED_BREAK_ACTIONS,
  createLoggerState,
  handleCurrentTaskChange,
  handleWatchedAction,
  recoverOrphanedSession,
  touchHeartbeat,
} from './logger';

declare const PluginAPI: PluginAPIType;

const HEARTBEAT_MS = 5 * 60 * 1000; // 5 minutes

let deviceId = '';
let ownBlob: DeviceBlob = createEmptyDeviceBlob('init');
let config: PluginConfig = { ...DEFAULT_CONFIG };
let prefs: UiPreferences = { ...DEFAULT_PREFS };
let dayContext = { todayStr: formatDayKey(Date.now(), 0), startOfNextDayDiffMs: 0 };
let projectTitles: Record<string, string> = {};
const loggerState = createLoggerState();
let heartbeatTimer: ReturnType<typeof setInterval> | null = null;
let initialized = false;
let initPromise: Promise<void> | null = null;
let saveQueue: Promise<void> = Promise.resolve();

function ownBlobKey(): string {
  return `${DEVICE_KEY_PREFIX}${deviceId}`;
}

/**
 * Starts the 5-minute crash-recovery heartbeat ONLY while a task timer is active.
 * When paused/idle, zero timers run in the background.
 */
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
    .catch((err) => {
      PluginAPI.log?.warn?.('[TimeQuantum] persist failed:', err);
    });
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
    const raw = await PluginAPI.getConfig();
    config = normalizeConfig(raw);
  } catch {
    config = { ...DEFAULT_CONFIG };
  }
}

async function refreshProjectTitles(): Promise<void> {
  try {
    const projects = await PluginAPI.getAllProjects();
    const map: Record<string, string> = {};
    for (const p of projects) {
      map[p.id] = p.title;
    }
    projectTitles = map;
  } catch {
    // Keep existing map
  }
}

async function refreshPrefs(): Promise<void> {
  try {
    const raw = await PluginAPI.loadSyncedData(PREFS_KEY);
    prefs = normalizePrefs(raw ? JSON.parse(raw) : null);
  } catch {
    prefs = normalizePrefs(null);
  }
}

async function readLocalMeta(key: string): Promise<string | null> {
  if (typeof PluginAPI.getSecret === 'function') {
    try {
      return await PluginAPI.getSecret(key);
    } catch {
      // Fallback below
    }
  }
  try {
    return typeof globalThis.localStorage !== 'undefined' ? globalThis.localStorage.getItem(key) : null;
  } catch {
    return null;
  }
}

async function writeLocalMeta(key: string, value: string): Promise<void> {
  if (typeof PluginAPI.setSecret === 'function') {
    try {
      await PluginAPI.setSecret(key, value);
      return;
    } catch {
      // Fallback below
    }
  }
  try {
    if (typeof globalThis.localStorage !== 'undefined') {
      globalThis.localStorage.setItem(key, value);
    }
  } catch {
    // Ignore storage errors
  }
}

let promptShownForMonth = '';

function deviceAutoBackupKey(): string {
  return `${LAST_AUTO_BACKUP_KEY}:${deviceId}`;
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
    );
    const payload = buildBackupPayload(store, Date.now());
    const filename = `time-quantum-backup-${deviceId}-${dueMonth}.json`;
    await PluginAPI.downloadFile(filename, serializeBackupJson(payload));
    await writeLocalMeta(deviceAutoBackupKey(), dueMonth);
    promptShownForMonth = dueMonth;
    PluginAPI.showSnack({ msg: `Monthly backup downloaded: ${filename}`, type: 'SUCCESS' });
  } catch (err) {
    PluginAPI.log?.warn?.('[TimeQuantum] monthly backup failed:', err);
    PluginAPI.showSnack({ msg: `Monthly backup failed: ${String(err)}`, type: 'ERROR' });
  }
}

async function maybePromptAutoMonthlyBackup(): Promise<void> {
  if (!config.autoMonthlyBackup || !deviceId) return;
  const currentMonth = dayContext.todayStr.slice(0, 7);
  const lastBackedUp = await readLocalMeta(deviceAutoBackupKey());
  const dueMonth = getDueAutoBackupMonth(
    config,
    currentMonth,
    lastBackedUp,
    ownBlob.sessions,
    dayContext.startOfNextDayDiffMs,
  );
  // Already backed up on this device (or no sessions from previous month, or already prompted this session)
  if (!dueMonth || promptShownForMonth === dueMonth) return;

  promptShownForMonth = dueMonth;
  PluginAPI.showSnack({
    msg: `No backup from this device for ${dueMonth} yet.`,
    type: 'INFO',
    ico: 'download',
    action: {
      label: 'Backup',
      onClick: () => {
        void performDeviceMonthlyBackup(dueMonth);
      },
    },
  });
}

async function buildHostSnapshot(): Promise<HostSnapshot> {
  await Promise.all([refreshConfig(), refreshDayContext(), refreshPrefs()]);
  const store = await loadMergedStore(
    PluginAPI,
    deviceId,
    ownBlob,
    config,
    Date.now(),
    dayContext.startOfNextDayDiffMs,
  );
  return {
    config,
    prefs,
    dayContext,
    store,
  };
}

// Synchronous registrations at script load (required by SP host; no id field on HeaderBtnCfg)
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
  if (dirty) {
    void enqueuePersistOwnBlob();
  }
  syncHeartbeatTimer();
});

// Fast synchronous filter for Hooks.ACTION so high-frequency ticks incur ~0 overhead
PluginAPI.registerHook(PluginAPI.Hooks.ACTION, ({ action }) => {
  if (!initialized || !action || !WATCHED_BREAK_ACTIONS.has(action.type)) return;
  const { dirty } = handleWatchedAction(ownBlob, loggerState, action.type, Date.now(), config);
  if (dirty) {
    void enqueuePersistOwnBlob();
  }
  syncHeartbeatTimer();
});

if (PluginAPI.Hooks.DAY_CHANGE) {
  PluginAPI.registerHook(PluginAPI.Hooks.DAY_CHANGE, async ({ todayStr }) => {
    if (todayStr) {
      dayContext = { ...dayContext, todayStr };
    }
    await refreshDayContext();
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

      case 'savePrefs': {
        prefs = normalizePrefs(msg.prefs);
        await PluginAPI.persistDataSynced(JSON.stringify(prefs), PREFS_KEY);
        return { ok: true, prefs };
      }

      case 'exportBackup': {
        const snap = await buildHostSnapshot();
        return buildBackupPayload(snap.store, Date.now());
      }

      case 'importBackup': {
        const result = mergeBackupIntoBlob(ownBlob, msg.payload);
        applyRetentionRollup(ownBlob, config, Date.now(), dayContext.startOfNextDayDiffMs);
        await enqueuePersistOwnBlob();
        const snap = await buildHostSnapshot();
        return { ok: true, addedSessions: result.addedSessions, snapshot: snap };
      }

      case 'pruneNow': {
        const rolledUp = applyRetentionRollup(ownBlob, config, Date.now(), dayContext.startOfNextDayDiffMs);
        if (rolledUp > 0) {
          await enqueuePersistOwnBlob();
        }
        const snap = await buildHostSnapshot();
        return { ok: true, rolledUp, snapshot: snap };
      }

      default:
        return { ok: false, error: 'Unknown message type' };
    }
  });
}

// Synchronous teardown per SP docs (returned promises are NOT awaited)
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

// Async startup inside onReady
const init = async (): Promise<void> => {
  await Promise.all([refreshConfig(), refreshDayContext(), refreshProjectTitles(), refreshPrefs()]);
  deviceId = await getOrCreateDeviceId(PluginAPI);

  const rawBlob = await PluginAPI.loadSyncedData(ownBlobKey());
  ownBlob = parseDeviceBlob(rawBlob, deviceId);

  let needsSave = false;

  // Recover orphaned session if app closed mid-timer (include archived tasks for idle clamping)
  if (ownBlob.activeSession) {
    const [tasks, archived] = await Promise.all([
      PluginAPI.getTasks().catch(() => []),
      PluginAPI.getArchivedTasks().catch(() => []),
    ]);
    const byId = Object.fromEntries([...archived, ...tasks].map((t) => [t.id, t]));
    if (recoverOrphanedSession(ownBlob, byId, config)) {
      needsSave = true;
    }
  }

  // Apply retention rollup on startup
  const rolledUp = applyRetentionRollup(ownBlob, config, Date.now(), dayContext.startOfNextDayDiffMs);
  if (rolledUp > 0) {
    needsSave = true;
  }

  initialized = true;
  if (needsSave) {
    await enqueuePersistOwnBlob();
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
