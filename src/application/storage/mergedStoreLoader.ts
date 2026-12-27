import {
  ArchiveStorageInfo,
  CompletionTuple,
  DeviceBlob,
  DeviceSessionBucket,
  HabitRecord,
  MergedStoreData,
  MonthlySummary,
  NotesStorageInfo,
  PendingRecurringEntry,
  PluginConfig,
  RecurringEventTuple,
  RescheduleTuple,
  STORAGE_KEYS,
  YearlyArchiveBlob,
} from '../../domain/types';
import type {
  DeviceStoragePort,
  KeyDiscoveryPort,
  SyncedStoragePort,
} from '../../domain/interfaces';
import { parseDeviceBlob, sessionKey } from '../../domain/config';
import { hashString64 } from '../../domain/hash';
import { formatMonthKey, subtractMonths } from '../../domain/time';
import { deduplicateSessions, mergeMonthlySummaryMaps, monthCutoffUpperBoundSec } from './retentionService';
import { findSortedRangeBounds } from '../analytics/indexing';
import { parseArchiveKey, parseYearlyArchive } from './yearlyArchive';
import { mergeHabits } from './habitStore';
import {
  mergeCompletionTupleLists,
  mergeDailyGoalsMap,
  mergePendingRecurringMap,
  mergePlanSnapshotsMap,
  mergeRecurringEventTupleLists,
  mergeRescheduleTupleLists,
  mergeTaskTagsMap,
} from './mergeHelpers';
import { decompressNotesMap, mergeTaskNotes } from './compression';
import {
  MergedMemoEntry,
  captureOwnBlobSnapshot,
  matchesMergedMemo,
} from './mergedStoreMemo';

function appendSessionsSorted(target: MergedStoreData['sessions'], items: MergedStoreData['sessions']): void {
  if (items.length === 0) return;
  const needSort =
    target.length > 0 && target[target.length - 1][0] > items[0][0];
  for (let i = 0; i < items.length; i++) target.push(items[i]);
  if (needSort) target.sort((a, b) => a[0] - b[0]);
}

let lastMergedMemo: MergedMemoEntry | null = null;

export type DeviceKeyDiscoverer = (
  backend: SyncedStoragePort & KeyDiscoveryPort,
  ownDeviceId: string,
) => Promise<string[]>;

const remoteBlobCache = new Map<string, { fp: string; blob: DeviceBlob }>();
const remoteNotesCache = new Map<string, { fp: string; notes: Record<string, string> }>();
const remoteArchiveCache = new Map<string, { fp: string; bytes: number; archive: YearlyArchiveBlob }>();

export function clearStorageMemoCaches(): void {
  remoteBlobCache.clear();
  remoteNotesCache.clear();
  remoteArchiveCache.clear();
  lastMergedMemo = null;
}

export async function discoverArchiveKeys(backend: KeyDiscoveryPort): Promise<string[]> {
  if (typeof backend.listSyncedDataKeys !== 'function') return [];
  try {
    const keys = await backend.listSyncedDataKeys(STORAGE_KEYS.ARCHIVE_KEY_PREFIX);
    return Array.isArray(keys) ? keys.filter((k) => parseArchiveKey(k) !== null).sort() : [];
  } catch {
    return [];
  }
}

async function defaultDiscoverDeviceKeys(
  backend: SyncedStoragePort & KeyDiscoveryPort,
  ownDeviceId: string,
): Promise<string[]> {
  const ownKey = `${STORAGE_KEYS.DEVICE_KEY_PREFIX}${ownDeviceId}`;
  const keySet = new Set<string>([ownKey]);
  if (typeof backend.listSyncedDataKeys === 'function') {
    try {
      const keys = await backend.listSyncedDataKeys(STORAGE_KEYS.DEVICE_KEY_PREFIX);
      for (const k of keys) {
        if (k.startsWith(STORAGE_KEYS.DEVICE_KEY_PREFIX)) keySet.add(k);
      }
    } catch {
      // Keep ownKey at minimum
    }
  }
  return Array.from(keySet).sort();
}

export async function loadYearlyArchives(
  backend: SyncedStoragePort & KeyDiscoveryPort,
  targetYears: Set<string> | 'all',
): Promise<{ archives: YearlyArchiveBlob[]; archiveInfo: ArchiveStorageInfo; archiveSig: string }> {
  const allKeys = await discoverArchiveKeys(backend);
  const validSet = new Set(allKeys);
  for (const cachedKey of remoteArchiveCache.keys()) {
    if (!validSet.has(cachedKey)) remoteArchiveCache.delete(cachedKey);
  }

  const yearSet = new Set<string>();
  const toLoad: Array<{ key: string; deviceId: string; year: string }> = [];
  for (const key of allKeys) {
    const parsed = parseArchiveKey(key);
    if (!parsed) continue;
    yearSet.add(parsed.year);
    if (targetYears === 'all' || targetYears.has(parsed.year)) {
      toLoad.push({ key, deviceId: parsed.deviceId, year: parsed.year });
    }
  }

  const loaded = await Promise.all(
    toLoad.map(async ({ key, deviceId, year }): Promise<{ archive: YearlyArchiveBlob; sig: string } | null> => {
      try {
        const raw = await backend.loadSyncedData(key);
        if (!raw) return null;
        const fp = hashString64(raw);
        const cached = remoteArchiveCache.get(key);
        if (cached && cached.fp === fp) return { archive: cached.archive, sig: `${key}=${fp}` };
        const archive = parseYearlyArchive(raw, deviceId, year);
        remoteArchiveCache.set(key, { fp, bytes: raw.length, archive });
        return { archive, sig: `${key}=${fp}` };
      } catch {
        return null;
      }
    }),
  );

  const archives: YearlyArchiveBlob[] = [];
  const sigParts: string[] = [];
  for (let i = 0; i < loaded.length; i++) {
    const item = loaded[i];
    if (!item) continue;
    archives.push(item.archive);
    sigParts.push(item.sig);
  }
  const loadedYears = Array.from(new Set(archives.map((a) => a.year))).sort();
  let totalCompressedBytes = 0;
  for (const entry of remoteArchiveCache.values()) totalCompressedBytes += entry.bytes;

  return {
    archives,
    archiveSig: `${allKeys.join(',')}|${sigParts.join(';')}`,
    archiveInfo: {
      years: Array.from(yearSet).sort(),
      loadedYears,
      archiveKeyCount: allKeys.length,
      totalCompressedBytes,
    },
  };
}

async function loadRemoteNotesWithSig(
  backend: SyncedStoragePort & KeyDiscoveryPort,
  ownDeviceId: string,
): Promise<{ notes: Record<string, string>; notesSig: string }> {
  const ownArchiveKey = `${STORAGE_KEYS.NOTES_KEY_PREFIX}${ownDeviceId}`;
  const ownRecentKey = `${STORAGE_KEYS.NOTES_RECENT_KEY_PREFIX}${ownDeviceId}`;
  const merged: Record<string, string> = {};
  const sigParts: string[] = [];

  if (typeof backend.listSyncedDataKeys === 'function') {
    const readKey = async (key: string): Promise<{ notes: Record<string, string>; sig: string } | null> => {
      try {
        const raw = await backend.loadSyncedData(key);
        if (!raw) return null;
        const fp = hashString64(raw);
        const cached = remoteNotesCache.get(key);
        const parsed = cached && cached.fp === fp ? cached.notes : decompressNotesMap(raw);
        if (!cached || cached.fp !== fp) {
          remoteNotesCache.set(key, { fp, notes: parsed });
        }
        return { notes: parsed, sig: `${key}=${fp}` };
      } catch {
        return null;
      }
    };
    try {
      const [archiveKeys, recentKeys] = await Promise.all([
        backend.listSyncedDataKeys(STORAGE_KEYS.NOTES_KEY_PREFIX),
        backend.listSyncedDataKeys(STORAGE_KEYS.NOTES_RECENT_KEY_PREFIX),
      ]);
      const uniqueKeys = Array.from(
        new Set([...archiveKeys, ...recentKeys].filter((k) => k !== ownArchiveKey && k !== ownRecentKey)),
      ).sort();
      const validSet = new Set(uniqueKeys);
      for (const cachedKey of remoteNotesCache.keys()) {
        if (!validSet.has(cachedKey)) remoteNotesCache.delete(cachedKey);
      }
      const loaded = await Promise.all(uniqueKeys.map(readKey));
      for (const item of loaded) {
        if (!item) continue;
        sigParts.push(item.sig);
        for (const [id, text] of Object.entries(item.notes)) {
          if (!text) continue;
          const cur = merged[id];
          if (!cur || text.length > cur.length) merged[id] = text;
        }
      }
    } catch {
      // Fallback to ownNotes only
    }
  }
  return { notes: merged, notesSig: sigParts.join(';') };
}

export async function loadMergedNotes(
  backend: SyncedStoragePort & KeyDiscoveryPort,
  ownDeviceId: string,
  ownNotes: Record<string, string>,
): Promise<Record<string, string>> {
  const { notes } = await loadRemoteNotesWithSig(backend, ownDeviceId);
  return mergeTaskNotes(notes, ownNotes).merged;
}

export async function loadMergedStore(
  backend: DeviceStoragePort,
  ownDeviceId: string,
  ownBlob: DeviceBlob,
  config: PluginConfig,
  nowMs: number,
  startOfNextDayDiffMs = 0,
  ownNotes: Record<string, string> = {},
  notesStorage?: NotesStorageInfo,
  includeNotes = true,
  archiveYears: string[] | 'all' = [],
  discoverKeys: DeviceKeyDiscoverer = defaultDiscoverDeviceKeys,
): Promise<MergedStoreData> {
  const targetYears: Set<string> | 'all' = archiveYears === 'all' ? 'all' : new Set(archiveYears);
  const [keys, archiveResult] = await Promise.all([
    discoverKeys(backend, ownDeviceId),
    loadYearlyArchives(backend, targetYears),
  ]);
  const ownKey = `${STORAGE_KEYS.DEVICE_KEY_PREFIX}${ownDeviceId}`;

  const remoteKeys = keys.filter((k) => k !== ownKey);
  const remoteKeySet = new Set(remoteKeys);
  for (const cachedKey of remoteBlobCache.keys()) {
    if (!remoteKeySet.has(cachedKey)) remoteBlobCache.delete(cachedKey);
  }
  const loadedBlobs = await Promise.all(
    remoteKeys.map(async (key): Promise<{ blob: DeviceBlob; sig: string } | null> => {
      try {
        const raw = await backend.loadSyncedData(key);
        if (raw === null) return null;
        const fp = hashString64(raw);
        const cached = remoteBlobCache.get(key);
        const parsed =
          cached && cached.fp === fp
            ? cached.blob
            : parseDeviceBlob(raw, key.slice(STORAGE_KEYS.DEVICE_KEY_PREFIX.length));
        if (!cached || cached.fp !== fp) {
          remoteBlobCache.set(key, { fp, blob: parsed });
        }
        return { blob: parsed, sig: `${key}=${fp}` };
      } catch {
        return null;
      }
    }),
  );
  const remoteSigParts: string[] = [];
  const remoteBlobs: DeviceBlob[] = [];
  for (let i = 0; i < loadedBlobs.length; i++) {
    const item = loadedBlobs[i];
    if (!item) continue;
    remoteSigParts.push(item.sig);
    remoteBlobs.push(item.blob);
  }
  remoteBlobs.sort((a, b) => (a.updatedAt || 0) - (b.updatedAt || 0));

  const remoteNotesResult = includeNotes
    ? await loadRemoteNotesWithSig(backend, ownDeviceId)
    : null;
  const notesSig = remoteNotesResult ? remoteNotesResult.notesSig : '';
  const archiveYearsKey =
    archiveYears === 'all' ? 'all' : Array.from(targetYears).sort().join(',');
  const remoteSig = `${remoteKeys.join(',')}|${remoteSigParts.join(';')}|${archiveResult.archiveSig}`;
  const currentMonth = formatMonthKey(nowMs, startOfNextDayDiffMs);
  const soonCutoff = subtractMonths(currentMonth, Math.max(0, config.retentionMonths - 1));
  const ownSnap = captureOwnBlobSnapshot(ownBlob, ownNotes);

  if (
    matchesMergedMemo(
      lastMergedMemo,
      ownSnap,
      remoteSig,
      archiveYearsKey,
      includeNotes,
      notesSig,
      ownDeviceId,
      config.retentionMonths,
      soonCutoff,
      startOfNextDayDiffMs,
    )
  ) {
    return {
      ...lastMergedMemo.result,
      ownDeviceLabel: ownBlob.deviceLabel || '',
      notesStorage,
      archiveInfo: archiveResult.archiveInfo,
      activeSession: ownBlob.activeSession ?? null,
    };
  }

  const blobs: DeviceBlob[] = [...remoteBlobs, ownBlob];

  const deletedSessionSet = new Set<string>();
  for (const b of blobs) {
    for (const k of b.deletedSessionKeys || []) deletedSessionSet.add(k);
  }
  const filteredByBlob = blobs.map((b) =>
    deletedSessionSet.size === 0 ? b.sessions : b.sessions.filter((s) => !deletedSessionSet.has(sessionKey(s))),
  );
  const filteredByArchive = archiveResult.archives.map((a) =>
    deletedSessionSet.size === 0 ? a.sessions : a.sessions.filter((s) => !deletedSessionSet.has(sessionKey(s))),
  );
  const hotSessions = deduplicateSessions(filteredByBlob);
  const sessions =
    archiveResult.archives.length === 0
      ? hotSessions
      : deduplicateSessions([...filteredByArchive, hotSessions]);
  const deletedSet = new Set<string>();
  for (const b of blobs) {
    for (const id of b.deletedHabitIds || []) deletedSet.add(id);
  }

  const summaryMaps: Array<Record<string, MonthlySummary>> = [];
  const summariesByDevice: Record<string, Record<string, MonthlySummary>> = {};
  let habits: Record<string, HabitRecord> = {};
  const taskTitles: Record<string, string> = {};
  const projectTitles: Record<string, string> = {};
  const taskParents: Record<string, string> = {};
  const taskTags: Record<string, string[]> = {};
  const tagTitles: Record<string, string> = {};
  const dailyGoals: Record<string, number> = {};
  const recurringTitles: Record<string, string> = {};
  const pendingRecurring: Record<string, PendingRecurringEntry> = {};
  const planSnapshots: Record<string, string[]> = {};
  const completionLists: Array<ReadonlyArray<CompletionTuple> | undefined> = [];
  const rescheduleLists: Array<ReadonlyArray<RescheduleTuple> | undefined> = [];
  const recurringEventLists: Array<ReadonlyArray<RecurringEventTuple> | undefined> = [];
  const deviceBuckets: DeviceSessionBucket[] = [];
  const bucketMap = new Map<string, DeviceSessionBucket>();

  // Apply cold yearly archives first so newer hot device blobs take precedence on metadata
  for (let i = 0; i < archiveResult.archives.length; i++) {
    const a = archiveResult.archives[i];
    Object.assign(taskTitles, a.taskTitles);
    Object.assign(projectTitles, a.projectTitles);
    Object.assign(taskParents, a.taskParents);
    mergeTaskTagsMap(taskTags, a.taskTags);
    Object.assign(tagTitles, a.tagTitles);
    mergeDailyGoalsMap(dailyGoals, a.dailyGoals);
    Object.assign(recurringTitles, a.recurringTitles);
    mergePlanSnapshotsMap(planSnapshots, a.planSnapshots);
    completionLists.push(a.completions);
    rescheduleLists.push(a.reschedules);
    recurringEventLists.push(a.recurringEvents);
    if (filteredByArchive[i].length > 0) {
      let bucket = bucketMap.get(a.deviceId);
      if (!bucket) {
        bucket = { deviceId: a.deviceId, label: a.deviceId.slice(0, 8), sessions: [] };
        bucketMap.set(a.deviceId, bucket);
        deviceBuckets.push(bucket);
      }
      appendSessionsSorted(bucket.sessions, filteredByArchive[i]);
    }
  }

  for (let i = 0; i < blobs.length; i++) {
    const b = blobs[i];
    summaryMaps.push(b.summaries);
    summariesByDevice[b.deviceId] = b.summaries;
    habits = mergeHabits(habits, b.habits || {}, deletedSet).merged;
    Object.assign(taskTitles, b.taskTitles);
    Object.assign(projectTitles, b.projectTitles);
    if (b.taskParents) Object.assign(taskParents, b.taskParents);
    mergeTaskTagsMap(taskTags, b.taskTags);
    if (b.tagTitles) Object.assign(tagTitles, b.tagTitles);
    mergeDailyGoalsMap(dailyGoals, b.dailyGoals);
    if (b.recurringTitles) Object.assign(recurringTitles, b.recurringTitles);
    mergePendingRecurringMap(pendingRecurring, b.pendingRecurring);
    mergePlanSnapshotsMap(planSnapshots, b.planSnapshots);
    completionLists.push(b.completions);
    rescheduleLists.push(b.reschedules);
    recurringEventLists.push(b.recurringEvents);
    const label = b.deviceLabel && b.deviceLabel.trim() ? b.deviceLabel.trim() : b.deviceId.slice(0, 8);
    let bucket = bucketMap.get(b.deviceId);
    if (!bucket) {
      bucket = { deviceId: b.deviceId, label, sessions: [] };
      bucketMap.set(b.deviceId, bucket);
      deviceBuckets.push(bucket);
    } else {
      bucket.label = label;
    }
    appendSessionsSorted(bucket.sessions, filteredByBlob[i]);
  }

  const summaries = mergeMonthlySummaryMaps(summaryMaps);
  const completions = mergeCompletionTupleLists(completionLists);
  const reschedules = mergeRescheduleTupleLists(rescheduleLists);
  const recurringEvents = mergeRecurringEventTupleLists(recurringEventLists);

  const taskNotes = remoteNotesResult
    ? mergeTaskNotes(remoteNotesResult.notes, ownNotes).merged
    : ownNotes;

  const soonUpperSec = monthCutoffUpperBoundSec(soonCutoff, startOfNextDayDiffMs);
  const oldestSessionMonth =
    hotSessions.length > 0 ? formatMonthKey(hotSessions[0][0] * 1000, startOfNextDayDiffMs) : null;
  const rollupBounds = findSortedRangeBounds(hotSessions, -Infinity, soonUpperSec);
  const scanEnd = rollupBounds ? rollupBounds[1] : hotSessions.length;
  let pendingRollupCount = 0;

  for (let i = 0; i < scanEnd; i++) {
    const m = formatMonthKey(hotSessions[i][0] * 1000, startOfNextDayDiffMs);
    if (m <= soonCutoff) pendingRollupCount += 1;
  }

  const result: MergedStoreData = {
    sessions,
    summaries,
    summariesByDevice,
    taskTitles,
    projectTitles,
    taskParents,
    taskTags,
    tagTitles,
    dailyGoals,
    completions,
    reschedules,
    recurringEvents,
    recurringTitles,
    pendingRecurring,
    planSnapshots,
    deviceBuckets,
    ownDeviceId,
    ownDeviceLabel: ownBlob.deviceLabel || '',
    taskNotes,
    notesStorage,
    archiveInfo: archiveResult.archiveInfo,
    habits,
    deletedHabitIds: Array.from(deletedSet).sort(),
    deletedSessionKeys: Array.from(deletedSessionSet).sort(),
    activeSession: ownBlob.activeSession ?? null,
    deviceCount: blobs.length,
    pendingRollupCount,
    oldestSessionMonth,
  };

  lastMergedMemo = {
    ...ownSnap,
    remoteSig,
    archiveYearsKey,
    includeNotes,
    notesSig,
    retentionMonths: config.retentionMonths,
    soonCutoff,
    diffMs: startOfNextDayDiffMs,
    ownDeviceId,
    result,
  };

  return result;
}
