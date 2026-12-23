import {
  CompletionTuple,
  DeviceBlob,
  DeviceSessionBucket,
  HabitRecord,
  MergedStoreData,
  MonthlySummary,
  NotesStorageInfo,
  PendingRecurringEntry,
  PluginConfig,
  RECURRING_OUTCOME,
  RecurringEventTuple,
  RescheduleTuple,
  STORAGE_KEYS,
} from '../domain/types';
import type {
  DeviceStoragePort,
  KeyDiscoveryPort,
  SecretStorePort,
  SyncedStoragePort,
} from '../domain/interfaces';
import { parseDeviceBlob, sessionKey } from '../domain/config';
import { formatMonthKey, subtractMonths } from '../domain/time';
import { deduplicateSessions, mergeHabits, mergeMonthlySummaries } from '../application/retentionService';
import { decompressNotesMap, mergeTaskNotes } from '../application/compression';

function generateShortId(): string {
  const rand = Math.random().toString(36).slice(2, 10);
  const ts = Date.now().toString(36).slice(-4);
  return `d${ts}${rand}`;
}

export async function readLocalMeta(store: SecretStorePort, key: string): Promise<string | null> {
  if (typeof store.getSecret === 'function') {
    try {
      return await store.getSecret(key);
    } catch {
      // Fall through to localStorage
    }
  }
  try {
    return typeof globalThis.localStorage !== 'undefined' ? globalThis.localStorage.getItem(key) : null;
  } catch {
    return null;
  }
}

export async function writeLocalMeta(store: SecretStorePort, key: string, value: string): Promise<void> {
  if (typeof store.setSecret === 'function') {
    try {
      await store.setSecret(key, value);
      return;
    } catch {
      // Fall through to localStorage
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

export async function getOrCreateDeviceId(store: SecretStorePort): Promise<string> {
  const existing = await readLocalMeta(store, STORAGE_KEYS.DEVICE_SECRET_KEY);
  if (existing && /^[a-z0-9_-]{4,32}$/i.test(existing)) return existing;
  const created = generateShortId();
  await writeLocalMeta(store, STORAGE_KEYS.DEVICE_SECRET_KEY, created);
  return created;
}

export async function discoverDeviceKeys(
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
      return Array.from(keySet).sort();
    } catch {
      // Fall through to registry fallback
    }
  }

  try {
    const raw = await backend.loadSyncedData(STORAGE_KEYS.DEVICES_FALLBACK_KEY);
    const list: unknown = raw ? JSON.parse(raw) : [];
    const safeList = Array.isArray(list) ? list.filter((id): id is string => typeof id === 'string' && id.length > 0) : [];
    for (const id of safeList) keySet.add(`${STORAGE_KEYS.DEVICE_KEY_PREFIX}${id}`);
    if (!safeList.includes(ownDeviceId)) {
      const updated = Array.from(new Set([...safeList, ownDeviceId])).sort();
      await backend.persistDataSynced(JSON.stringify(updated), STORAGE_KEYS.DEVICES_FALLBACK_KEY);
    }
  } catch {
    // Keep ownKey at minimum
  }
  return Array.from(keySet).sort();
}

const remoteBlobCache = new Map<string, { raw: string; blob: DeviceBlob }>();
const remoteNotesCache = new Map<string, { raw: string; notes: Record<string, string> }>();

export function clearStorageMemoCaches(): void {
  remoteBlobCache.clear();
  remoteNotesCache.clear();
}

export async function loadMergedNotes(
  backend: SyncedStoragePort & KeyDiscoveryPort,
  ownDeviceId: string,
  ownNotes: Record<string, string>,
): Promise<Record<string, string>> {
  const ownArchiveKey = `${STORAGE_KEYS.NOTES_KEY_PREFIX}${ownDeviceId}`;
  const ownRecentKey = `${STORAGE_KEYS.NOTES_RECENT_KEY_PREFIX}${ownDeviceId}`;
  let merged: Record<string, string> = {};

  if (typeof backend.listSyncedDataKeys === 'function') {
    const readKey = async (key: string): Promise<void> => {
      try {
        const raw = await backend.loadSyncedData(key);
        if (!raw) return;
        const cached = remoteNotesCache.get(key);
        const parsed = cached && cached.raw === raw ? cached.notes : decompressNotesMap(raw);
        if (!cached || cached.raw !== raw) {
          remoteNotesCache.set(key, { raw, notes: parsed });
        }
        merged = mergeTaskNotes(merged, parsed).merged;
      } catch {
        // Key may vanish between listing and loading
      }
    };
    try {
      const archiveKeys = await backend.listSyncedDataKeys(STORAGE_KEYS.NOTES_KEY_PREFIX);
      for (const key of archiveKeys) {
        if (key === ownArchiveKey || !key.startsWith(STORAGE_KEYS.NOTES_KEY_PREFIX)) continue;
        await readKey(key);
      }
      const recentKeys = await backend.listSyncedDataKeys(STORAGE_KEYS.NOTES_RECENT_KEY_PREFIX);
      for (const key of recentKeys) {
        if (key === ownRecentKey || !key.startsWith(STORAGE_KEYS.NOTES_RECENT_KEY_PREFIX)) continue;
        await readKey(key);
      }
    } catch {
      // Fallback to ownNotes only
    }
  }
  return mergeTaskNotes(merged, ownNotes).merged;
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
): Promise<MergedStoreData> {
  const keys = await discoverDeviceKeys(backend, ownDeviceId);
  const ownKey = `${STORAGE_KEYS.DEVICE_KEY_PREFIX}${ownDeviceId}`;

  const blobs: DeviceBlob[] = [ownBlob];
  for (const key of keys) {
    if (key === ownKey) continue;
    try {
      const raw = await backend.loadSyncedData(key);
      if (raw !== null) {
        const cached = remoteBlobCache.get(key);
        const parsed =
          cached && cached.raw === raw
            ? cached.blob
            : parseDeviceBlob(raw, key.slice(STORAGE_KEYS.DEVICE_KEY_PREFIX.length));
        if (!cached || cached.raw !== raw) {
          remoteBlobCache.set(key, { raw, blob: parsed });
        }
        blobs.push(parsed);
      }
    } catch {
      // Key may vanish between listing and loading
    }
  }

  const deletedSessionSet = new Set<string>();
  for (const b of blobs) {
    for (const k of b.deletedSessionKeys || []) deletedSessionSet.add(k);
  }
  const sessions = deduplicateSessions(blobs.map((b) => b.sessions)).filter(
    (s) => !deletedSessionSet.has(sessionKey(s)),
  );
  const deletedSet = new Set<string>();
  for (const b of blobs) {
    for (const id of b.deletedHabitIds || []) deletedSet.add(id);
  }

  let summaries: Record<string, MonthlySummary> = {};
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
  const completionMap = new Map<string, CompletionTuple>();
  const rescheduleMap = new Map<string, RescheduleTuple>();
  const recurringMap = new Map<string, RecurringEventTuple>();
  const deviceBuckets: DeviceSessionBucket[] = [];

  for (const b of blobs) {
    summaries = mergeMonthlySummaries(summaries, b.summaries);
    habits = mergeHabits(habits, b.habits || {}, deletedSet).merged;
    Object.assign(taskTitles, b.taskTitles);
    Object.assign(projectTitles, b.projectTitles);
    if (b.taskParents) Object.assign(taskParents, b.taskParents);
    if (b.taskTags) Object.assign(taskTags, b.taskTags);
    if (b.tagTitles) Object.assign(tagTitles, b.tagTitles);
    if (b.dailyGoals) Object.assign(dailyGoals, b.dailyGoals);
    if (b.recurringTitles) Object.assign(recurringTitles, b.recurringTitles);
    if (b.pendingRecurring) {
      for (const [k, entry] of Object.entries(b.pendingRecurring)) {
        if (!pendingRecurring[k] || entry.dueDay > pendingRecurring[k].dueDay) {
          pendingRecurring[k] = { ...entry };
        }
      }
    }
    if (b.planSnapshots) {
      for (const [d, ids] of Object.entries(b.planSnapshots)) {
        if (!planSnapshots[d]) planSnapshots[d] = [...ids];
      }
    }
    for (const c of b.completions || []) {
      const k = `${c[1]}:${c[0]}`;
      if (!completionMap.has(k)) completionMap.set(k, c);
    }
    for (const r of b.reschedules || []) {
      const k = `${r[1]}:${r[3]}:${r[4]}`;
      if (!rescheduleMap.has(k)) rescheduleMap.set(k, r);
    }
    for (const e of b.recurringEvents || []) {
      const k = `${e[0]}:${e[1]}`;
      const prev = recurringMap.get(k);
      if (!prev || e[2] === RECURRING_OUTCOME.DONE || (e[2] === RECURRING_OUTCOME.SKIPPED && prev[2] === RECURRING_OUTCOME.MISSED)) {
        recurringMap.set(k, e);
      }
    }
    deviceBuckets.push({
      deviceId: b.deviceId,
      label: b.deviceLabel && b.deviceLabel.trim() ? b.deviceLabel.trim() : b.deviceId.slice(0, 8),
      sessions: b.sessions.filter((s) => !deletedSessionSet.has(sessionKey(s))),
    });
  }

  const taskNotes = await loadMergedNotes(backend, ownDeviceId, ownNotes);

  const currentMonth = formatMonthKey(nowMs, startOfNextDayDiffMs);
  const soonCutoff = subtractMonths(currentMonth, Math.max(0, config.retentionMonths - 1));
  let pendingRollupCount = 0;
  let oldestSessionMonth: string | null = null;

  for (const s of sessions) {
    const m = formatMonthKey(s[0] * 1000, startOfNextDayDiffMs);
    if (!oldestSessionMonth || m < oldestSessionMonth) oldestSessionMonth = m;
    if (m <= soonCutoff) pendingRollupCount += 1;
  }

  return {
    sessions,
    summaries,
    taskTitles,
    projectTitles,
    taskParents,
    taskTags,
    tagTitles,
    dailyGoals,
    completions: Array.from(completionMap.values()),
    reschedules: Array.from(rescheduleMap.values()),
    recurringEvents: Array.from(recurringMap.values()),
    recurringTitles,
    pendingRecurring,
    planSnapshots,
    deviceBuckets,
    ownDeviceId,
    ownDeviceLabel: ownBlob.deviceLabel || '',
    taskNotes,
    notesStorage,
    habits,
    deletedHabitIds: Array.from(deletedSet).sort(),
    deletedSessionKeys: Array.from(deletedSessionSet).sort(),
    activeSession: ownBlob.activeSession ?? null,
    deviceCount: blobs.length,
    pendingRollupCount,
    oldestSessionMonth,
  };
}
