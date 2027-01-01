import type { PluginAPI as PluginAPIType } from '@super-productivity/plugin-api';
import { HostSnapshot, STORAGE_KEYS } from '../../domain/types';
import { sanitizeHabitsMap } from '../../domain/config';
import { collectUsedTaskIds } from '../../application/storage/retentionService';
import { archiveExpiredOwnData } from './archiveSync';
import { buildBackupPayload, computeStoreBackupHash, getDueAutoBackupMonth } from '../../application/storage/backupService';
import { mergeHabits } from '../../application/storage/habitStore';
import { serializeBackupJson } from '../../application/storage/exportService';
import { utf8ByteLength } from '../../application/storage/compression';
import {
  reconcilePendingRecurring,
  recordDailyGoalSnapshot,
  snapshotDailyPlan,
  snapshotTaskTags,
} from '../../application/tracking/telemetryTracker';
import { loadMergedStore } from '../../application/storage/mergedStoreLoader';
import { discoverDeviceKeys, readLocalMeta, writeLocalMeta } from '../../infrastructure/syncedStorage';
import {
  buildLocalBackupStatus,
  combinedOwnNotes,
  currentNotesStorageInfo,
  deviceAutoBackupKey,
  enqueuePersistOwnBlob,
  ensureBackupMetaLoaded,
  HostRuntime,
  recordBackupReceipt,
  refreshConfig,
  refreshDayContext,
  refreshPrefs,
  seedKnownTaskDueDays,
} from './hostState';
import {
  enqueuePersistArchiveNotes,
  enqueuePersistRecentNotes,
  ensureNotesLoaded,
  runNotesRollup,
  syncNotesAndParentsSnapshot,
  TaskSnapshot,
} from './notesSync';

type TagSnapshot = Awaited<ReturnType<PluginAPIType['getAllTags']>>;
type AppStateSnapshot = Awaited<ReturnType<PluginAPIType['getAppState']>> | null;

export async function performDeviceMonthlyBackup(rt: HostRuntime, dueMonth: string): Promise<void> {
  if (typeof rt.api.downloadFile !== 'function') return;
  try {
    await ensureNotesLoaded(rt);
    const store = await loadMergedStore(
      rt.api,
      rt.deviceId,
      rt.ownBlob,
      rt.config,
      Date.now(),
      rt.dayContext.startOfNextDayDiffMs,
      combinedOwnNotes(rt),
      currentNotesStorageInfo(rt),
      true,
      'all',
      discoverDeviceKeys,
    );
    const filename = `time-quantum-backup-${rt.deviceId}-${dueMonth}.json`;
    const payload = buildBackupPayload(store, Date.now(), rt.prefs, undefined, rt.deviceId, rt.dayContext.startOfNextDayDiffMs);
    const jsonText = serializeBackupJson(payload);
    await rt.api.downloadFile(filename, jsonText);
    await recordBackupReceipt(rt, {
      exportedAtMs: Date.now(),
      exportedDay: rt.dayContext.todayStr,
      filename,
      scope: 'full',
      format: 'json',
      byteSize: utf8ByteLength(jsonText),
      sessionCount: payload.sessions.length,
      noteCount: Object.keys(payload.taskNotes || {}).length,
      habitCount: Object.keys(payload.habits || {}).length,
      dataHash: computeStoreBackupHash(store),
      integrityHash: payload.integrityHash || '',
    });
    await writeLocalMeta(rt.api, deviceAutoBackupKey(rt), dueMonth);
    rt.promptShownForMonth = dueMonth;
    rt.api.showSnack({ msg: `Monthly backup downloaded: ${filename}`, type: 'SUCCESS' });
  } catch (err) {
    rt.logger.warn('monthly backup failed:', err);
    rt.api.showSnack({ msg: `Monthly backup failed: ${String(err)}`, type: 'ERROR' });
  }
}

export async function maybePromptAutoMonthlyBackup(rt: HostRuntime): Promise<void> {
  if (!rt.config.autoMonthlyBackup || !rt.deviceId) return;
  const lastBackedUp = await readLocalMeta(rt.api, deviceAutoBackupKey(rt));
  const dueMonth = getDueAutoBackupMonth(
    rt.config,
    rt.dayContext.todayStr.slice(0, 7),
    lastBackedUp,
    rt.ownBlob.sessions,
    rt.dayContext.startOfNextDayDiffMs,
  );
  if (!dueMonth || rt.promptShownForMonth === dueMonth) return;

  rt.promptShownForMonth = dueMonth;
  rt.api.showSnack({
    msg: `No backup from this device for ${dueMonth} yet.`,
    type: 'INFO',
    ico: 'download',
    action: { label: 'Backup', onClick: () => void performDeviceMonthlyBackup(rt, dueMonth) },
  });
}

export async function syncHabitsSnapshot(rt: HostRuntime, prefetchedState?: AppStateSnapshot): Promise<boolean> {
  if (typeof rt.api.getAppState !== 'function') return false;
  try {
    const state = prefetchedState !== undefined ? prefetchedState : await rt.api.getAppState();
    const incoming = sanitizeHabitsMap(state?.simpleCounters);
    if (Object.keys(incoming).length === 0) return false;
    const { merged, changed } = mergeHabits(rt.ownBlob.habits || {}, incoming, new Set(rt.ownBlob.deletedHabitIds || []));
    if (changed) {
      rt.ownBlob.habits = merged;
      rt.ownBlob.updatedAt = Date.now();
    }
    return changed;
  } catch {
    return false;
  }
}

export async function syncTelemetrySnapshot(
  rt: HostRuntime,
  prefetchedTasks?: TaskSnapshot,
  prefetchedArchived?: TaskSnapshot,
  prefetchedTags?: TagSnapshot,
  prefetchedState?: AppStateSnapshot,
  prefetchedAllTasks?: TaskSnapshot,
  prefetchedUsedIds?: ReadonlySet<string>,
): Promise<boolean> {
  try {
    const [tasks, archived, tags, appState] =
      prefetchedTasks && prefetchedArchived && prefetchedTags && prefetchedState !== undefined
        ? [prefetchedTasks, prefetchedArchived, prefetchedTags, prefetchedState]
        : await Promise.all([
            rt.api.getTasks().catch(() => []),
            rt.api.getArchivedTasks().catch(() => []),
            rt.api.getAllTags().catch(() => []),
            typeof rt.api.getAppState === 'function' ? rt.api.getAppState().catch(() => null) : Promise.resolve(null),
          ]);
    seedKnownTaskDueDays(rt, tasks);
    const allTasks = prefetchedAllTasks ?? [...archived, ...tasks];
    const usedIds = prefetchedUsedIds ?? collectUsedTaskIds(rt.ownBlob);
    let changed = false;
    if (recordDailyGoalSnapshot(rt.ownBlob, rt.dayContext.todayStr, rt.config.dailyGoalMinutes)) changed = true;
    if (snapshotTaskTags(rt.ownBlob, allTasks, tags, usedIds)) changed = true;
    if (
      reconcilePendingRecurring(
        rt.ownBlob,
        tasks,
        archived,
        (appState?.taskRepeatCfgs || undefined) as Record<string, { id?: string; title?: string } | undefined> | undefined,
        rt.dayContext.todayStr,
      )
    ) {
      changed = true;
    }
    if (snapshotDailyPlan(rt.ownBlob, tasks, rt.dayContext.todayStr)) changed = true;
    if (changed) rt.ownBlob.updatedAt = Date.now();
    return changed;
  } catch {
    return false;
  }
}

async function runMaintenanceImpl(rt: HostRuntime, force: boolean): Promise<void> {
  if (!rt.deviceId) return;
  if (!force && rt.lastMaintDay === rt.dayContext.todayStr) return;

  const syncNotes = rt.powerPrefs.syncNotesOnDevice;
  const shouldArchive = rt.lastMaintDay !== rt.dayContext.todayStr;
  if (syncNotes && shouldArchive) {
    await ensureNotesLoaded(rt);
  }
  const [tasks, archived, tags, appState] = await Promise.all([
    rt.api.getTasks().catch(() => []),
    rt.api.getArchivedTasks().catch(() => []),
    rt.api.getAllTags().catch(() => []),
    typeof rt.api.getAppState === 'function' ? rt.api.getAppState().catch(() => null) : Promise.resolve(null),
  ]);

  let blobChanged = false;
  if (shouldArchive && (await archiveExpiredOwnData(rt, Date.now())) > 0) {
    blobChanged = true;
  }
  const allTasks = [...archived, ...tasks];
  const usedIds = collectUsedTaskIds(rt.ownBlob);
  if (await syncHabitsSnapshot(rt, appState)) blobChanged = true;
  if (await syncTelemetrySnapshot(rt, tasks, archived, tags, appState, allTasks, usedIds)) blobChanged = true;
  const notesSync = await syncNotesAndParentsSnapshot(rt, tasks, archived, syncNotes, allTasks, usedIds);
  if (notesSync.blobChanged) blobChanged = true;

  let allPersisted = true;
  if (blobChanged) {
    if (!(await enqueuePersistOwnBlob(rt))) allPersisted = false;
  }
  if (syncNotes) {
    if (rt.lastNotesRollupDay !== rt.dayContext.todayStr) {
      if (!(await runNotesRollup(rt, true))) allPersisted = false;
    } else {
      if (notesSync.notesChanged && !(await enqueuePersistRecentNotes(rt))) allPersisted = false;
      if (notesSync.archiveNotesChanged && !(await enqueuePersistArchiveNotes(rt))) allPersisted = false;
    }
  }
  if (allPersisted) {
    rt.lastMaintDay = rt.dayContext.todayStr;
    if (force) rt.lastForcedMaintAt = Date.now();
    await writeLocalMeta(rt.api, STORAGE_KEYS.LAST_MAINT_DAY_KEY, rt.lastMaintDay);
  }
  await maybePromptAutoMonthlyBackup(rt);
}

export async function runMaintenance(rt: HostRuntime, force: boolean): Promise<void> {
  if (!rt.deviceId) return;
  if (!force && rt.lastMaintDay === rt.dayContext.todayStr) return;
  if (rt.maintPromise) return rt.maintPromise;
  const p = runMaintenanceImpl(rt, force);
  rt.maintPromise = p;
  return p.finally(() => {
    if (rt.maintPromise === p) rt.maintPromise = null;
  });
}

const FORCED_MAINT_COOLDOWN_MS = 5 * 60_000;

export async function buildHostSnapshot(
  rt: HostRuntime,
  isBackground = false,
  archiveYears?: string[] | 'all',
): Promise<HostSnapshot> {
  if (archiveYears === 'all') {
    if (rt.activeArchiveYears !== 'all') {
      rt.activeArchiveYears = 'all';
      rt.remoteStoreDirty = true;
    }
  } else if (archiveYears && archiveYears.length > 0 && rt.activeArchiveYears !== 'all') {
    for (let i = 0; i < archiveYears.length; i++) {
      const y = archiveYears[i];
      if (!rt.activeArchiveYears.has(y)) {
        rt.activeArchiveYears.add(y);
        rt.remoteStoreDirty = true;
      }
    }
  }

  if (!isBackground) {
    await Promise.all([refreshConfig(rt), refreshDayContext(rt), refreshPrefs(rt)]);
    const recentlyForced =
      rt.lastMaintDay === rt.dayContext.todayStr &&
      Date.now() - rt.lastForcedMaintAt < FORCED_MAINT_COOLDOWN_MS;
    if (!recentlyForced) {
      await runMaintenance(rt, true);
    }
  }
  if (rt.powerPrefs.syncNotesOnDevice) {
    await ensureNotesLoaded(rt);
  }
  const effectiveYears: string[] | 'all' =
    rt.activeArchiveYears === 'all' ? 'all' : Array.from(rt.activeArchiveYears);
  const missingArchive = (() => {
    if (!rt.cachedMergedStore?.archiveInfo) return false;
    const loaded = new Set(rt.cachedMergedStore.archiveInfo.loadedYears);
    const needed = effectiveYears === 'all' ? rt.cachedMergedStore.archiveInfo.years : effectiveYears;
    return needed.some((y) => rt.cachedMergedStore!.archiveInfo!.years.includes(y) && !loaded.has(y));
  })();
  const refreshRemote = !rt.cachedMergedStore || rt.remoteStoreDirty || missingArchive;
  if (!rt.cachedMergedStore || rt.ownStoreDirty || rt.remoteStoreDirty || missingArchive) {
    rt.cachedMergedStore = await loadMergedStore(
      rt.api,
      rt.deviceId,
      rt.ownBlob,
      rt.config,
      Date.now(),
      rt.dayContext.startOfNextDayDiffMs,
      combinedOwnNotes(rt),
      currentNotesStorageInfo(rt),
      rt.powerPrefs.syncNotesOnDevice,
      effectiveYears,
      discoverDeviceKeys,
      refreshRemote,
    );
    rt.ownStoreDirty = false;
    rt.remoteStoreDirty = false;
  }
  await ensureBackupMetaLoaded(rt);
  return {
    config: rt.config,
    prefs: rt.prefs,
    powerPrefs: rt.powerPrefs,
    registeredHooks: { ...rt.registeredHooks },
    dayContext: rt.dayContext,
    store: rt.cachedMergedStore,
    backupStatus: buildLocalBackupStatus(rt, rt.cachedMergedStore),
  };
}
