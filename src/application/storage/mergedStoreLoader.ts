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
  SessionTuple,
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
import { decompressNotesMap, mergeTaskNotes, utf8ByteLength } from './compression';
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

interface CachedRemoteBundle {
  ownDeviceId: string;
  archiveYearsKey: string;
  includeNotes: boolean;
  remoteKeys: string[];
  remoteBlobs: DeviceBlob[];
  archiveResult: { archives: YearlyArchiveBlob[]; archiveInfo: ArchiveStorageInfo; archiveSig: string };
  remoteNotesResult: {
    notes: Record<string, string>;
    byDevice: Map<string, Record<string, string>>;
    notesSig: string;
  } | null;
  remoteSig: string;
  notesSig: string;
}

let lastRemoteBundle: CachedRemoteBundle | null = null;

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
  lastRemoteBundle = null;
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
        remoteArchiveCache.set(key, { fp, bytes: utf8ByteLength(raw), archive });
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
): Promise<{
  notes: Record<string, string>;
  byDevice: Map<string, Record<string, string>>;
  notesSig: string;
}> {
  const ownArchiveKey = `${STORAGE_KEYS.NOTES_KEY_PREFIX}${ownDeviceId}`;
  const ownRecentKey = `${STORAGE_KEYS.NOTES_RECENT_KEY_PREFIX}${ownDeviceId}`;
  const merged: Record<string, string> = {};
  const byDevice = new Map<string, Record<string, string>>();
  const sigParts: string[] = [];

  if (typeof backend.listSyncedDataKeys === 'function') {
    const readKey = async (
      key: string,
      deviceId: string,
      isRecent: boolean,
    ): Promise<{ deviceId: string; isRecent: boolean; notes: Record<string, string>; sig: string } | null> => {
      try {
        const raw = await backend.loadSyncedData(key);
        if (!raw) return null;
        const fp = hashString64(raw);
        const cached = remoteNotesCache.get(key);
        const parsed = cached && cached.fp === fp ? cached.notes : decompressNotesMap(raw);
        if (!cached || cached.fp !== fp) {
          remoteNotesCache.set(key, { fp, notes: parsed });
        }
        return { deviceId, isRecent, notes: parsed, sig: `${key}=${fp}` };
      } catch {
        return null;
      }
    };
    try {
      const [archiveKeys, recentKeys] = await Promise.all([
        backend.listSyncedDataKeys(STORAGE_KEYS.NOTES_KEY_PREFIX),
        backend.listSyncedDataKeys(STORAGE_KEYS.NOTES_RECENT_KEY_PREFIX),
      ]);
      const filteredArchive = archiveKeys.filter((k) => k !== ownArchiveKey && k.startsWith(STORAGE_KEYS.NOTES_KEY_PREFIX));
      const filteredRecent = recentKeys.filter((k) => k !== ownRecentKey && k.startsWith(STORAGE_KEYS.NOTES_RECENT_KEY_PREFIX));
      const entries = [
        ...filteredArchive.map((key) => ({
          key,
          deviceId: key.slice(STORAGE_KEYS.NOTES_KEY_PREFIX.length),
          isRecent: false,
        })),
        ...filteredRecent.map((key) => ({
          key,
          deviceId: key.slice(STORAGE_KEYS.NOTES_RECENT_KEY_PREFIX.length),
          isRecent: true,
        })),
      ].sort((a, b) => a.key.localeCompare(b.key));
      const validSet = new Set(entries.map((e) => e.key));
      for (const cachedKey of remoteNotesCache.keys()) {
        if (!validSet.has(cachedKey)) remoteNotesCache.delete(cachedKey);
      }
      const loaded = await Promise.all(entries.map((e) => readKey(e.key, e.deviceId, e.isRecent)));
      const archiveByDev = new Map<string, Record<string, string>>();
      const recentByDev = new Map<string, Record<string, string>>();
      for (const item of loaded) {
        if (!item) continue;
        sigParts.push(item.sig);
        const map = item.isRecent ? recentByDev : archiveByDev;
        map.set(item.deviceId, item.notes);
        for (const [id, text] of Object.entries(item.notes)) {
          if (!text) continue;
          const cur = merged[id];
          if (!cur || text.length > cur.length) merged[id] = text;
        }
      }
      const allDevIds = new Set([...archiveByDev.keys(), ...recentByDev.keys()]);
      for (const devId of allDevIds) {
        byDevice.set(devId, {
          ...(archiveByDev.get(devId) || {}),
          ...(recentByDev.get(devId) || {}),
        });
      }
    } catch {
      // Fallback to ownNotes only
    }
  }
  return { notes: merged, byDevice, notesSig: sigParts.join(';') };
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
  refreshRemote = true,
): Promise<MergedStoreData> {
  const targetYears: Set<string> | 'all' = archiveYears === 'all' ? 'all' : new Set(archiveYears);
  const archiveYearsKey =
    archiveYears === 'all' ? 'all' : Array.from(targetYears).sort().join(',');

  let remoteBlobs: DeviceBlob[];
  let archiveResult: { archives: YearlyArchiveBlob[]; archiveInfo: ArchiveStorageInfo; archiveSig: string };
  let remoteNotesResult: {
    notes: Record<string, string>;
    byDevice: Map<string, Record<string, string>>;
    notesSig: string;
  } | null;
  let remoteSig: string;
  let notesSig: string;

  if (
    !refreshRemote &&
    lastRemoteBundle &&
    lastRemoteBundle.ownDeviceId === ownDeviceId &&
    lastRemoteBundle.archiveYearsKey === archiveYearsKey &&
    lastRemoteBundle.includeNotes === includeNotes
  ) {
    remoteBlobs = lastRemoteBundle.remoteBlobs;
    archiveResult = lastRemoteBundle.archiveResult;
    remoteNotesResult = lastRemoteBundle.remoteNotesResult;
    remoteSig = lastRemoteBundle.remoteSig;
    notesSig = lastRemoteBundle.notesSig;
  } else {
    const [keys, loadedArchiveResult] = await Promise.all([
      discoverKeys(backend, ownDeviceId),
      loadYearlyArchives(backend, targetYears),
    ]);
    archiveResult = loadedArchiveResult;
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
    remoteBlobs = [];
    for (let i = 0; i < loadedBlobs.length; i++) {
      const item = loadedBlobs[i];
      if (!item) continue;
      remoteSigParts.push(item.sig);
      remoteBlobs.push(item.blob);
    }
    remoteBlobs.sort((a, b) => (a.updatedAt || 0) - (b.updatedAt || 0));

    remoteNotesResult = includeNotes
      ? await loadRemoteNotesWithSig(backend, ownDeviceId)
      : null;
    notesSig = remoteNotesResult ? remoteNotesResult.notesSig : '';
    remoteSig = `${remoteKeys.join(',')}|${remoteSigParts.join(';')}|${archiveResult.archiveSig}`;

    lastRemoteBundle = {
      ownDeviceId,
      archiveYearsKey,
      includeNotes,
      remoteKeys,
      remoteBlobs,
      archiveResult,
      remoteNotesResult,
      remoteSig,
      notesSig,
    };
  }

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

  const blobs: DeviceBlob[] = [...remoteBlobs, ownBlob].sort(
    (a, b) => (a.updatedAt || 0) - (b.updatedAt || 0),
  );

  const deletedSessionSet = new Set<string>();
  const deletedStartSecs = new Set<number>();
  for (const b of blobs) {
    const del = b.deletedSessionKeys;
    if (!del) continue;
    for (let i = 0; i < del.length; i++) {
      const k = del[i];
      deletedSessionSet.add(k);
      const colon = k.indexOf(':');
      if (colon > 0) {
        const sec = Number(k.slice(0, colon));
        if (Number.isFinite(sec)) deletedStartSecs.add(sec);
      }
    }
  }
  const filterSessions = (list: SessionTuple[]): SessionTuple[] => {
    if (deletedSessionSet.size === 0) return list;
    return list.filter((s) => !deletedStartSecs.has(s[0]) || !deletedSessionSet.has(sessionKey(s)));
  };
  const filteredByBlob = blobs.map((b) => filterSessions(b.sessions));
  const filteredByArchive = archiveResult.archives.map((a) => filterSessions(a.sessions));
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
  const habitEditUpdatedAt: Record<string, Record<string, number>> = {};
  const taskTitles: Record<string, string> = {};
  const projectTitles: Record<string, string> = {};
  const taskParents: Record<string, string> = {};
  const taskTags: Record<string, string[]> = {};
  const tagTitles: Record<string, string> = {};
  const taskRepeatCfgIds: Record<string, string> = {};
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
    if (a.taskRepeatCfgIds) Object.assign(taskRepeatCfgIds, a.taskRepeatCfgIds);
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
    habits = mergeHabits(
      habits,
      b.habits || {},
      deletedSet,
      habitEditUpdatedAt,
      b.habitEditUpdatedAt,
      habitEditUpdatedAt,
    ).merged;
    Object.assign(taskTitles, b.taskTitles);
    Object.assign(projectTitles, b.projectTitles);
    if (b.taskParents) Object.assign(taskParents, b.taskParents);
    mergeTaskTagsMap(taskTags, b.taskTags);
    if (b.tagTitles) Object.assign(tagTitles, b.tagTitles);
    if (b.taskRepeatCfgIds) Object.assign(taskRepeatCfgIds, b.taskRepeatCfgIds);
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

  for (let i = 0; i < deviceBuckets.length; i++) {
    deviceBuckets[i].sessions = deduplicateSessions([deviceBuckets[i].sessions]);
  }

  const summaries = mergeMonthlySummaryMaps(summaryMaps);
  const completions = mergeCompletionTupleLists(completionLists);
  const reschedules = mergeRescheduleTupleLists(rescheduleLists);
  const recurringEvents = mergeRecurringEventTupleLists(recurringEventLists);

  let taskNotes: Record<string, string> = {};
  const mergedNoteUpdatedAt: Record<string, number> = {};
  if (includeNotes) {
    // 1. Cold yearly archive notes (lowest precedence, untimestamped)
    for (let i = 0; i < archiveResult.archives.length; i++) {
      const aNotes = archiveResult.archives[i].taskNotes;
      if (aNotes) taskNotes = mergeTaskNotes(taskNotes, aNotes).merged;
    }
    // 2. Per-device notes merged with LWW noteUpdatedAt in blob updatedAt order
    const seenNoteDevices = new Set<string>();
    for (let i = 0; i < blobs.length; i++) {
      const b = blobs[i];
      seenNoteDevices.add(b.deviceId);
      const bNotes =
        b.deviceId === ownDeviceId ? ownNotes : remoteNotesResult?.byDevice.get(b.deviceId);
      const bTs = b.noteUpdatedAt;
      if (!bNotes && !bTs) continue;
      const incoming: Record<string, string> = bNotes ? { ...bNotes } : {};
      if (bTs) {
        for (const id of Object.keys(bTs)) {
          if (!(id in incoming)) incoming[id] = '';
        }
      }
      taskNotes = mergeTaskNotes(
        taskNotes,
        incoming,
        mergedNoteUpdatedAt,
        bTs,
        mergedNoteUpdatedAt,
      ).merged;
    }
    // 3. Orphan remote note keys whose device blob is absent
    if (remoteNotesResult) {
      for (const [devId, orphanNotes] of remoteNotesResult.byDevice.entries()) {
        if (seenNoteDevices.has(devId)) continue;
        taskNotes = mergeTaskNotes(
          taskNotes,
          orphanNotes,
          mergedNoteUpdatedAt,
          undefined,
          mergedNoteUpdatedAt,
        ).merged;
      }
    }
  } else {
    taskNotes = ownNotes;
  }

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
    taskRepeatCfgIds,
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
    ...(includeNotes && Object.keys(mergedNoteUpdatedAt).length > 0
      ? { noteUpdatedAt: mergedNoteUpdatedAt }
      : {}),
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
