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
  invalidateMergedStore,
  notesRollupMetaKey,
  ownNotesArchiveKey,
  ownNotesRecentKey,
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

export function enqueuePersistRecentNotes(rt: HostRuntime): Promise<void> {
  if (!rt.deviceId) return Promise.resolve();
  const payload = serializeNotesPlain(rt.ownRecentNotes);
  if (payload === rt.lastPersistedRecentPayload) return Promise.resolve();
  invalidateMergedStore(rt);
  const key = ownNotesRecentKey(rt);
  rt.saveQueue = rt.saveQueue
    .then(() => rt.api.persistDataSynced(payload, key))
    .then(() => {
      rt.lastPersistedRecentPayload = payload;
    })
    .catch((err) => rt.logger.warn('recent notes persist failed:', err));
  return rt.saveQueue;
}

export function enqueuePersistArchiveNotes(rt: HostRuntime): Promise<void> {
  if (!rt.deviceId) return Promise.resolve();
  const payload = compressNotesMap(rt.ownArchiveNotes);
  if (payload === rt.lastPersistedArchivePayload) return Promise.resolve();
  invalidateMergedStore(rt);
  const key = ownNotesArchiveKey(rt);
  rt.saveQueue = rt.saveQueue
    .then(() => rt.api.persistDataSynced(payload, key))
    .then(() => {
      rt.lastPersistedArchivePayload = payload;
    })
    .catch((err) => rt.logger.warn('archive notes persist failed:', err));
  return rt.saveQueue;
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
  await Promise.all([enqueuePersistRecentNotes(rt), enqueuePersistArchiveNotes(rt)]);
  rt.lastNotesRollupDay = today;
  await writeLocalMeta(rt.api, notesRollupMetaKey(rt), today);
  return true;
}

export async function syncNotesAndParentsSnapshot(
  rt: HostRuntime,
  prefetchedTasks?: TaskSnapshot,
  prefetchedArchived?: TaskSnapshot,
  syncNotes = true,
): Promise<{ blobChanged: boolean; notesChanged: boolean }> {
  try {
    if (syncNotes) await ensureNotesLoaded(rt);
    const [tasks, archived] =
      prefetchedTasks && prefetchedArchived
        ? [prefetchedTasks, prefetchedArchived]
        : await Promise.all([
            rt.api.getTasks().catch(() => []),
            rt.api.getArchivedTasks().catch(() => []),
          ]);
    const allTasks = [...archived, ...tasks];
    const taskById = new Map(allTasks.map((t) => [t.id, t]));
    const usedIds = collectUsedTaskIds(rt.ownBlob);
    let blobChanged = false;
    let notesChanged = false;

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
      if (syncNotes) {
        const note = (t as { notes?: string }).notes;
        if (typeof note === 'string' && note.length > 0) {
          incomingNotes[t.id] = note;
        }
      }
    }

    if (syncNotes) {
      for (const [id, text] of Object.entries(incomingNotes)) {
        const currentText = rt.ownRecentNotes[id] ?? rt.ownArchiveNotes[id];
        if (currentText !== text) {
          rt.ownRecentNotes[id] = text;
          notesChanged = true;
        }
      }
    }

    if (blobChanged) rt.ownBlob.updatedAt = Date.now();
    return { blobChanged, notesChanged };
  } catch {
    return { blobChanged: false, notesChanged: false };
  }
}
