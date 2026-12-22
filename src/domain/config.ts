import {
  DEFAULT_CONFIG,
  DEFAULT_PREFS,
  DEFAULT_TOGGLES,
  DeviceBlob,
  HabitRecord,
  NotesCompressionMode,
  PluginConfig,
  SESSION_KIND,
  SessionTuple,
  UiPreferences,
  WorkdayDriftLineMode,
} from './types';

const FALLBACK_PALETTE = [
  '#3b82f6', '#10b981', '#f59e0b', '#8b5cf6', '#ec4899',
  '#06b6d4', '#f97316', '#84cc16', '#6366f1', '#14b8a6',
];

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
  const rawMode = raw?.workdayDriftLines;
  const workdayDriftLines: WorkdayDriftLineMode =
    rawMode === 'avg' ||
    rawMode === 'median' ||
    rawMode === 'earliest_latest' ||
    rawMode === 'p25_p75' ||
    rawMode === 'none'
      ? rawMode
      : DEFAULT_CONFIG.workdayDriftLines;
  return {
    maxBreakGapMinutes: num('maxBreakGapMinutes', 10, 360),
    minSessionSeconds: num('minSessionSeconds', 0, 600),
    dailyGoalMinutes: num('dailyGoalMinutes', 30, 960),
    deepWorkThresholdMinutes: num('deepWorkThresholdMinutes', 10, 120),
    retentionMonths: num('retentionMonths', 1, 60),
    onlyActiveDaysInAverages: bool('onlyActiveDaysInAverages'),
    minActiveDayMinutes: num('minActiveDayMinutes', 1, 480),
    autoMonthlyBackup: bool('autoMonthlyBackup'),
    workdayDriftLines,
  };
}

export function clampHoverIdleSeconds(raw: unknown): number {
  return typeof raw === 'number' && Number.isFinite(raw)
    ? Math.min(3600, Math.max(0, Math.round(raw)))
    : DEFAULT_PREFS.hoverIdleRefreshSeconds;
}

export function clampNotesCompressionDays(raw: unknown): number {
  return typeof raw === 'number' && Number.isFinite(raw)
    ? Math.min(3650, Math.max(1, Math.round(raw)))
    : DEFAULT_PREFS.notesCompressionDays;
}

export function normalizeNotesCompressionMode(raw: unknown): NotesCompressionMode {
  return raw === 'off' || raw === 'after_days' || raw === 'always'
    ? raw
    : DEFAULT_PREFS.notesCompressionMode;
}

export function normalizePrefs(raw: unknown): UiPreferences {
  if (!raw || typeof raw !== 'object') {
    return { ...DEFAULT_PREFS, toggles: { ...DEFAULT_TOGGLES } };
  }
  const r = raw as Partial<UiPreferences>;
  const activeTab =
    r.activeTab === 'today' ||
    r.activeTab === 'week' ||
    r.activeTab === 'month' ||
    r.activeTab === 'year' ||
    r.activeTab === 'activity' ||
    r.activeTab === 'habits'
      ? r.activeTab
      : DEFAULT_PREFS.activeTab;
  const selectedPeriod =
    r.selectedPeriod === 'today' ||
    r.selectedPeriod === 'week' ||
    r.selectedPeriod === 'month' ||
    r.selectedPeriod === 'year'
      ? r.selectedPeriod
      : activeTab === 'activity' || activeTab === 'habits'
        ? 'month'
        : activeTab;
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
  const defaultView =
    r.defaultView === 'overview' || r.defaultView === 'activity' || r.defaultView === 'habits'
      ? r.defaultView
      : DEFAULT_PREFS.defaultView;
  const defaultPeriod =
    r.defaultPeriod === 'today' ||
    r.defaultPeriod === 'week' ||
    r.defaultPeriod === 'month' ||
    r.defaultPeriod === 'year'
      ? r.defaultPeriod
      : DEFAULT_PREFS.defaultPeriod;
  const defaultGroupBy =
    r.defaultGroupBy === 'project' || r.defaultGroupBy === 'tag' || r.defaultGroupBy === 'task'
      ? r.defaultGroupBy
      : DEFAULT_PREFS.defaultGroupBy;
  return {
    schema: 1,
    activeTab,
    selectedPeriod,
    defaultView,
    defaultPeriod,
    defaultGroupBy,
    defaultProjectId: typeof r.defaultProjectId === 'string' ? r.defaultProjectId : 'all',
    defaultTagId: typeof r.defaultTagId === 'string' ? r.defaultTagId : 'all',
    groupBy,
    selectedProjectId: typeof r.selectedProjectId === 'string' ? r.selectedProjectId : 'all',
    selectedTagId: typeof r.selectedTagId === 'string' ? r.selectedTagId : 'all',
    hoverIdleRefreshSeconds: clampHoverIdleSeconds(r.hoverIdleRefreshSeconds),
    notesCompressionMode: normalizeNotesCompressionMode(r.notesCompressionMode),
    notesCompressionDays: clampNotesCompressionDays(r.notesCompressionDays),
    toggles,
  };
}

export function sessionKey(tuple: SessionTuple): string {
  return `${tuple[0]}:${tuple[1]}:${tuple[2]}:${tuple[4]}`;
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
    taskParents: {},
    habits: {},
    deletedHabitIds: [],
    deletedSessionKeys: [],
    activeSession: null,
  };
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
    (item[4] === SESSION_KIND.WORK || item[4] === SESSION_KIND.BREAK || item[4] === SESSION_KIND.IDLE_DISCARDED)
  );
}

export function sanitizeStringMap(raw: unknown): Record<string, string> {
  if (!raw || typeof raw !== 'object') return {};
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    if (typeof v === 'string') out[k] = v;
  }
  return out;
}

export function sanitizeStringArray(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  return Array.from(new Set(raw.filter((v): v is string => typeof v === 'string' && v.length > 0)));
}

export function sanitizeHabitsMap(raw: unknown): Record<string, HabitRecord> {
  if (!raw || typeof raw !== 'object') return {};
  const out: Record<string, HabitRecord> = {};
  for (const [id, item] of Object.entries(raw as Record<string, unknown>)) {
    if (!item || typeof item !== 'object') continue;
    const h = item as Partial<HabitRecord>;
    const countOnDay: Record<string, number> = {};
    if (h.countOnDay && typeof h.countOnDay === 'object') {
      for (const [d, v] of Object.entries(h.countOnDay as Record<string, unknown>)) {
        if (typeof v === 'number' && Number.isFinite(v) && v >= 0) {
          countOnDay[d] = v;
        }
      }
    }
    out[id] = {
      id: typeof h.id === 'string' && h.id ? h.id : id,
      title: typeof h.title === 'string' && h.title ? h.title : id,
      type: typeof h.type === 'string' && h.type ? h.type : 'ClickCounter',
      isEnabled: typeof h.isEnabled === 'boolean' ? h.isEnabled : true,
      countOnDay,
    };
  }
  return out;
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
      taskTitles: sanitizeStringMap(parsed.taskTitles),
      projectTitles: sanitizeStringMap(parsed.projectTitles),
      taskParents: sanitizeStringMap(parsed.taskParents),
      habits: sanitizeHabitsMap(parsed.habits),
      deletedHabitIds: sanitizeStringArray(parsed.deletedHabitIds),
      deletedSessionKeys: sanitizeStringArray(parsed.deletedSessionKeys),
      activeSession: parsed.activeSession ?? null,
    };
  } catch {
    return createEmptyDeviceBlob(fallbackDeviceId);
  }
}

export function bucketIndex(durationSec: number, edges: number[]): number {
  for (let i = 0; i < edges.length; i++) {
    if (durationSec < edges[i]) return i;
  }
  return edges.length;
}

export function colorForKey(key: string, explicit?: string | null): string {
  if (explicit && /^#[0-9a-f]{3,8}$/i.test(explicit)) return explicit;
  let hash = 0;
  for (let i = 0; i < key.length; i++) {
    hash = ((hash << 5) - hash + key.charCodeAt(i)) | 0;
  }
  return FALLBACK_PALETTE[Math.abs(hash) % FALLBACK_PALETTE.length];
}
