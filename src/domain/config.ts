import {
  CompletionTuple,
  DEFAULT_CONFIG,
  DEFAULT_PREFS,
  DEFAULT_TOGGLES,
  DeviceBlob,
  DeviceLayoutMode,
  DevicePowerPrefs,
  GroupByMode,
  HabitRecord,
  HeartbeatIntervalMinutes,
  NotesCompressionMode,
  PendingRecurringEntry,
  PluginConfig,
  PowerPresetId,
  RECURRING_OUTCOME,
  RecurringEventTuple,
  RegisteredHooksState,
  RescheduleTuple,
  SESSION_KIND,
  SessionTuple,
  UiPreferences,
  VisualToggles,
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
    groupRecurringTasks: bool('groupRecurringTasks'),
    workdayDriftLines,
    ganttRoundMinutes: num('ganttRoundMinutes', 1, 120),
    ganttPaddingMinutes: num('ganttPaddingMinutes', 0, 60),
    ganttPaddingAmountMinutes: num('ganttPaddingAmountMinutes', 0, 120),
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
  const topBarMode =
    r.topBarMode === 'static' || r.topBarMode === 'sticky' || r.topBarMode === 'smart_hide'
      ? r.topBarMode
      : DEFAULT_PREFS.topBarMode;
  return {
    schema: 1,
    activeTab,
    selectedPeriod,
    defaultView,
    defaultPeriod,
    defaultGroupBy,
    defaultProjectId: typeof r.defaultProjectId === 'string' ? r.defaultProjectId : 'all',
    defaultTagId: typeof r.defaultTagId === 'string' ? r.defaultTagId : 'all',
    topBarMode,
    projectWeeklyGoals: sanitizeNumberMap(r.projectWeeklyGoals),
    groupBy,
    selectedProjectId: typeof r.selectedProjectId === 'string' ? r.selectedProjectId : 'all',
    selectedTagId: typeof r.selectedTagId === 'string' ? r.selectedTagId : 'all',
    hoverIdleRefreshSeconds: clampHoverIdleSeconds(r.hoverIdleRefreshSeconds),
    notesCompressionMode: normalizeNotesCompressionMode(r.notesCompressionMode),
    notesCompressionDays: clampNotesCompressionDays(r.notesCompressionDays),
    toggles,
  };
}

export const MOBILE_ESSENTIALS_TOGGLES: Partial<VisualToggles> = {
  showChartGantt: true,
  showChartDailyBars: true,
  showChartHistograms: true,
  showChartHourHeatmap: false,
  showChartEstimateAccuracy: false,
  showChartMonthCalendar: false,
  showChartFocusTrend: false,
  showChartTopTasks: true,
  showChartFatigueCurve: true,
  showChartFocusRatio: true,
  showChartWorkdayDrift: true,
  showChartYearOverview: false,
  showChartWeeklyTrend: false,
  showChartHabits: true,
  showChartVelocity: false,
  showChartTagTrend: false,
  showChartReschedule: false,
  showChartGoalHistory: false,
  showChartDeviceBreakdown: false,
  showChartPlanAdherence: false,
};

export const LAPTOP_ESSENTIALS_TOGGLES: Partial<VisualToggles> = {
  ...MOBILE_ESSENTIALS_TOGGLES,
  showChartMonthCalendar: true,
  showChartYearOverview: true,
  showChartWeeklyTrend: true,
  showChartFocusTrend: true,
};

export function createPowerPreset(
  preset: Exclude<PowerPresetId, 'custom'>,
  isMobile = false,
): DevicePowerPrefs {
  if (preset === 'balanced') {
    return {
      preset: 'balanced',
      layoutMode: 'auto',
      heartbeatMinutes: 10,
      localOnlyHeartbeat: true,
      enableActionHook: true,
      enableTaskEventHooks: true,
      deferMaintenanceToUiOpen: true,
      syncNotesOnDevice: true,
      liveUiRefresh: false,
      lazyMountCharts: true,
      disableChartAnimations: true,
      capChartDpr: isMobile,
      useDeviceChartOverrides: isMobile,
      deviceChartToggles: isMobile ? { ...MOBILE_ESSENTIALS_TOGGLES } : {},
      deviceDefaultGroupBy: isMobile ? 'task' : 'inherit',
    };
  }
  if (preset === 'ultra') {
    return {
      preset: 'ultra',
      layoutMode: isMobile ? 'mobile' : 'auto',
      heartbeatMinutes: 0,
      localOnlyHeartbeat: true,
      enableActionHook: false,
      enableTaskEventHooks: false,
      deferMaintenanceToUiOpen: true,
      syncNotesOnDevice: false,
      liveUiRefresh: false,
      lazyMountCharts: true,
      disableChartAnimations: true,
      capChartDpr: true,
      useDeviceChartOverrides: true,
      deviceChartToggles: { ...MOBILE_ESSENTIALS_TOGGLES },
      deviceDefaultGroupBy: 'task',
    };
  }
  return {
    preset: 'full',
    layoutMode: 'auto',
    heartbeatMinutes: 5,
    localOnlyHeartbeat: true,
    enableActionHook: true,
    enableTaskEventHooks: true,
    deferMaintenanceToUiOpen: false,
    syncNotesOnDevice: true,
    liveUiRefresh: true,
    lazyMountCharts: false,
    disableChartAnimations: false,
    capChartDpr: false,
    useDeviceChartOverrides: false,
    deviceChartToggles: {},
    deviceDefaultGroupBy: 'inherit',
  };
}

export function normalizeDevicePowerPrefs(raw: unknown, isMobileDefault = false): DevicePowerPrefs {
  const base = createPowerPreset(isMobileDefault ? 'balanced' : 'full', isMobileDefault);
  if (!raw || typeof raw !== 'object') return base;
  const r = raw as Partial<DevicePowerPrefs>;
  const preset: PowerPresetId =
    r.preset === 'full' || r.preset === 'balanced' || r.preset === 'ultra' || r.preset === 'custom'
      ? r.preset
      : base.preset;
  const layoutMode: DeviceLayoutMode =
    r.layoutMode === 'auto' || r.layoutMode === 'desktop' || r.layoutMode === 'mobile'
      ? r.layoutMode
      : base.layoutMode;
  const validIntervals: HeartbeatIntervalMinutes[] = [0, 5, 10, 15, 30];
  const heartbeatMinutes: HeartbeatIntervalMinutes = validIntervals.includes(r.heartbeatMinutes as HeartbeatIntervalMinutes)
    ? (r.heartbeatMinutes as HeartbeatIntervalMinutes)
    : base.heartbeatMinutes;
  const deviceDefaultGroupBy: GroupByMode | 'inherit' =
    r.deviceDefaultGroupBy === 'inherit' ||
    r.deviceDefaultGroupBy === 'project' ||
    r.deviceDefaultGroupBy === 'tag' ||
    r.deviceDefaultGroupBy === 'task'
      ? r.deviceDefaultGroupBy
      : base.deviceDefaultGroupBy;
  const bool = (key: keyof DevicePowerPrefs): boolean =>
    typeof r[key] === 'boolean' ? (r[key] as boolean) : (base[key] as boolean);
  const deviceChartToggles: Partial<VisualToggles> = {};
  if (r.deviceChartToggles && typeof r.deviceChartToggles === 'object') {
    for (const k of Object.keys(DEFAULT_TOGGLES) as Array<keyof VisualToggles>) {
      if (typeof r.deviceChartToggles[k] === 'boolean') {
        deviceChartToggles[k] = r.deviceChartToggles[k];
      }
    }
  }
  return {
    preset,
    layoutMode,
    heartbeatMinutes,
    localOnlyHeartbeat: bool('localOnlyHeartbeat'),
    enableActionHook: bool('enableActionHook'),
    enableTaskEventHooks: bool('enableTaskEventHooks'),
    deferMaintenanceToUiOpen: bool('deferMaintenanceToUiOpen'),
    syncNotesOnDevice: bool('syncNotesOnDevice'),
    liveUiRefresh: bool('liveUiRefresh'),
    lazyMountCharts: bool('lazyMountCharts'),
    disableChartAnimations: bool('disableChartAnimations'),
    capChartDpr: bool('capChartDpr'),
    useDeviceChartOverrides: bool('useDeviceChartOverrides'),
    deviceChartToggles,
    deviceDefaultGroupBy,
  };
}

export function resolveEffectiveToggles(
  synced: VisualToggles,
  power: DevicePowerPrefs,
): VisualToggles {
  return power.useDeviceChartOverrides ? { ...synced, ...power.deviceChartToggles } : synced;
}

export function hasPendingHookDetach(
  power: DevicePowerPrefs,
  registered: RegisteredHooksState,
): { action: boolean; taskEvents: boolean; any: boolean } {
  const action = registered.actionHook && !power.enableActionHook;
  const taskEvents = registered.taskEventHooks && !power.enableTaskEventHooks;
  return { action, taskEvents, any: action || taskEvents };
}

export function sessionKey(tuple: SessionTuple): string {
  return `${tuple[0]}:${tuple[1]}:${tuple[2]}:${tuple[4]}`;
}

export function createEmptyDeviceBlob(deviceId: string): DeviceBlob {
  return {
    schema: 1,
    deviceId,
    deviceLabel: '',
    updatedAt: Date.now(),
    sessions: [],
    summaries: {},
    taskTitles: {},
    projectTitles: {},
    taskParents: {},
    taskTags: {},
    tagTitles: {},
    dailyGoals: {},
    completions: [],
    reschedules: [],
    recurringEvents: [],
    recurringTitles: {},
    pendingRecurring: {},
    planSnapshots: {},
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

export function sanitizeStringArrayMap(raw: unknown): Record<string, string[]> {
  if (!raw || typeof raw !== 'object') return {};
  const out: Record<string, string[]> = {};
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    if (Array.isArray(v)) {
      const clean = v.filter((s): s is string => typeof s === 'string' && s.length > 0);
      if (clean.length > 0) out[k] = clean;
    }
  }
  return out;
}

export function sanitizeNumberMap(raw: unknown): Record<string, number> {
  if (!raw || typeof raw !== 'object') return {};
  const out: Record<string, number> = {};
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    if (typeof v === 'number' && Number.isFinite(v) && v >= 0) out[k] = v;
  }
  return out;
}

export function sanitizePendingRecurring(raw: unknown): Record<string, PendingRecurringEntry> {
  if (!raw || typeof raw !== 'object') return {};
  const out: Record<string, PendingRecurringEntry> = {};
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    if (!v || typeof v !== 'object') continue;
    const p = v as Partial<PendingRecurringEntry>;
    if (typeof p.taskId === 'string' && typeof p.repeatCfgId === 'string' && typeof p.dueDay === 'string') {
      out[k] = {
        taskId: p.taskId,
        repeatCfgId: p.repeatCfgId,
        dueDay: p.dueDay,
        title: typeof p.title === 'string' ? p.title : '',
      };
    }
  }
  return out;
}

export function parseDeviceBlob(raw: string | null, fallbackDeviceId: string): DeviceBlob {
  if (!raw) return createEmptyDeviceBlob(fallbackDeviceId);
  try {
    const parsed = JSON.parse(raw) as Partial<DeviceBlob>;
    if (!parsed || typeof parsed !== 'object') return createEmptyDeviceBlob(fallbackDeviceId);
    const sessions = Array.isArray(parsed.sessions) ? parsed.sessions.filter(isValidSessionTuple) : [];
    const completions: CompletionTuple[] = Array.isArray(parsed.completions)
      ? parsed.completions.filter(
          (c): c is CompletionTuple =>
            Array.isArray(c) &&
            c.length === 6 &&
            typeof c[0] === 'number' &&
            typeof c[1] === 'string' &&
            typeof c[2] === 'string' &&
            typeof c[3] === 'number' &&
            typeof c[4] === 'number' &&
            typeof c[5] === 'number',
        )
      : [];
    const reschedules: RescheduleTuple[] = Array.isArray(parsed.reschedules)
      ? parsed.reschedules.filter(
          (r): r is RescheduleTuple =>
            Array.isArray(r) &&
            r.length === 5 &&
            typeof r[0] === 'number' &&
            typeof r[1] === 'string' &&
            typeof r[2] === 'string' &&
            typeof r[3] === 'string' &&
            typeof r[4] === 'string',
        )
      : [];
    const recurringEvents: RecurringEventTuple[] = Array.isArray(parsed.recurringEvents)
      ? parsed.recurringEvents.filter(
          (e): e is RecurringEventTuple =>
            Array.isArray(e) &&
            e.length === 3 &&
            typeof e[0] === 'string' &&
            typeof e[1] === 'string' &&
            (e[2] === RECURRING_OUTCOME.DONE || e[2] === RECURRING_OUTCOME.SKIPPED || e[2] === RECURRING_OUTCOME.MISSED),
        )
      : [];
    return {
      schema: 1,
      deviceId: typeof parsed.deviceId === 'string' && parsed.deviceId ? parsed.deviceId : fallbackDeviceId,
      deviceLabel: typeof parsed.deviceLabel === 'string' ? parsed.deviceLabel.trim().slice(0, 32) : '',
      updatedAt: typeof parsed.updatedAt === 'number' ? parsed.updatedAt : Date.now(),
      sessions,
      summaries: parsed.summaries && typeof parsed.summaries === 'object' ? parsed.summaries : {},
      taskTitles: sanitizeStringMap(parsed.taskTitles),
      projectTitles: sanitizeStringMap(parsed.projectTitles),
      taskParents: sanitizeStringMap(parsed.taskParents),
      taskTags: sanitizeStringArrayMap(parsed.taskTags),
      tagTitles: sanitizeStringMap(parsed.tagTitles),
      dailyGoals: sanitizeNumberMap(parsed.dailyGoals),
      completions,
      reschedules,
      recurringEvents,
      recurringTitles: sanitizeStringMap(parsed.recurringTitles),
      pendingRecurring: sanitizePendingRecurring(parsed.pendingRecurring),
      planSnapshots: sanitizeStringArrayMap(parsed.planSnapshots),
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
