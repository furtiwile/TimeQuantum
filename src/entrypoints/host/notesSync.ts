import type { PluginAPI as PluginAPIType } from '@super-productivity/plugin-api';
import {
  compressNotesMap,
  decompressNotesMap,
  partitionNotesByAge,
  pruneTaskNotes,
  serializeNotesPlain,
} from '../../application/storage/compression';
import { collectUsedTaskIds } from '../../application/storage/retentionService';
import { readLocalMeta, writeLocalMeta } from '../../infrastructure/syncedStorage';
import {
  combinedOwnNotes,
  HostRuntime,
  invalidateOwnNotesCache,
  invalidateOwnStore,
  notesRollupMetaKey,
  ownNotesArchiveKey,
  ownNotesRecentKey,
  runSelfPersist,
} from './hostState';

export type TaskSnapshot = Awaited<ReturnType<PluginAPIType['getTasks']>>;

export async function ensureNotesLoaded(rt: HostRuntime): Promise<void> {
  if (rt.notesLoaded || !rt.deviceId) return;
  if (rt.notesLoadPromise) return rt.notesLoadPromise;
  const load = (async () => {
    const [rawArchiveNotes, rawRecentNotes, storedRollupDay] = await Promise.all([
      rt.api.loadSyncedData(ownNotesArchiveKey(rt)),
      rt.api.loadSyncedData(ownNotesRecentKey(rt)),
      readLocalMeta(rt.api, notesRollupMetaKey(rt)),
    ]);
    rt.ownArchiveNotes = decompressNotesMap(rawArchiveNotes);
    rt.ownRecentNotes = decompressNotesMap(rawRecentNotes);
    invalidateOwnNotesCache(rt);
    rt.lastPersistedArchivePayload = rawArchiveNotes || '';
    rt.lastPersistedRecentPayload = rawRecentNotes || '';
    rt.lastNotesRollupDay = storedRollupDay;
    rt.notesLoaded = true;
  })();
  rt.notesLoadPromise = load;
  return load.finally(() => {
    if (rt.notesLoadPromise === load) rt.notesLoadPromise = null;
  });
}

export function enqueuePersistRecentNotes(rt: HostRuntime): Promise<boolean> {
  if (!rt.deviceId) return Promise.resolve(true);
  const payload = serializeNotesPlain(rt.ownRecentNotes);
  if (payload === rt.lastPersistedRecentPayload) return Promise.resolve(true);
  invalidateOwnStore(rt);
  const key = ownNotesRecentKey(rt);
  return new Promise<boolean>((resolve) => {
    let ok = true;
    rt.saveQueue = rt.saveQueue
      .then(() => runSelfPersist(rt, () => rt.api.persistDataSynced(payload, key)))
      .then(() => {
        rt.lastPersistedRecentPayload = payload;
      })
      .catch((err) => {
        ok = false;
        rt.logger.warn('recent notes persist failed:', err);
      })
      .finally(() => resolve(ok));
  });
}

export function enqueuePersistArchiveNotes(rt: HostRuntime): Promise<boolean> {
  if (!rt.deviceId) return Promise.resolve(true);
  const payload = compressNotesMap(rt.ownArchiveNotes);
  if (payload === rt.lastPersistedArchivePayload) return Promise.resolve(true);
  invalidateOwnStore(rt);
  const key = ownNotesArchiveKey(rt);
  return new Promise<boolean>((resolve) => {
    let ok = true;
    rt.saveQueue = rt.saveQueue
      .then(() => runSelfPersist(rt, () => rt.api.persistDataSynced(payload, key)))
      .then(() => {
        rt.lastPersistedArchivePayload = payload;
      })
      .catch((err) => {
        ok = false;
        rt.logger.warn('archive notes persist failed:', err);
      })
      .finally(() => resolve(ok));
  });
}

export async function runNotesRollup(rt: HostRuntime, force = false): Promise<boolean> {
  if (!rt.deviceId) return false;
  await ensureNotesLoaded(rt);
  const today = rt.dayContext.todayStr;
  if (!force && rt.lastNotesRollupDay === today) return false;

  const combined = combinedOwnNotes(rt);
  const pruned = pruneTaskNotes(combined, collectUsedTaskIds(rt.ownBlob));
  const partitioned = partitionNotesByAge(
    pruned.pruned,
    rt.ownBlob.sessions,
    rt.prefs.notesCompressionMode,
    rt.prefs.notesCompressionDays,
    Math.floor(Date.now() / 1000),
  );
  rt.ownRecentNotes = partitioned.recent;
  rt.ownArchiveNotes = partitioned.archive;
  invalidateOwnNotesCache(rt);
  const [recentOk, archiveOk] = await Promise.all([
    enqueuePersistRecentNotes(rt),
    enqueuePersistArchiveNotes(rt),
  ]);
  if (!recentOk || !archiveOk) return false;
  rt.lastNotesRollupDay = today;
  await writeLocalMeta(rt.api, notesRollupMetaKey(rt), today);
  return true;
}

export async function syncNotesAndParentsSnapshot(
  rt: HostRuntime,
  prefetchedTasks?: TaskSnapshot,
  prefetchedArchived?: TaskSnapshot,
  syncNotes = true,
  prefetchedAllTasks?: TaskSnapshot,
  prefetchedUsedIds?: ReadonlySet<string>,
): Promise<{ blobChanged: boolean; notesChanged: boolean; archiveNotesChanged: boolean }> {
  try {
    if (syncNotes) await ensureNotesLoaded(rt);
    let allTasks: TaskSnapshot;
    if (prefetchedAllTasks) {
      allTasks = prefetchedAllTasks;
    } else if (prefetchedTasks && prefetchedArchived) {
      allTasks = [...prefetchedArchived, ...prefetchedTasks];
    } else {
      const [tasks, archived] = await Promise.all([
        rt.api.getTasks().catch(() => [] as TaskSnapshot),
        rt.api.getArchivedTasks().catch(() => [] as TaskSnapshot),
      ]);
      allTasks = [...archived, ...tasks];
    }
    const taskById = new Map(allTasks.map((t) => [t.id, t]));
    const usedIds = prefetchedUsedIds ?? collectUsedTaskIds(rt.ownBlob);
    const nowSec = Math.floor(Date.now() / 1000);
    let blobChanged = false;
    let notesChanged = false;
    let archiveNotesChanged = false;

    const incomingNotes: Record<string, string> = {};
    for (const t of allTasks) {
      if (!usedIds.has(t.id)) continue;
      if (t.parentId && rt.ownBlob.taskParents?.[t.id] !== t.parentId) {
        if (!rt.ownBlob.taskParents) rt.ownBlob.taskParents = {};
        rt.ownBlob.taskParents[t.id] = t.parentId;
        blobChanged = true;
      }
      if (t.parentId) {
        const parent = taskById.get(t.parentId);
        if (parent?.title && rt.ownBlob.taskTitles[t.parentId] !== parent.title) {
          rt.ownBlob.taskTitles[t.parentId] = parent.title;
          blobChanged = true;
        }
      }
      if (t.repeatCfgId && rt.ownBlob.taskRepeatCfgIds?.[t.id] !== t.repeatCfgId) {
        if (!rt.ownBlob.taskRepeatCfgIds) rt.ownBlob.taskRepeatCfgIds = {};
        rt.ownBlob.taskRepeatCfgIds[t.id] = t.repeatCfgId;
        blobChanged = true;
      }
      if (syncNotes) {
        const note = (t as { notes?: string }).notes;
        if (typeof note === 'string' && note.length > 0) {
          incomingNotes[t.id] = note;
        } else if (!t.id.startsWith('manual_')) {
          const hasRecent = t.id in rt.ownRecentNotes;
          const hasArchive = t.id in rt.ownArchiveNotes;
          if (hasRecent || hasArchive) {
            if (hasRecent) {
              delete rt.ownRecentNotes[t.id];
              notesChanged = true;
            }
            if (hasArchive) {
              delete rt.ownArchiveNotes[t.id];
              archiveNotesChanged = true;
            }
            if (!rt.ownBlob.noteUpdatedAt) rt.ownBlob.noteUpdatedAt = {};
            rt.ownBlob.noteUpdatedAt[t.id] = nowSec;
            blobChanged = true;
          }
        }
      }
    }

    if (syncNotes) {
      for (const [id, text] of Object.entries(incomingNotes)) {
        const currentText = rt.ownRecentNotes[id] ?? rt.ownArchiveNotes[id];
        if (currentText !== text) {
          rt.ownRecentNotes[id] = text;
          if (id in rt.ownArchiveNotes) {
            delete rt.ownArchiveNotes[id];
            archiveNotesChanged = true;
          }
          if (!rt.ownBlob.noteUpdatedAt) rt.ownBlob.noteUpdatedAt = {};
          rt.ownBlob.noteUpdatedAt[id] = nowSec;
          blobChanged = true;
          notesChanged = true;
        }
      }
      if (notesChanged || archiveNotesChanged) {
        invalidateOwnNotesCache(rt);
      }
    }

    if (blobChanged) rt.ownBlob.updatedAt = Date.now();
    return { blobChanged, notesChanged, archiveNotesChanged };
  } catch {
    return { blobChanged: false, notesChanged: false, archiveNotesChanged: false };
  }
}
