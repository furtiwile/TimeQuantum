import type { PluginAPI as PluginAPIType } from '@super-productivity/plugin-api';
import {
  DEFAULT_CONFIG,
  DEFAULT_PREFS,
  DayContext,
  DeviceBlob,
  DevicePowerPrefs,
  MergedStoreData,
  PluginConfig,
  RegisteredHooksState,
  STORAGE_KEYS,
  UiPreferences,
} from '../../domain/types';
import type { LoggerPort } from '../../domain/interfaces';
import { createEmptyDeviceBlob, createPowerPreset, normalizeConfig, normalizePrefs } from '../../domain/config';
import { formatDayKey } from '../../domain/time';
import { createLoggerState, LoggerState } from '../../application/tracking/sessionLogger';
import { isCompressedNotesPayload } from '../../application/storage/compression';

export interface HostRuntime {
  api: PluginAPIType;
  logger: LoggerPort;
  deviceId: string;
  ownBlob: DeviceBlob;
  ownRecentNotes: Record<string, string>;
  ownArchiveNotes: Record<string, string>;
  notesLoaded: boolean;
  notesLoadPromise: Promise<void> | null;
  lastMaintDay: string | null;
  lastPersistedBlobStr: string;
  lastPersistedRecentPayload: string;
  lastPersistedArchivePayload: string;
  lastNotesRollupDay: string | null;
  config: PluginConfig;
  prefs: UiPreferences;
  powerPrefs: DevicePowerPrefs;
  registeredHooks: RegisteredHooksState;
  dayContext: DayContext;
  projectTitles: Record<string, string>;
  loggerState: LoggerState;
  heartbeatTimer: ReturnType<typeof setInterval> | null;
  activeHeartbeatIntervalMs: number;
  initialized: boolean;
  initPromise: Promise<void> | null;
  saveQueue: Promise<void>;
  persistTimer: ReturnType<typeof setTimeout> | null;
  persistWaiters: Array<(ok: boolean) => void>;
  pendingSelfPersists: number;
  hasLocalCheckpoint: boolean;
  lastForcedMaintAt: number;
  knownTaskDueDays: Map<string, string>;
  promptShownForMonth: string;
  cachedMergedStore: MergedStoreData | null;
  mergedStoreDirty: boolean;
}

export function createHostRuntime(api: PluginAPIType, logger: LoggerPort): HostRuntime {
  return {
    api,
    logger,
    deviceId: '',
    ownBlob: createEmptyDeviceBlob('init'),
    ownRecentNotes: {},
    ownArchiveNotes: {},
    notesLoaded: false,
    notesLoadPromise: null,
    lastMaintDay: null,
    lastPersistedBlobStr: '',
    lastPersistedRecentPayload: '',
    lastPersistedArchivePayload: '',
    lastNotesRollupDay: null,
    config: { ...DEFAULT_CONFIG },
    prefs: { ...DEFAULT_PREFS },
    powerPrefs: createPowerPreset('full', false),
    registeredHooks: { actionHook: false, taskEventHooks: false },
    dayContext: { todayStr: formatDayKey(Date.now(), 0), startOfNextDayDiffMs: 0 },
    projectTitles: {},
    loggerState: createLoggerState(),
    heartbeatTimer: null,
    activeHeartbeatIntervalMs: 0,
    initialized: false,
    initPromise: null,
    saveQueue: Promise.resolve(),
    persistTimer: null,
    persistWaiters: [],
    pendingSelfPersists: 0,
    hasLocalCheckpoint: false,
    lastForcedMaintAt: 0,
    knownTaskDueDays: new Map(),
    promptShownForMonth: '',
    cachedMergedStore: null,
    mergedStoreDirty: true,
  };
}

export function invalidateMergedStore(rt: HostRuntime): void {
  rt.mergedStoreDirty = true;
}

export function ownBlobKey(rt: HostRuntime): string {
  return `${STORAGE_KEYS.DEVICE_KEY_PREFIX}${rt.deviceId}`;
}

export function ownNotesArchiveKey(rt: HostRuntime): string {
  return `${STORAGE_KEYS.NOTES_KEY_PREFIX}${rt.deviceId}`;
}

export function ownNotesRecentKey(rt: HostRuntime): string {
  return `${STORAGE_KEYS.NOTES_RECENT_KEY_PREFIX}${rt.deviceId}`;
}

export function notesRollupMetaKey(rt: HostRuntime): string {
  return `${STORAGE_KEYS.LAST_NOTES_ROLLUP_DAY_KEY}:${rt.deviceId}`;
}

export function deviceAutoBackupKey(rt: HostRuntime): string {
  return `${STORAGE_KEYS.LAST_AUTO_BACKUP_KEY}:${rt.deviceId}`;
}

export function combinedOwnNotes(rt: HostRuntime): Record<string, string> {
  return { ...rt.ownArchiveNotes, ...rt.ownRecentNotes };
}

export function currentNotesStorageInfo(rt: HostRuntime) {
  return {
    recentBytes: rt.lastPersistedRecentPayload.length,
    archiveBytes: rt.lastPersistedArchivePayload.length,
    archiveCompressed: isCompressedNotesPayload(rt.lastPersistedArchivePayload),
    lastRollupDay: rt.lastNotesRollupDay,
  };
}

const PERSIST_COALESCE_MS = 1500;

/** Tracks in-flight plugin writes so echoed `PERSISTED_DATA_CHANGED` events can be suppressed. */
export async function runSelfPersist<T>(rt: HostRuntime, fn: () => Promise<T>): Promise<T> {
  rt.pendingSelfPersists += 1;
  try {
    return await fn();
  } finally {
    rt.pendingSelfPersists = Math.max(0, rt.pendingSelfPersists - 1);
  }
}

/** Seeds known due days from live open tasks so non-recurring reschedules can be detected. */
export function seedKnownTaskDueDays(
  rt: HostRuntime,
  tasks: ReadonlyArray<{ id: string; dueDay?: string | null }>,
): void {
  rt.knownTaskDueDays.clear();
  for (let i = 0; i < tasks.length; i++) {
    const t = tasks[i];
    if (t.id && typeof t.dueDay === 'string' && t.dueDay.length > 0) {
      rt.knownTaskDueDays.set(t.id, t.dueDay);
    }
  }
}

export function flushPersistOwnBlob(rt: HostRuntime): Promise<boolean> {
  if (rt.persistTimer !== null) {
    clearTimeout(rt.persistTimer);
    rt.persistTimer = null;
  }
  if (!rt.deviceId) {
    const waiters = rt.persistWaiters.splice(0);
    for (const resolve of waiters) resolve(true);
    return Promise.resolve(true);
  }
  const snapshotStr = JSON.stringify(rt.ownBlob);
  const key = ownBlobKey(rt);
  const waiters = rt.persistWaiters.splice(0);
  if (snapshotStr === rt.lastPersistedBlobStr) {
    for (const resolve of waiters) resolve(true);
    return Promise.resolve(true);
  }
  return new Promise<boolean>((outerResolve) => {
    let ok = true;
    rt.saveQueue = rt.saveQueue
      .then(() => runSelfPersist(rt, () => rt.api.persistDataSynced(snapshotStr, key)))
      .then(() => {
        rt.lastPersistedBlobStr = snapshotStr;
      })
      .catch((err) => {
        ok = false;
        rt.logger.warn('persist failed:', err);
      })
      .finally(() => {
        for (const resolve of waiters) resolve(ok);
        outerResolve(ok);
      });
  });
}

export function enqueuePersistOwnBlob(rt: HostRuntime, immediate = false): Promise<boolean> {
  if (!rt.deviceId) return Promise.resolve(true);
  invalidateMergedStore(rt);
  if (immediate) return flushPersistOwnBlob(rt);

  return new Promise<boolean>((resolve) => {
    rt.persistWaiters.push(resolve);
    if (rt.persistTimer === null) {
      rt.persistTimer = setTimeout(() => {
        rt.persistTimer = null;
        void flushPersistOwnBlob(rt);
      }, PERSIST_COALESCE_MS);
    }
  });
}

export async function refreshDayContext(rt: HostRuntime): Promise<void> {
  if (typeof rt.api.getDayContext === 'function') {
    try {
      const ctx = await rt.api.getDayContext();
      if (ctx && typeof ctx.todayStr === 'string') {
        rt.dayContext = {
          todayStr: ctx.todayStr,
          startOfNextDayDiffMs:
            typeof ctx.startOfNextDayDiffMs === 'number' && Number.isFinite(ctx.startOfNextDayDiffMs)
              ? ctx.startOfNextDayDiffMs
              : 0,
        };
        return;
      }
    } catch {
      // Fallback below
    }
  }
  rt.dayContext = { todayStr: formatDayKey(Date.now(), 0), startOfNextDayDiffMs: 0 };
}

export async function refreshConfig(rt: HostRuntime): Promise<void> {
  try {
    rt.config = normalizeConfig(await rt.api.getConfig());
  } catch {
    rt.config = { ...DEFAULT_CONFIG };
  }
}

export async function refreshProjectTitles(rt: HostRuntime): Promise<void> {
  try {
    const projects = await rt.api.getAllProjects();
    rt.projectTitles = Object.fromEntries(projects.map((p) => [p.id, p.title]));
  } catch {
    // Keep existing map
  }
}

export async function refreshPrefs(rt: HostRuntime): Promise<void> {
  try {
    const raw = await rt.api.loadSyncedData(STORAGE_KEYS.PREFS_KEY);
    rt.prefs = normalizePrefs(raw ? JSON.parse(raw) : null);
  } catch {
    rt.prefs = normalizePrefs(null);
  }
}
