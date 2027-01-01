import type { PluginAPI as PluginAPIType } from '@super-productivity/plugin-api';
import type { HostMessage, HostSnapshot } from '../../../domain/types';
import type { SpDataInput } from '../../../domain/interfaces';
import { sanitizeHabitsMap } from '../../../domain/config';
import { sendHostMessage } from '../core/hostClient';
import type { UiStore } from '../state/uiStore';

const LIVE_BANNER_INTERVAL_MS = 15_000;
const ACTIVE_TODAY_THROTTLE_MS = 30_000;
const IDLE_VIEW_THROTTLE_MS = 60_000;
const ARCHIVED_CACHE_TTL_MS = 5 * 60_000;

export interface DataSyncControllerDeps {
  pluginApi: PluginAPIType;
  store: UiStore;
  isDemoMode: boolean;
  onDataApplied: (shouldPopulateFilters: boolean) => void;
  onLiveTick: () => void;
  sendMessage?: <T = unknown>(message: HostMessage) => Promise<T>;
}

export interface DataSyncController {
  fetchAllData(isBackgroundRefresh?: boolean): Promise<void>;
  ensureArchivesForCurrentView(): Promise<void>;
  syncLiveTimer(): void;
  clearTimers(): void;
  handleVisibilityChange(): void;
  handleWindowFocusChange(focused: boolean): void;
  flushIfDirty(): void;
  subscribeDataChanged(): void;
}

function isViewVisible(): boolean {
  return typeof document !== 'undefined' ? !document.hidden : true;
}

function isAnyDialogOpen(): boolean {
  return typeof document !== 'undefined' ? Boolean(document.querySelector('dialog[open]')) : false;
}

/** Coordinates host snapshot fetching, SP data loading, archive lazy-loading, and throttled auto-refresh. */
export function createDataSyncController({
  pluginApi,
  store,
  isDemoMode,
  onDataApplied,
  onLiveTick,
  sendMessage = sendHostMessage,
}: DataSyncControllerDeps): DataSyncController {
  let liveTimer: ReturnType<typeof setInterval> | null = null;
  let refreshTimer: ReturnType<typeof setTimeout> | null = null;
  let lastRefreshAt = 0;
  let dirtyWhileHidden = false;
  let isWindowFocused =
    typeof document !== 'undefined' && typeof document.hasFocus === 'function' ? document.hasFocus() : true;
  let fetchSeq = 0;
  let cachedArchivedTasks: SpDataInput['archivedTasks'] | null = null;
  let archivedTasksFetchedAt = 0;

  const isActivelyViewing = (): boolean => isViewVisible() && isWindowFocused;

  const currentThrottleMs = (): number => {
    const snap = store.getSnapshot();
    const isWindowUnfocused =
      !isWindowFocused ||
      (typeof pluginApi.isWindowFocused === 'function' && !pluginApi.isWindowFocused()) ||
      (typeof document !== 'undefined' && typeof document.hasFocus === 'function' && !document.hasFocus());
    if (isWindowUnfocused) return IDLE_VIEW_THROTTLE_MS;
    const isLiveToday =
      Boolean(snap?.store.activeSession) &&
      snap?.prefs.activeTab === 'today' &&
      store.getAnchorDay() === snap?.dayContext.todayStr;
    return isLiveToday ? ACTIVE_TODAY_THROTTLE_MS : IDLE_VIEW_THROTTLE_MS;
  };

  const clearTimers = () => {
    if (liveTimer !== null) {
      clearInterval(liveTimer);
      liveTimer = null;
    }
    if (refreshTimer !== null) {
      clearTimeout(refreshTimer);
      refreshTimer = null;
    }
  };

  const syncLiveTimer = () => {
    if (liveTimer !== null) {
      clearInterval(liveTimer);
      liveTimer = null;
    }
    const snap = store.getSnapshot();
    if (
      isActivelyViewing() &&
      snap?.powerPrefs?.liveUiRefresh !== false &&
      snap?.store.activeSession &&
      snap.prefs.activeTab === 'today' &&
      store.getAnchorDay() === snap.dayContext.todayStr
    ) {
      liveTimer = setInterval(onLiveTick, LIVE_BANNER_INTERVAL_MS);
    }
  };

  const ensureArchivesForCurrentView = async (): Promise<void> => {
    const prevYears = new Set(store.getRequestedArchiveYears());
    const yearsToLoad = store.collectNeededArchiveYears();
    if (yearsToLoad.length === 0) return;
    const newlyAdded = yearsToLoad.filter((y) => !prevYears.has(y));
    store.setArchiveFetchInFlight(true);
    try {
      const nextSnap = await sendMessage<HostSnapshot>({
        type: 'getSnapshot',
        isBackground: true,
        includeArchiveYears: yearsToLoad,
      });
      store.setSnapshot(nextSnap);
      store.invalidateAnalyticsCache();
      onDataApplied(false);
    } catch {
      store.unmarkArchiveYears(newlyAdded);
    } finally {
      store.setArchiveFetchInFlight(false);
    }
  };

  const fetchAllData = async (isBackgroundRefresh = false): Promise<void> => {
    const seq = ++fetchSeq;
    const shouldFetchArchived =
      cachedArchivedTasks === null ||
      Date.now() - archivedTasksFetchedAt >= ARCHIVED_CACHE_TTL_MS;
    let hostSnap: HostSnapshot;
    let tasks: SpDataInput['tasks'];
    let archivedTasks: SpDataInput['archivedTasks'];
    let projects: SpDataInput['projects'];
    let tags: SpDataInput['tags'];
    let appState: { simpleCounters?: unknown } | null = null;

    if (isDemoMode) {
      const [demoSnap, demoSp] = await Promise.all([
        sendMessage<HostSnapshot>({ type: 'getSnapshot', isBackground: isBackgroundRefresh }),
        sendMessage<SpDataInput>({ type: 'getDemoSpData' }),
      ]);
      hostSnap = demoSnap;
      tasks = demoSp.tasks;
      archivedTasks = demoSp.archivedTasks;
      projects = demoSp.projects;
      tags = demoSp.tags;
      appState = { simpleCounters: demoSp.simpleCounters };
    } else {
      const requestedYears = store.getRequestedArchiveYears();
      const [realSnap, realTasks, realArchived, realProjects, realTags, realState] = await Promise.all([
        sendMessage<HostSnapshot>({
          type: 'getSnapshot',
          isBackground: isBackgroundRefresh,
          includeArchiveYears: requestedYears.length > 0 ? requestedYears : undefined,
        }),
        pluginApi.getTasks().catch(() => []),
        shouldFetchArchived
          ? pluginApi.getArchivedTasks().catch(() => cachedArchivedTasks || [])
          : Promise.resolve(cachedArchivedTasks || []),
        pluginApi.getAllProjects().catch(() => []),
        pluginApi.getAllTags().catch(() => []),
        pluginApi.getAppState().catch(() => null),
      ]);
      hostSnap = realSnap;
      tasks = realTasks;
      archivedTasks = realArchived;
      projects = realProjects as SpDataInput['projects'];
      tags = realTags;
      appState = realState;
    }
    if (seq !== fetchSeq) return;
    if (shouldFetchArchived) {
      cachedArchivedTasks = archivedTasks;
      archivedTasksFetchedAt = Date.now();
    }

    if (!store.hasAppliedBootDefaults()) {
      store.markBootDefaultsApplied();
      const defPeriod = hostSnap.prefs.defaultPeriod || 'today';
      const defView = hostSnap.prefs.defaultView || 'overview';
      hostSnap.prefs.selectedPeriod = defPeriod;
      hostSnap.prefs.activeTab = defView === 'activity' || defView === 'habits' ? defView : defPeriod;
      hostSnap.prefs.groupBy =
        hostSnap.powerPrefs?.deviceDefaultGroupBy && hostSnap.powerPrefs.deviceDefaultGroupBy !== 'inherit'
          ? hostSnap.powerPrefs.deviceDefaultGroupBy
          : hostSnap.prefs.defaultGroupBy || 'project';
      hostSnap.prefs.selectedProjectId = hostSnap.prefs.defaultProjectId || 'all';
      hostSnap.prefs.selectedTagId = hostSnap.prefs.defaultTagId || 'all';
      hostSnap.prefs.selectedWorkMode = hostSnap.prefs.defaultWorkMode || 'all';
    }
    store.setSnapshot(hostSnap);
    if (!store.getAnchorDay()) store.setAnchorDay(hostSnap.dayContext.todayStr);

    const rawState = appState as unknown as Record<string, Record<string, unknown>> | null;
    const workCtx = (rawState?.workContext ??
      (rawState?.tag as Record<string, Record<string, unknown>> | undefined)?.entities?.TODAY ??
      null) as
      | {
          workStart?: Record<string, number>;
          workEnd?: Record<string, number>;
          breakTime?: Record<string, number>;
          breakNr?: Record<string, number>;
        }
      | null;

    store.setSpData({
      tasks,
      archivedTasks,
      projects: projects as SpDataInput['projects'],
      tags,
      simpleCounters: sanitizeHabitsMap(appState?.simpleCounters),
      workContextWorkStart: workCtx?.workStart,
      workContextWorkEnd: workCtx?.workEnd,
      workContextBreakTime: workCtx?.breakTime,
      workContextBreakNr: workCtx?.breakNr,
    });
    store.invalidateAnalyticsCache();
    onDataApplied(true);
  };

  const handleVisibilityChange = () => {
    if (!isActivelyViewing()) {
      clearTimers();
      return;
    }
    syncLiveTimer();
    const snap = store.getSnapshot();
    if (snap && snap.powerPrefs?.liveUiRefresh === false) return;
    if (isAnyDialogOpen()) return;
    if (dirtyWhileHidden || snap?.store.activeSession) {
      if (refreshTimer !== null) {
        clearTimeout(refreshTimer);
        refreshTimer = null;
      }
      dirtyWhileHidden = false;
      lastRefreshAt = Date.now();
      void fetchAllData(true);
    }
  };

  const handleWindowFocusChange = (focused: boolean) => {
    isWindowFocused = focused;
    if (!focused) {
      clearTimers();
      return;
    }
    syncLiveTimer();
    flushIfDirty();
  };

  const flushIfDirty = () => {
    if (!dirtyWhileHidden || !isActivelyViewing() || isAnyDialogOpen()) return;
    const snap = store.getSnapshot();
    if (snap && snap.powerPrefs?.liveUiRefresh === false) return;
    if (refreshTimer !== null) {
      clearTimeout(refreshTimer);
      refreshTimer = null;
    }
    dirtyWhileHidden = false;
    lastRefreshAt = Date.now();
    void fetchAllData(true);
  };

  const subscribeDataChanged = () => {
    if (isDemoMode) return;
    if (typeof pluginApi.registerHook !== 'function' || !pluginApi.Hooks?.DATA_CHANGED) return;
    pluginApi.registerHook(pluginApi.Hooks.DATA_CHANGED, () => {
      const snap = store.getSnapshot();
      if (snap && snap.powerPrefs?.liveUiRefresh === false) return;
      if (!isActivelyViewing() || isAnyDialogOpen()) {
        dirtyWhileHidden = true;
        return;
      }
      const run = () => {
        refreshTimer = null;
        if (!isActivelyViewing() || isAnyDialogOpen()) {
          dirtyWhileHidden = true;
          return;
        }
        lastRefreshAt = Date.now();
        void fetchAllData(true);
      };
      const throttleMs = currentThrottleMs();
      const elapsed = Date.now() - lastRefreshAt;
      if (elapsed >= throttleMs && refreshTimer === null) run();
      else if (refreshTimer === null) refreshTimer = setTimeout(run, throttleMs - elapsed);
    });
  };

  return {
    fetchAllData,
    ensureArchivesForCurrentView,
    syncLiveTimer,
    clearTimers,
    handleVisibilityChange,
    handleWindowFocusChange,
    flushIfDirty,
    subscribeDataChanged,
  };
}
