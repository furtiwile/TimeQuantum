import type { PluginAPI as PluginAPIType } from '@super-productivity/plugin-api';
import {
  DEFAULT_CONFIG,
  DEFAULT_PREFS,
  DayContext,
  DeviceBlob,
  DevicePowerPrefs,
  LocalBackupReceipt,
  LocalBackupStatus,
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
import { computeStoreBackupHash } from '../../application/storage/backupService';
import { isCompressedNotesPayload, utf8ByteLength } from '../../application/storage/compression';
import { readLocalMeta, writeLocalMeta } from '../../infrastructure/syncedStorage';

export interface HostRuntime {
  api: PluginAPIType;
  logger: LoggerPort;
  deviceId: string;
  ownBlob: DeviceBlob;
  ownRecentNotes: Record<string, string>;
  ownArchiveNotes: Record<string, string>;
  combinedOwnNotesCache: Record<string, string> | null;
  notesLoaded: boolean;
  notesLoadPromise: Promise<void> | null;
  lastMaintDay: string | null;
  maintPromise: Promise<void> | null;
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
  activeArchiveYears: Set<string> | 'all';
  ownStoreDirty: boolean;
  remoteStoreDirty: boolean;
  lastBackupReceipt: LocalBackupReceipt | null;
  backupHistory: LocalBackupReceipt[];
  lastAutoBackupMonth: string | null;
  backupMetaLoaded: boolean;
}

export function createHostRuntime(api: PluginAPIType, logger: LoggerPort): HostRuntime {
  return {
    api,
    logger,
    deviceId: '',
    ownBlob: createEmptyDeviceBlob('init'),
    ownRecentNotes: {},
    ownArchiveNotes: {},
    combinedOwnNotesCache: null,
    notesLoaded: false,
    notesLoadPromise: null,
    lastMaintDay: null,
    maintPromise: null,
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
    activeArchiveYears: new Set(),
    ownStoreDirty: true,
    remoteStoreDirty: true,
    lastBackupReceipt: null,
    backupHistory: [],
    lastAutoBackupMonth: null,
    backupMetaLoaded: false,
  };
}

const MAX_BACKUP_HISTORY = 5;

function isValidReceipt(raw: unknown): raw is LocalBackupReceipt {
  if (!raw || typeof raw !== 'object') return false;
  const r = raw as Partial<LocalBackupReceipt>;
  return (
    typeof r.exportedAtMs === 'number' &&
    Number.isFinite(r.exportedAtMs) &&
    typeof r.exportedDay === 'string' &&
    typeof r.filename === 'string' &&
    (r.scope === 'full' || r.scope === 'custom') &&
    (r.format === 'json.gz' || r.format === 'json') &&
    typeof r.byteSize === 'number' &&
    typeof r.sessionCount === 'number' &&
    typeof r.noteCount === 'number' &&
    typeof r.habitCount === 'number' &&
    typeof r.dataHash === 'string' &&
    typeof r.integrityHash === 'string'
  );
}

export async function ensureBackupMetaLoaded(rt: HostRuntime): Promise<void> {
  if (rt.backupMetaLoaded || !rt.deviceId) return;
  const [rawReceipt, rawHistory, rawAutoMonth] = await Promise.all([
    readLocalMeta(rt.api, STORAGE_KEYS.LOCAL_BACKUP_RECEIPT_KEY),
    readLocalMeta(rt.api, STORAGE_KEYS.LOCAL_BACKUP_HISTORY_KEY),
    readLocalMeta(rt.api, deviceAutoBackupKey(rt)),
  ]);
  if (rawReceipt) {
    try {
      const parsed = JSON.parse(rawReceipt);
      if (isValidReceipt(parsed)) rt.lastBackupReceipt = parsed;
    } catch {
      rt.lastBackupReceipt = null;
    }
  }
  if (rawHistory) {
    try {
      const parsed = JSON.parse(rawHistory);
      if (Array.isArray(parsed)) {
        rt.backupHistory = parsed.filter(isValidReceipt).slice(0, MAX_BACKUP_HISTORY);
      }
    } catch {
      rt.backupHistory = [];
    }
  }
  rt.lastAutoBackupMonth = rawAutoMonth || null;
  rt.backupMetaLoaded = true;
}

export async function recordBackupReceipt(rt: HostRuntime, receipt: LocalBackupReceipt): Promise<void> {
  await ensureBackupMetaLoaded(rt);
  if (!isValidReceipt(receipt)) return;
  const history = [receipt, ...rt.backupHistory.filter((h) => h.exportedAtMs !== receipt.exportedAtMs || h.filename !== receipt.filename)].slice(
    0,
    MAX_BACKUP_HISTORY,
  );
  rt.backupHistory = history;
  await writeLocalMeta(rt.api, STORAGE_KEYS.LOCAL_BACKUP_HISTORY_KEY, JSON.stringify(history));
  if (receipt.scope === 'full') {
    rt.lastBackupReceipt = receipt;
    await writeLocalMeta(rt.api, STORAGE_KEYS.LOCAL_BACKUP_RECEIPT_KEY, JSON.stringify(receipt));
    const currentMonth = rt.dayContext.todayStr.slice(0, 7);
    rt.lastAutoBackupMonth = currentMonth;
    await writeLocalMeta(rt.api, deviceAutoBackupKey(rt), currentMonth);
  }
}

export function buildLocalBackupStatus(rt: HostRuntime, store: MergedStoreData, nowMs = Date.now()): LocalBackupStatus {
  const currentDataHash = computeStoreBackupHash(store);
  const currentSessionCount = store.sessions.length;
  const currentNoteCount = Object.keys(store.taskNotes || {}).length;
  const currentHabitCount = Object.keys(store.habits || {}).length;
  const hasContent = currentSessionCount > 0 || currentNoteCount > 0 || currentHabitCount > 0;
  const last = rt.lastBackupReceipt;
  const deltaSessions = last ? currentSessionCount - last.sessionCount : currentSessionCount;
  const deltaNotes = last ? currentNoteCount - last.noteCount : currentNoteCount;
  const deltaHabits = last ? currentHabitCount - last.habitCount : currentHabitCount;
  const hasChangesSinceBackup = !last || last.dataHash !== currentDataHash;
  const daysSinceLastBackup = last ? Math.max(0, Math.floor((nowMs - last.exportedAtMs) / 86_400_000)) : null;
  const reminderDays = rt.powerPrefs.backupReminderDays ?? 30;
  const isOverdue =
    reminderDays > 0 &&
    hasContent &&
    hasChangesSinceBackup &&
    (daysSinceLastBackup === null || daysSinceLastBackup >= reminderDays);

  return {
    lastReceipt: last,
    history: rt.backupHistory,
    currentDataHash,
    currentSessionCount,
    currentNoteCount,
    currentHabitCount,
    deltaSessions,
    deltaNotes,
    deltaHabits,
    hasChangesSinceBackup,
    daysSinceLastBackup,
    reminderDays,
    isOverdue,
    lastAutoBackupMonth: rt.lastAutoBackupMonth,
  };
}

export function invalidateOwnNotesCache(rt: HostRuntime): void {
  rt.combinedOwnNotesCache = null;
}

export function invalidateOwnStore(rt: HostRuntime): void {
  rt.ownStoreDirty = true;
}

export function invalidateRemoteStore(rt: HostRuntime): void {
  rt.remoteStoreDirty = true;
}

export function invalidateMergedStore(rt: HostRuntime): void {
  rt.ownStoreDirty = true;
  rt.remoteStoreDirty = true;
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
  if (!rt.combinedOwnNotesCache) {
    rt.combinedOwnNotesCache = { ...rt.ownArchiveNotes, ...rt.ownRecentNotes };
  }
  return rt.combinedOwnNotesCache;
}

export function currentNotesStorageInfo(rt: HostRuntime) {
  return {
    recentBytes: utf8ByteLength(rt.lastPersistedRecentPayload),
    archiveBytes: utf8ByteLength(rt.lastPersistedArchivePayload),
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
  const key = ownBlobKey(rt);
  const waiters = rt.persistWaiters.splice(0);
  return new Promise<boolean>((outerResolve) => {
    let ok = true;
    rt.saveQueue = rt.saveQueue
      .then(async () => {
        const snapshotStr = JSON.stringify(rt.ownBlob);
        if (snapshotStr === rt.lastPersistedBlobStr) return;
        await runSelfPersist(rt, () => rt.api.persistDataSynced(snapshotStr, key));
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
  invalidateOwnStore(rt);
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
  const fallbackDiff = rt.dayContext.startOfNextDayDiffMs;
  rt.dayContext = {
    todayStr: rt.dayContext.todayStr || formatDayKey(Date.now(), fallbackDiff),
    startOfNextDayDiffMs: fallbackDiff,
  };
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
