import {
  BackupReminderDays,
  DEFAULT_TOGGLES,
  DeviceLayoutMode,
  DevicePowerPrefs,
  GroupByMode,
  HeartbeatIntervalMinutes,
  PowerPresetId,
  RegisteredHooksState,
  VisualToggles,
} from '../types/config';
import { isGroupByMode } from './pluginConfig';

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
      backupReminderDays: 30,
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
      backupReminderDays: 30,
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
    backupReminderDays: 30,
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
    r.deviceDefaultGroupBy === 'inherit' || isGroupByMode(r.deviceDefaultGroupBy)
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
  const validReminderDays: BackupReminderDays[] = [0, 7, 14, 30];
  const backupReminderDays: BackupReminderDays = validReminderDays.includes(r.backupReminderDays as BackupReminderDays)
    ? (r.backupReminderDays as BackupReminderDays)
    : base.backupReminderDays;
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
    backupReminderDays,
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
