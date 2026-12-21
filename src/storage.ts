/**
 * Persistence, multi-device merging, and retention rollup for TimeQuantum.
 *
 * Each device writes exclusively to `ti:dev:<deviceId>`. Discovery uses
 * `listSyncedDataKeys('ti:dev:')` when available (with a self-healing
 * `ti:devices` fallback for older hosts).
 */
import {
  BackupPayload,
  DEFAULT_CONFIG,
  DEFAULT_PREFS,
  DEFAULT_TOGGLES,
  DeviceBlob,
  MergedStoreData,
  MonthlySummary,
  PluginConfig,
  SessionTuple,
  UiPreferences,
} from './types';

export const DEVICE_KEY_PREFIX = 'ti:dev:';
export const DEVICES_FALLBACK_KEY = 'ti:devices';
export const PREFS_KEY = 'ti:prefs';
export const DEVICE_SECRET_KEY = 'ti_device_id_v1';
export const LAST_AUTO_BACKUP_KEY = 'ti_last_auto_backup_month_v1';
export const PLUGIN_VERSION = '0.1.0';

export const SESSION_BUCKET_EDGES_SEC = [300, 900, 1500, 2700, 3600, 5400]; // <5m, 5-15, 15-25, 25-45, 45-60, 60-90, 90+
export const BREAK_BUCKET_EDGES_SEC = [120, 300, 900, 1800, 3600]; // <2m, 2-5, 5-15, 15-30, 30-60, 60+

export interface StorageBackend {
  persistDataSynced(dataStr: string, key?: string): Promise<void>;
  loadSyncedData(key?: string): Promise<string | null>;
  listSyncedDataKeys?(prefix?: string): Promise<string[]>;
  getSecret?(key: string): Promise<string | null>;
  setSecret?(key: string, value: string): Promise<void>;
}

export function normalizeConfig(raw: Record<string, unknown> | null | undefined): PluginConfig {
  const num = (key: keyof PluginConfig, min: number, max: number): number => {
    const val = raw?.[key];
    const n = typeof val === 'number' && Number.isFinite(val) ? Math.round(val) : (DEFAULT_CONFIG[key] as number);
    return Math.min(max, Math.max(min, n));
  };
  const bool = (key: keyof PluginConfig): boolean => {
    const val = raw?.[key];
    return typeof val === 'boolean' ? val : (DEFAULT_CONFIG[key] as boolean);
  };
  return {
    maxBreakGapMinutes: num('maxBreakGapMinutes', 10, 360),
    minSessionSeconds: num('minSessionSeconds', 0, 600),
    dailyGoalMinutes: num('dailyGoalMinutes', 30, 960),
    deepWorkThresholdMinutes: num('deepWorkThresholdMinutes', 10, 120),
    retentionMonths: num('retentionMonths', 1, 60),
    onlyActiveDaysInAverages: bool('onlyActiveDaysInAverages'),
    minActiveDayMinutes: num('minActiveDayMinutes', 1, 480),
    autoMonthlyBackup: bool('autoMonthlyBackup'),
  };
}

export function normalizePrefs(raw: unknown): UiPreferences {
  if (!raw || typeof raw !== 'object') {
    return { ...DEFAULT_PREFS, toggles: { ...DEFAULT_TOGGLES } };
  }
  const r = raw as Partial<UiPreferences>;
  const activeTab =
    r.activeTab === 'today' || r.activeTab === 'week' || r.activeTab === 'month' || r.activeTab === 'year'
      ? r.activeTab
      : DEFAULT_PREFS.activeTab;
  const groupBy =
    r.groupBy === 'project' || r.groupBy === 'tag' || r.groupBy === 'task'
      ? r.groupBy
      : DEFAULT_PREFS.groupBy;
  const toggles = { ...DEFAULT_TOGGLES };
  if (r.toggles && typeof r.toggles === 'object') {
    for (const k of Object.keys(DEFAULT_TOGGLES) as Array<keyof typeof DEFAULT_TOGGLES>) {
      if (typeof r.toggles[k] === 'boolean') {
        toggles[k] = r.toggles[k];
      }
    }
  }
  return {
    schema: 1,
    activeTab,
    groupBy,
    selectedProjectId: typeof r.selectedProjectId === 'string' ? r.selectedProjectId : 'all',
    selectedTagId: typeof r.selectedTagId === 'string' ? r.selectedTagId : 'all',
    toggles,
  };
}

export function createEmptyDeviceBlob(deviceId: string): DeviceBlob {
  return {
    schema: 1,
    deviceId,
    updatedAt: Date.now(),
    sessions: [],
    summaries: {},
    taskTitles: {},
    projectTitles: {},
    activeSession: null,
  };
}

export function parseDeviceBlob(raw: string | null, fallbackDeviceId: string): DeviceBlob {
  if (!raw) return createEmptyDeviceBlob(fallbackDeviceId);
  try {
    const parsed = JSON.parse(raw) as Partial<DeviceBlob>;
    if (!parsed || typeof parsed !== 'object') return createEmptyDeviceBlob(fallbackDeviceId);
    const sessions = Array.isArray(parsed.sessions) ? parsed.sessions.filter(isValidSessionTuple) : [];
    return {
      schema: 1,
      deviceId: typeof parsed.deviceId === 'string' && parsed.deviceId ? parsed.deviceId : fallbackDeviceId,
      updatedAt: typeof parsed.updatedAt === 'number' ? parsed.updatedAt : Date.now(),
      sessions,
      summaries: parsed.summaries && typeof parsed.summaries === 'object' ? parsed.summaries : {},
      taskTitles: parsed.taskTitles && typeof parsed.taskTitles === 'object' ? parsed.taskTitles : {},
      projectTitles: parsed.projectTitles && typeof parsed.projectTitles === 'object' ? parsed.projectTitles : {},
      activeSession: parsed.activeSession ?? null,
    };
  } catch {
    return createEmptyDeviceBlob(fallbackDeviceId);
  }
}

export function isValidSessionTuple(item: unknown): item is SessionTuple {
  return (
    Array.isArray(item) &&
    item.length === 5 &&
    typeof item[0] === 'number' &&
    Number.isFinite(item[0]) &&
    typeof item[1] === 'number' &&
    Number.isFinite(item[1]) &&
    item[1] >= 0 &&
    typeof item[2] === 'string' &&
    typeof item[3] === 'string' &&
    (item[4] === 0 || item[4] === 1 || item[4] === 2)
  );
}

export function deduplicateSessions(lists: SessionTuple[][]): SessionTuple[] {
  const byKey = new Map<string, SessionTuple>();
  for (const list of lists) {
    for (const tuple of list) {
      if (!isValidSessionTuple(tuple)) continue;
      const key = `${tuple[0]}:${tuple[2]}:${tuple[4]}`;
      const existing = byKey.get(key);
      if (!existing || tuple[1] > existing[1]) {
        byKey.set(key, tuple);
      }
    }
  }
  return Array.from(byKey.values()).sort((a, b) => a[0] - b[0]);
}

export function bucketIndex(durationSec: number, edges: number[]): number {
  for (let i = 0; i < edges.length; i++) {
    if (durationSec < edges[i]) return i;
  }
  return edges.length;
}

export function toLogicalDate(epochMs: number, startOfNextDayDiffMs = 0): Date {
  return new Date(epochMs - startOfNextDayDiffMs);
}

export function formatDayKey(epochMs: number, startOfNextDayDiffMs = 0): string {
  const d = toLogicalDate(epochMs, startOfNextDayDiffMs);
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

export function formatMonthKey(epochMs: number, startOfNextDayDiffMs = 0): string {
  return formatDayKey(epochMs, startOfNextDayDiffMs).slice(0, 7);
}

export function subtractMonths(monthKey: string, months: number): string {
  const [y, m] = monthKey.split('-').map(Number);
  const d = new Date(y, m - 1 - months, 1);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
}

function emptyMonthlySummary(month: string): MonthlySummary {
  return {
    month,
    workSec: 0,
    breakSec: 0,
    breakCount: 0,
    sessionCount: 0,
    deepWorkSec: 0,
    contextSwitches: 0,
    byProject: {},
    sessionBuckets: new Array(SESSION_BUCKET_EDGES_SEC.length + 1).fill(0),
    breakBuckets: new Array(BREAK_BUCKET_EDGES_SEC.length + 1).fill(0),
    hourTotalsSec: new Array(24).fill(0),
  };
}

export function mergeMonthlySummaries(
  target: Record<string, MonthlySummary>,
  incoming: Record<string, MonthlySummary>,
): Record<string, MonthlySummary> {
  const out: Record<string, MonthlySummary> = {};
  for (const [m, s] of Object.entries(target)) {
    out[m] = cloneSummary(s);
  }
  for (const [m, s] of Object.entries(incoming)) {
    if (!out[m]) {
      out[m] = cloneSummary(s);
      continue;
    }
    const cur = out[m];
    cur.workSec += s.workSec || 0;
    cur.breakSec += s.breakSec || 0;
    cur.breakCount += s.breakCount || 0;
    cur.sessionCount += s.sessionCount || 0;
    cur.deepWorkSec += s.deepWorkSec || 0;
    cur.contextSwitches += s.contextSwitches || 0;
    for (const [pid, sec] of Object.entries(s.byProject || {})) {
      cur.byProject[pid] = (cur.byProject[pid] || 0) + sec;
    }
    for (let i = 0; i < cur.sessionBuckets.length; i++) {
      cur.sessionBuckets[i] += s.sessionBuckets?.[i] || 0;
    }
    for (let i = 0; i < cur.breakBuckets.length; i++) {
      cur.breakBuckets[i] += s.breakBuckets?.[i] || 0;
    }
    for (let i = 0; i < 24; i++) {
      cur.hourTotalsSec[i] += s.hourTotalsSec?.[i] || 0;
    }
  }
  return out;
}

function cloneSummary(s: MonthlySummary): MonthlySummary {
  return {
    month: s.month,
    workSec: s.workSec || 0,
    breakSec: s.breakSec || 0,
    breakCount: s.breakCount || 0,
    sessionCount: s.sessionCount || 0,
    deepWorkSec: s.deepWorkSec || 0,
    contextSwitches: s.contextSwitches || 0,
    byProject: { ...(s.byProject || {}) },
    sessionBuckets: Array.isArray(s.sessionBuckets)
      ? [...s.sessionBuckets]
      : new Array(SESSION_BUCKET_EDGES_SEC.length + 1).fill(0),
    breakBuckets: Array.isArray(s.breakBuckets)
      ? [...s.breakBuckets]
      : new Array(BREAK_BUCKET_EDGES_SEC.length + 1).fill(0),
    hourTotalsSec: Array.isArray(s.hourTotalsSec) && s.hourTotalsSec.length === 24
      ? [...s.hourTotalsSec]
      : new Array(24).fill(0),
  };
}

/**
 * Folds sessions older than `retentionMonths` into `blob.summaries` and prunes
 * unreferenced task/project title cache entries. Returns number of rolled-up sessions.
 */
export function applyRetentionRollup(
  blob: DeviceBlob,
  config: PluginConfig,
  nowMs: number,
  startOfNextDayDiffMs = 0,
): number {
  const currentMonth = formatMonthKey(nowMs, startOfNextDayDiffMs);
  const cutoffMonth = subtractMonths(currentMonth, config.retentionMonths);
  const kept: SessionTuple[] = [];
  const toRollup: SessionTuple[] = [];

  for (const s of blob.sessions) {
    const m = formatMonthKey(s[0] * 1000, startOfNextDayDiffMs);
    if (m < cutoffMonth) {
      toRollup.push(s);
    } else {
      kept.push(s);
    }
  }

  if (toRollup.length === 0) {
    return 0;
  }

  const deepSec = config.deepWorkThresholdMinutes * 60;
  const maxGapSec = config.maxBreakGapMinutes * 60;
  const sorted = [...toRollup].sort((a, b) => a[0] - b[0]);

  const explicitBreaks = sorted
    .filter((s) => s[4] === 1)
    .map((s) => ({ startSec: s[0], endSec: s[0] + s[1] }));
  const overlapsExplicitBreak = (startSec: number, endSec: number): boolean =>
    explicitBreaks.some((eb) => startSec < eb.endSec && endSec > eb.startSec);

  let prevWork: SessionTuple | null = null;
  let prevWorkDay = '';

  for (const s of sorted) {
    const [startSec, durSec, taskId, projId, kind] = s;
    const dayKey = formatDayKey(startSec * 1000, startOfNextDayDiffMs);
    const month = dayKey.slice(0, 7);
    if (!blob.summaries[month]) {
      blob.summaries[month] = emptyMonthlySummary(month);
    }
    const sum = blob.summaries[month];

    if (kind === 0) {
      sum.workSec += durSec;
      sum.sessionCount += 1;
      if (durSec >= deepSec) sum.deepWorkSec += durSec;
      const pKey = projId || '__none__';
      sum.byProject[pKey] = (sum.byProject[pKey] || 0) + durSec;
      sum.sessionBuckets[bucketIndex(durSec, SESSION_BUCKET_EDGES_SEC)] += 1;
      const hour = new Date(startSec * 1000).getHours();
      sum.hourTotalsSec[hour] += durSec;

      if (prevWork && prevWorkDay === dayKey) {
        if (prevWork[2] !== taskId) {
          sum.contextSwitches += 1;
        }
        const prevEnd = prevWork[0] + prevWork[1];
        const gap = startSec - prevEnd;
        if (gap > 0 && gap <= maxGapSec && !overlapsExplicitBreak(prevEnd, startSec)) {
          sum.breakSec += gap;
          sum.breakCount += 1;
          sum.breakBuckets[bucketIndex(gap, BREAK_BUCKET_EDGES_SEC)] += 1;
        }
      }
      prevWork = s;
      prevWorkDay = dayKey;
    } else if (kind === 1) {
      sum.breakSec += durSec;
      sum.breakCount += 1;
      sum.breakBuckets[bucketIndex(durSec, BREAK_BUCKET_EDGES_SEC)] += 1;
    }
  }

  blob.sessions = kept;
  pruneTitleCaches(blob);
  blob.updatedAt = nowMs;
  return toRollup.length;
}

export function pruneTitleCaches(blob: DeviceBlob): void {
  const usedTasks = new Set<string>();
  const usedProjects = new Set<string>();
  for (const s of blob.sessions) {
    if (s[2]) usedTasks.add(s[2]);
    if (s[3]) usedProjects.add(s[3]);
  }
  for (const sum of Object.values(blob.summaries)) {
    for (const pid of Object.keys(sum.byProject || {})) {
      if (pid !== '__none__') usedProjects.add(pid);
    }
  }
  if (blob.activeSession) {
    usedTasks.add(blob.activeSession.taskId);
    if (blob.activeSession.projectId) usedProjects.add(blob.activeSession.projectId);
  }
  for (const tid of Object.keys(blob.taskTitles)) {
    if (!usedTasks.has(tid)) delete blob.taskTitles[tid];
  }
  for (const pid of Object.keys(blob.projectTitles)) {
    if (!usedProjects.has(pid)) delete blob.projectTitles[pid];
  }
}

export async function getOrCreateDeviceId(backend: StorageBackend): Promise<string> {
  if (typeof backend.getSecret === 'function' && typeof backend.setSecret === 'function') {
    try {
      const existing = await backend.getSecret(DEVICE_SECRET_KEY);
      if (existing && /^[a-z0-9_-]{4,32}$/i.test(existing)) return existing;
      const created = generateShortId();
      await backend.setSecret(DEVICE_SECRET_KEY, created);
      return created;
    } catch {
      // Fall through to localStorage fallback
    }
  }
  try {
    if (typeof globalThis.localStorage !== 'undefined') {
      const existing = globalThis.localStorage.getItem(DEVICE_SECRET_KEY);
      if (existing && /^[a-z0-9_-]{4,32}$/i.test(existing)) return existing;
      const created = generateShortId();
      globalThis.localStorage.setItem(DEVICE_SECRET_KEY, created);
      return created;
    }
  } catch {
    // Ignore storage errors
  }
  return generateShortId();
}

function generateShortId(): string {
  const rand = Math.random().toString(36).slice(2, 10);
  const ts = Date.now().toString(36).slice(-4);
  return `d${ts}${rand}`;
}

export async function discoverDeviceKeys(backend: StorageBackend, ownDeviceId: string): Promise<string[]> {
  const ownKey = `${DEVICE_KEY_PREFIX}${ownDeviceId}`;
  const keySet = new Set<string>([ownKey]);

  if (typeof backend.listSyncedDataKeys === 'function') {
    try {
      const keys = await backend.listSyncedDataKeys(DEVICE_KEY_PREFIX);
      for (const k of keys) {
        if (k.startsWith(DEVICE_KEY_PREFIX)) keySet.add(k);
      }
      return Array.from(keySet).sort();
    } catch {
      // Fallback below
    }
  }

  // Self-healing fallback for older hosts lacking listSyncedDataKeys
  try {
    const raw = await backend.loadSyncedData(DEVICES_FALLBACK_KEY);
    const list: string[] = raw ? JSON.parse(raw) : [];
    if (Array.isArray(list)) {
      for (const id of list) {
        if (typeof id === 'string' && id) keySet.add(`${DEVICE_KEY_PREFIX}${id}`);
      }
    }
    if (!Array.isArray(list) || !list.includes(ownDeviceId)) {
      const safeList = Array.isArray(list) ? list : [];
      const updated = Array.from(new Set([...safeList, ownDeviceId])).sort();
      await backend.persistDataSynced(JSON.stringify(updated), DEVICES_FALLBACK_KEY);
    }
  } catch {
    // Keep ownKey at minimum
  }
  return Array.from(keySet).sort();
}

export async function loadMergedStore(
  backend: StorageBackend,
  ownDeviceId: string,
  ownBlob: DeviceBlob,
  config: PluginConfig,
  nowMs: number,
  startOfNextDayDiffMs = 0,
): Promise<MergedStoreData> {
  const keys = await discoverDeviceKeys(backend, ownDeviceId);
  const ownKey = `${DEVICE_KEY_PREFIX}${ownDeviceId}`;

  const blobs: DeviceBlob[] = [ownBlob];
  for (const key of keys) {
    if (key === ownKey) continue;
    try {
      const raw = await backend.loadSyncedData(key);
      if (raw !== null) {
        blobs.push(parseDeviceBlob(raw, key.slice(DEVICE_KEY_PREFIX.length)));
      }
    } catch {
      // Key may vanish between listing and loading; ignore safely
    }
  }

  const sessions = deduplicateSessions(blobs.map((b) => b.sessions));
  let summaries: Record<string, MonthlySummary> = {};
  const taskTitles: Record<string, string> = {};
  const projectTitles: Record<string, string> = {};

  for (const b of blobs) {
    summaries = mergeMonthlySummaries(summaries, b.summaries);
    Object.assign(taskTitles, b.taskTitles);
    Object.assign(projectTitles, b.projectTitles);
  }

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
    activeSession: ownBlob.activeSession ?? null,
    deviceCount: blobs.length,
    pendingRollupCount,
    oldestSessionMonth,
  };
}

export function buildBackupPayload(store: MergedStoreData, nowMs: number): BackupPayload {
  return {
    schema: 1,
    exportedAt: new Date(nowMs).toISOString(),
    pluginVersion: PLUGIN_VERSION,
    sessions: store.sessions,
    summaries: store.summaries,
    taskTitles: store.taskTitles,
    projectTitles: store.projectTitles,
  };
}

export function mergeBackupIntoBlob(blob: DeviceBlob, payload: BackupPayload): { addedSessions: number } {
  const before = blob.sessions.length;
  const incomingSessions = Array.isArray(payload.sessions) ? payload.sessions.filter(isValidSessionTuple) : [];
  blob.sessions = deduplicateSessions([blob.sessions, incomingSessions]);
  if (payload.summaries && typeof payload.summaries === 'object') {
    // Idempotent import: for existing months, keep whichever summary has more tracked work
    // instead of summing, so importing the same backup twice never doubles rolled-up totals.
    for (const [month, incoming] of Object.entries(payload.summaries)) {
      const existing = blob.summaries[month];
      if (!existing || (incoming.workSec || 0) > (existing.workSec || 0)) {
        blob.summaries[month] = cloneSummary(incoming);
      }
    }
  }
  if (payload.taskTitles && typeof payload.taskTitles === 'object') {
    Object.assign(blob.taskTitles, payload.taskTitles);
  }
  if (payload.projectTitles && typeof payload.projectTitles === 'object') {
    Object.assign(blob.projectTitles, payload.projectTitles);
  }
  blob.updatedAt = Date.now();
  return { addedSessions: Math.max(0, blob.sessions.length - before) };
}

/**
 * Returns the previous month key (`YYYY-MM`) if an automatic monthly backup
 * should be triggered right now, or `null` otherwise.
 */
export function getDueAutoBackupMonth(
  config: PluginConfig,
  currentMonthKey: string,
  lastBackedUpMonth: string | null,
  sessions: SessionTuple[],
  startOfNextDayDiffMs = 0,
): string | null {
  if (!config.autoMonthlyBackup) return null;
  const prevMonth = subtractMonths(currentMonthKey, 1);
  if (lastBackedUpMonth === prevMonth) return null;
  const hasPrevMonthData = sessions.some(
    (s) => formatMonthKey(s[0] * 1000, startOfNextDayDiffMs) === prevMonth,
  );
  return hasPrevMonthData ? prevMonth : null;
}
