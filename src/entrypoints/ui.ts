import type { PluginAPI as PluginAPIType } from '@super-productivity/plugin-api';
import {
  DEFAULT_CONFIG,
  DEFAULT_PREFS,
  GroupByMode,
  HostMessage,
  HostSnapshot,
  RangePeriod,
  ViewTab,
} from '../domain/types';
import type { ActivityLogEntry, AnalyticsResult, ChartAdapter, ChartHandle, GanttSegment, HabitAnalyticsItem, SpDataInput } from '../domain/interfaces';
import { hasPendingHookDetach, resolveEffectiveToggles, sanitizeHabitsMap } from '../domain/config';
import { formatClockFromMinutes, formatClockTime, formatDisplayDate, formatDurationMinutes } from '../domain/time';
import { computeAnalytics } from '../application/analyticsService';
import { createEChartsAdapter, readThemeFromCss } from '../infrastructure/echarts';
import { createBrowserDownloadAdapter } from '../infrastructure/browserDownload';
import { $, createSectionDiffer } from './ui/core/dom';
import { sendHostMessage } from './ui/core/hostClient';
import { getFilterSelects, populateFilterSelects, stepAnchorDay, syncTopBarMode, syncToolbarUi, wireStickyTopBar } from './ui/components/toolbar';
import { renderBanners, renderCallouts, renderKpis, renderLiveBanner, updateStatusText } from './ui/views/kpisView';
import { disposeCharts, renderCharts, structuralSignatureFromResult, updateGroupByInPlace, updateMountedChartsInPlace } from './ui/views/chartsView';
import { renderActivityLog } from './ui/views/activityLogView';
import { openCustomizeDialog, wireBackupDialog } from './ui/dialogs/settingsDialog';
import { openNotesDialog } from './ui/dialogs/notesDialog';
import { createDatePickerPopover } from './ui/components/datePicker';
import { openActivityEditorDialog } from './ui/dialogs/activityEditorDialog';
import { openHabitEditorDialog } from './ui/dialogs/habitEditorDialog';
import { openCompareDialog } from './ui/dialogs/compareDialog';
import { scheduleUndoableDelete } from './ui/components/undoToast';

declare const PluginAPI: PluginAPIType;
declare const __DEMO_MODE__: boolean | undefined;
const IS_DEMO_MODE = typeof __DEMO_MODE__ === 'boolean' && __DEMO_MODE__;

const LIVE_BANNER_INTERVAL_MS = 15_000;
const ACTIVE_TODAY_THROTTLE_MS = 10_000;
const IDLE_VIEW_THROTTLE_MS = 60_000;
const ARCHIVED_CACHE_TTL_MS = 5 * 60_000;

function currentThrottleMs(): number {
  const isLiveToday =
    Boolean(snapshot?.store.activeSession) &&
    snapshot?.prefs.activeTab === 'today' &&
    anchorDay === snapshot?.dayContext.todayStr;
  return isLiveToday ? ACTIVE_TODAY_THROTTLE_MS : IDLE_VIEW_THROTTLE_MS;
}

const downloader = createBrowserDownloadAdapter(PluginAPI.downloadFile);
const mountedChartMap = new Map<string, ChartHandle<any>>();
const differ = createSectionDiffer();

let snapshot: HostSnapshot | null = null;
let spData: SpDataInput | null = null;
let anchorDay = '';
let lastResult: AnalyticsResult | null = null;
let liveTimer: ReturnType<typeof setInterval> | null = null;
let refreshTimer: ReturnType<typeof setTimeout> | null = null;
let themeObserver: MutationObserver | null = null;
let lastRefreshAt = 0;
let lastStructuralSignature = '';
let dirtyWhileHidden = false;
let fetchSeq = 0;
let cachedArchivedTasks: SpDataInput['archivedTasks'] | null = null;
let archivedTasksFetchedAt = 0;
let bootDefaultsApplied = false;
let datePicker: ReturnType<typeof createDatePickerPopover> | null = null;
let analyticsCacheRevision = 0;
const ANALYTICS_CACHE_MAX = 24;
const analyticsCache = new Map<string, AnalyticsResult>();

function invalidateAnalyticsCache(): void {
  analyticsCacheRevision += 1;
  analyticsCache.clear();
}

function handleChangeGroupBy(mode: GroupByMode): void {
  if (!snapshot || !spData) return;
  snapshot.prefs.groupBy = mode;
  syncToolbarUi(snapshot, anchorDay);
  syncTopBarMode(snapshot.prefs.topBarMode || 'sticky');
  const nextRes = computeCurrentAnalytics();
  if (nextRes && mountedChartMap.has('breakdownDonut')) {
    lastResult = nextRes;
    updateGroupByInPlace(mountedChartMap, nextRes, mode);
    lastStructuralSignature = structuralSignatureFromResult(snapshot, anchorDay, nextRes, effectiveToggles(snapshot));
  } else {
    renderAll();
  }
  void savePrefs();
}

function effectiveToggles(snap: HostSnapshot) {
  return resolveEffectiveToggles((snap.prefs || DEFAULT_PREFS).toggles, snap.powerPrefs);
}

function applyDeviceLayout(snap: HostSnapshot): void {
  const root = document.documentElement;
  const mode = snap.powerPrefs?.layoutMode || 'auto';
  root.classList.toggle('ti-mobile', mode === 'mobile');
  root.classList.toggle('ti-desktop-forced', mode === 'desktop');
  const warnDot = document.getElementById('tiSettingsWarnDot');
  if (warnDot) {
    warnDot.classList.toggle('hidden', !hasPendingHookDetach(snap.powerPrefs, snap.registeredHooks).any);
  }
}

const chartAdapter: ChartAdapter = createEChartsAdapter(
  () => (snapshot?.prefs.hoverIdleRefreshSeconds ?? DEFAULT_PREFS.hoverIdleRefreshSeconds) * 1000,
  () => ({
    disableAnimations: snapshot?.powerPrefs?.disableChartAnimations ?? false,
    capDpr: snapshot?.powerPrefs?.capChartDpr ?? false,
    lazyMount: snapshot?.powerPrefs?.lazyMountCharts ?? false,
  }),
);

const habitActions = {
  onHabitAction: (msg: HostMessage, successMsg: string) => void handleHabitAction(msg, successMsg),
  onEditHabit: (habit: HabitAnalyticsItem, dayKey?: string) => {
    if (!snapshot) return;
    openHabitEditorDialog({
      snapshot,
      habit,
      defaultDayKey: dayKey || snapshot.dayContext.todayStr,
      onSave: (msg, successMsg) => void handleHabitAction(msg, successMsg),
    });
  },
  onOpenHabitsTab: () => {
    if (!snapshot) return;
    snapshot.prefs.activeTab = 'habits';
    renderAll();
    void savePrefs();
  },
};

function handleAddActivityEntry(): void {
  if (!snapshot) return;
  openActivityEditorDialog({
    snapshot,
    spData,
    defaultDayKey: anchorDay || snapshot.dayContext.todayStr,
    onSave: (msg, successMsg) => void handleHabitAction(msg, successMsg),
    onDelete: (key) => queueDeleteSession(key, 'Activity entry'),
  });
}

function queueDeleteSession(key: string, label: string): void {
  if (!snapshot) return;
  const hiddenBackup = [...snapshot.store.sessions];
  snapshot.store.sessions = snapshot.store.sessions.filter(
    (s) => `${s[0]}:${s[1]}:${s[2]}:${s[4]}` !== key,
  );
  invalidateAnalyticsCache();
  renderAll();
  scheduleUndoableDelete(
    `Deleted "${label}"`,
    () => void handleHabitAction({ type: 'deleteSession', key }, `Deleted "${label}".`),
    () => {
      if (!snapshot) return;
      snapshot.store.sessions = hiddenBackup;
      invalidateAnalyticsCache();
      renderAll();
      notify(`Restored "${label}".`, 'SUCCESS');
    },
  );
}

function handleMergeSessions(keyA: string, keyB: string): void {
  void handleHabitAction({ type: 'mergeSessions', keyA, keyB }, 'Merged adjacent sessions.');
}

function handleEditActivityEntry(entry: ActivityLogEntry): void {
  if (!snapshot) return;
  const allowSplitMerge = snapshot.prefs.toggles.showFeatureSessionSplitMerge;
  openActivityEditorDialog({
    snapshot,
    spData,
    defaultDayKey: entry.dayKey,
    entry,
    existingNote: entry.taskId ? resolveTaskNote(entry.taskId) : '',
    onSave: (msg, successMsg) => void handleHabitAction(msg, successMsg),
    onDelete: (key) => queueDeleteSession(key, entry.title || 'Activity entry'),
    onSplit: allowSplitMerge
      ? (key, splitAtSec) =>
          void handleHabitAction({ type: 'splitSession', key, splitAtSec }, 'Split session into two.')
      : undefined,
  });
}

function isViewVisible(): boolean {
  return typeof document !== 'undefined' ? !document.hidden : true;
}

function clearUiTimers(): void {
  if (liveTimer !== null) {
    clearInterval(liveTimer);
    liveTimer = null;
  }
  if (refreshTimer !== null) {
    clearTimeout(refreshTimer);
    refreshTimer = null;
  }
}

function computeCurrentAnalytics(): AnalyticsResult | null {
  if (!snapshot || !spData) return null;
  const prefs = snapshot.prefs || DEFAULT_PREFS;
  const toggles = effectiveToggles(snapshot);
  const cacheKey = JSON.stringify([
    analyticsCacheRevision,
    prefs.activeTab,
    prefs.selectedPeriod || 'today',
    anchorDay,
    prefs.groupBy,
    prefs.selectedProjectId,
    prefs.selectedTagId,
    snapshot.dayContext.startOfNextDayDiffMs,
    snapshot.store.activeSession ? Math.floor(Date.now() / 15_000) : 0,
    toggles,
  ]);
  const cached = analyticsCache.get(cacheKey);
  if (cached) {
    analyticsCache.delete(cacheKey);
    analyticsCache.set(cacheKey, cached);
    return cached;
  }
  const result = computeAnalytics(snapshot.store, spData, snapshot.config || DEFAULT_CONFIG, {
    tab: prefs.activeTab,
    period: prefs.selectedPeriod || 'today',
    anchorDay,
    groupBy: prefs.groupBy,
    selectedProjectId: prefs.selectedProjectId,
    selectedTagId: prefs.selectedTagId,
    startOfNextDayDiffMs: snapshot.dayContext.startOfNextDayDiffMs,
    nowMs: Date.now(),
    toggles,
  });
  if (analyticsCache.size >= ANALYTICS_CACHE_MAX) {
    const oldest = analyticsCache.keys().next().value;
    if (oldest !== undefined) analyticsCache.delete(oldest);
  }
  analyticsCache.set(cacheKey, result);
  return result;
}

function resolveTaskNote(taskId: string): string {
  const live = [...(spData?.tasks || []), ...(spData?.archivedTasks || [])].find((t) => t.id === taskId)?.notes;
  if (typeof live === 'string' && live.length > 0) return live;
  return snapshot?.store.taskNotes?.[taskId] || '';
}

function handleOpenActivityNotes(entry: ActivityLogEntry): void {
  const noteText = resolveTaskNote(entry.taskId);
  if (!noteText) return;
  const endText = entry.kind === 'live' ? 'now' : formatClockTime(entry.endSec);
  const meta = `${formatDisplayDate(entry.dayKey)} · ${formatClockTime(entry.startSec)}–${endText} (${formatDurationMinutes(entry.durationSec / 60)}) · ${entry.projectName}`;
  openNotesDialog({ title: entry.title, parentTitle: entry.parentTitle, meta, noteText }, notify);
}

function handleGanttSegmentClick(seg: GanttSegment): void {
  if (!seg.hasNotes || !seg.taskId) return;
  const noteText = resolveTaskNote(seg.taskId);
  if (!noteText) return;
  const meta = `${formatDisplayDate(seg.dayKey)} · ${formatClockFromMinutes(seg.startMin)}–${formatClockFromMinutes(seg.endMin)} (${formatDurationMinutes(seg.durationSec / 60)})`;
  openNotesDialog({ title: seg.label, parentTitle: seg.parentTitle, meta, noteText }, notify);
}

function notify(msg: string, type: 'SUCCESS' | 'WARNING' | 'ERROR'): void {
  PluginAPI.showSnack({ msg, type });
}

async function handleHabitAction(msg: HostMessage, successMsg: string): Promise<void> {
  try {
    const res = await sendHostMessage<{ ok: boolean; snapshot: HostSnapshot }>(msg);
    snapshot = res.snapshot;
    invalidateAnalyticsCache();
    renderAll();
    notify(successMsg, 'SUCCESS');
  } catch (err) {
    notify(`Habit action failed: ${String(err)}`, 'ERROR');
  }
}

async function savePrefs(): Promise<void> {
  if (!snapshot) return;
  try {
    await sendHostMessage({ type: 'savePrefs', prefs: snapshot.prefs });
  } catch (err) {
    notify(`Failed to save preferences: ${String(err)}`, 'ERROR');
  }
}

function syncLiveTimer(): void {
  if (liveTimer !== null) {
    clearInterval(liveTimer);
    liveTimer = null;
  }
  if (
    isViewVisible() &&
    snapshot?.powerPrefs?.liveUiRefresh !== false &&
    snapshot?.store.activeSession &&
    snapshot.prefs.activeTab === 'today' &&
    anchorDay === snapshot.dayContext.todayStr
  ) {
    liveTimer = setInterval(() => renderLiveBanner(snapshot, anchorDay, differ), LIVE_BANNER_INTERVAL_MS);
  }
}

function renderDemoIndicators(): void {
  if (!IS_DEMO_MODE) return;
  const statusEl = $('tiStatus');
  if (!statusEl.querySelector('.ti-demo-pill')) {
    const pill = document.createElement('span');
    pill.className = 'ti-demo-pill';
    pill.textContent = 'Demo Data';
    statusEl.append(document.createTextNode(' · '), pill);
  }
  const banners = $('tiBanners');
  if (!banners.querySelector('.ti-demo-callout')) {
    const box = document.createElement('div');
    box.className = 'callout ti-demo-callout';
    const p = document.createElement('p');
    p.className = 'text-sm';
    p.textContent = 'Demo mode — sample 1-year dataset. All edits stay in memory and nothing is saved to Super Productivity.';
    box.append(p);
    banners.prepend(box);
  }
}

function renderAll(): void {
  if (!snapshot || !spData) return;
  differ.clear();
  applyDeviceLayout(snapshot);
  syncToolbarUi(snapshot, anchorDay);
  syncTopBarMode(snapshot.prefs.topBarMode || 'sticky');
  lastResult = computeCurrentAnalytics();
  if (!lastResult) return;
  const toggles = effectiveToggles(snapshot);

  updateStatusText(snapshot, differ);
  renderBanners(snapshot, lastResult, differ);
  renderDemoIndicators();
  renderLiveBanner(snapshot, anchorDay, differ);
  renderKpis(snapshot, lastResult, toggles, differ);
  renderCallouts(snapshot, lastResult, toggles, differ);
  renderCharts(snapshot, lastResult, toggles, chartAdapter, mountedChartMap, habitActions, handleGanttSegmentClick, handleChangeGroupBy);
  renderActivityLog(
    snapshot,
    lastResult,
    differ,
    handleOpenActivityNotes,
    handleAddActivityEntry,
    handleEditActivityEntry,
    snapshot.prefs.toggles.showFeatureSessionSplitMerge ? handleMergeSessions : undefined,
  );
  lastStructuralSignature = structuralSignatureFromResult(snapshot, anchorDay, lastResult, toggles);
  syncLiveTimer();
}

function applyAnalyticsUpdate(shouldPopulateFilters = false): void {
  if (!snapshot || !spData) return;
  applyDeviceLayout(snapshot);
  syncToolbarUi(snapshot, anchorDay);
  if (lastStructuralSignature) {
    const nextRes = computeCurrentAnalytics();
    const toggles = effectiveToggles(snapshot);
    if (
      nextRes &&
      structuralSignatureFromResult(snapshot, anchorDay, nextRes, toggles) === lastStructuralSignature &&
      (mountedChartMap.size > 0 || snapshot.prefs.activeTab === 'activity' || snapshot.prefs.activeTab === 'habits')
    ) {
      lastResult = nextRes;
      updateStatusText(snapshot, differ);
      renderBanners(snapshot, nextRes, differ);
      renderDemoIndicators();
      renderLiveBanner(snapshot, anchorDay, differ);
      renderKpis(snapshot, nextRes, toggles, differ);
      renderCallouts(snapshot, nextRes, toggles, differ);
      updateMountedChartsInPlace(mountedChartMap, nextRes, snapshot, habitActions);
      renderActivityLog(
        snapshot,
        nextRes,
        differ,
        handleOpenActivityNotes,
        handleAddActivityEntry,
        handleEditActivityEntry,
        snapshot.prefs.toggles.showFeatureSessionSplitMerge ? handleMergeSessions : undefined,
      );
      syncLiveTimer();
      return;
    }

    const prevScrollY = window.scrollY;
    if (shouldPopulateFilters) populateFilterSelects(snapshot, spData);
    renderAll();
    if (prevScrollY > 0) requestAnimationFrame(() => window.scrollTo(0, prevScrollY));
    return;
  }

  if (shouldPopulateFilters) populateFilterSelects(snapshot, spData);
  renderAll();
}

async function fetchAllData(isBackgroundRefresh = false): Promise<void> {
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

  if (IS_DEMO_MODE) {
    const [demoSnap, demoSp] = await Promise.all([
      sendHostMessage<HostSnapshot>({ type: 'getSnapshot', isBackground: isBackgroundRefresh }),
      sendHostMessage<SpDataInput>({ type: 'getDemoSpData' } as unknown as HostMessage),
    ]);
    hostSnap = demoSnap;
    tasks = demoSp.tasks;
    archivedTasks = demoSp.archivedTasks;
    projects = demoSp.projects;
    tags = demoSp.tags;
    appState = { simpleCounters: demoSp.simpleCounters };
  } else {
    const [realSnap, realTasks, realArchived, realProjects, realTags, realState] = await Promise.all([
      sendHostMessage<HostSnapshot>({ type: 'getSnapshot', isBackground: isBackgroundRefresh }),
      PluginAPI.getTasks().catch(() => []),
      shouldFetchArchived
        ? PluginAPI.getArchivedTasks().catch(() => cachedArchivedTasks || [])
        : Promise.resolve(cachedArchivedTasks || []),
      PluginAPI.getAllProjects().catch(() => []),
      PluginAPI.getAllTags().catch(() => []),
      PluginAPI.getAppState().catch(() => null),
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

  snapshot = hostSnap;
  if (!bootDefaultsApplied) {
    bootDefaultsApplied = true;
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
  }
  if (!anchorDay) anchorDay = hostSnap.dayContext.todayStr;

  const rawState = appState as unknown as Record<string, Record<string, unknown>> | null;
  const workCtx = (rawState?.workContext ??
    (rawState?.tag as Record<string, Record<string, unknown>> | undefined)?.entities?.TODAY ??
    null) as
    | { workStart?: Record<string, number>; workEnd?: Record<string, number>; breakTime?: Record<string, number>; breakNr?: Record<string, number> }
    | null;

  spData = {
    tasks,
    archivedTasks,
    projects: projects as SpDataInput['projects'],
    tags,
    simpleCounters: sanitizeHabitsMap(appState?.simpleCounters),
    workContextWorkStart: workCtx?.workStart,
    workContextWorkEnd: workCtx?.workEnd,
    workContextBreakTime: workCtx?.breakTime,
    workContextBreakNr: workCtx?.breakNr,
  };
  invalidateAnalyticsCache();

  applyAnalyticsUpdate(true);
}

function wireEvents(): void {
  document.querySelectorAll<HTMLButtonElement>('[data-view="overview"]').forEach((btn) => {
    btn.addEventListener('click', () => {
      if (!snapshot) return;
      snapshot.prefs.activeTab = snapshot.prefs.selectedPeriod || 'today';
      applyAnalyticsUpdate(false);
      void savePrefs();
    });
  });

  document.querySelectorAll<HTMLButtonElement>('[data-tab]').forEach((btn) => {
    btn.addEventListener('click', () => {
      if (!snapshot) return;
      const clicked = btn.dataset.tab as ViewTab;
      if (clicked === 'activity' || clicked === 'habits') {
        snapshot.prefs.activeTab = clicked;
      } else {
        snapshot.prefs.selectedPeriod = clicked as RangePeriod;
        if (snapshot.prefs.activeTab !== 'activity' && snapshot.prefs.activeTab !== 'habits') {
          snapshot.prefs.activeTab = clicked;
        }
      }
      applyAnalyticsUpdate(false);
      void savePrefs();
    });
  });

  $('tiPrevBtn').addEventListener('click', () => {
    if (!snapshot) return;
    anchorDay = stepAnchorDay(snapshot.prefs.activeTab, anchorDay, -1, snapshot.prefs.selectedPeriod);
    applyAnalyticsUpdate(false);
  });
  $('tiNextBtn').addEventListener('click', () => {
    if (!snapshot) return;
    anchorDay = stepAnchorDay(snapshot.prefs.activeTab, anchorDay, 1, snapshot.prefs.selectedPeriod);
    applyAnalyticsUpdate(false);
  });
  $('tiTodayBtn').addEventListener('click', () => {
    if (!snapshot) return;
    anchorDay = snapshot.dayContext.todayStr;
    datePicker?.close();
    applyAnalyticsUpdate(false);
  });

  datePicker = createDatePickerPopover({
    anchorBtn: $('tiRangeBtn'),
    popoverEl: $('tiDatePopover'),
    getState: () => {
      const tab = snapshot?.prefs.activeTab || 'today';
      const period =
        tab === 'activity' || tab === 'habits' ? (snapshot?.prefs.selectedPeriod || 'today') : tab;
      return {
        anchorDay: anchorDay || snapshot?.dayContext.todayStr || '',
        todayStr: snapshot?.dayContext.todayStr || '',
        selectedDays: new Set(lastResult?.rangeDays || (anchorDay ? [anchorDay] : [])),
        preferredMode: period === 'year' ? 'year' : period === 'month' ? 'month' : 'day',
      };
    },
    onSelectDay: (dayKey) => {
      anchorDay = dayKey;
      applyAnalyticsUpdate(false);
    },
  });
  $('tiRangeBtn').addEventListener('click', (e) => {
    e.stopPropagation();
    $('tiFilterPopover').classList.add('hidden');
    $('tiFilterBtn').setAttribute('aria-expanded', 'false');
    datePicker?.toggle();
  });

  const filterBtn = $('tiFilterBtn');
  const filterPop = $('tiFilterPopover');
  const closeFilterPopover = () => {
    filterPop.classList.add('hidden');
    filterBtn.setAttribute('aria-expanded', 'false');
  };
  filterBtn.addEventListener('click', (e) => {
    e.stopPropagation();
    datePicker?.close();
    const willOpen = filterPop.classList.contains('hidden');
    filterPop.classList.toggle('hidden', !willOpen);
    filterBtn.setAttribute('aria-expanded', String(willOpen));
  });
  document.addEventListener('click', (e) => {
    const target = e.target as Node | null;
    if (!filterPop.classList.contains('hidden') && target && !filterPop.contains(target) && !filterBtn.contains(target)) {
      closeFilterPopover();
    }
  });
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') closeFilterPopover();
  });

  wireStickyTopBar(
    () => snapshot?.prefs.topBarMode || 'sticky',
    () => Boolean(datePicker?.isOpen()) || !filterPop.classList.contains('hidden'),
  );

  const { project: filterProj, tag: filterTag } = getFilterSelects();
  filterProj.setOnChange((val) => {
    if (!snapshot) return;
    snapshot.prefs.selectedProjectId = val;
    renderAll();
    void savePrefs();
  });
  filterTag.setOnChange((val) => {
    if (!snapshot) return;
    snapshot.prefs.selectedTagId = val;
    renderAll();
    void savePrefs();
  });
  document.querySelectorAll<HTMLButtonElement>('[data-filter-group]').forEach((btn) => {
    btn.addEventListener('click', () => {
      handleChangeGroupBy(btn.dataset.filterGroup as GroupByMode);
    });
  });

  $('tiCompareBtn').addEventListener('click', () => {
    if (!snapshot) return;
    openCompareDialog(snapshot, spData, anchorDay || snapshot.dayContext.todayStr);
  });
  $('tiRefreshBtn').addEventListener('click', () => void fetchAllData());
  $('tiCustomizeBtn').addEventListener('click', () =>
    openCustomizeDialog(
      () => snapshot,
      renderAll,
      savePrefs,
      spData,
      (next) => {
        snapshot = next;
        invalidateAnalyticsCache();
        const nextRes = computeCurrentAnalytics();
        if (nextRes) {
          lastResult = nextRes;
          const handle = mountedChartMap.get('deviceBreakdown');
          if (handle) {
            handle.update(nextRes.charts.deviceBreakdown, readThemeFromCss());
            return;
          }
        }
        renderAll();
      },
      (next) => {
        snapshot = next;
        invalidateAnalyticsCache();
        applyDeviceLayout(next);
        renderAll();
      },
    ),
  );
  wireBackupDialog(
    () => snapshot,
    downloader,
    (next) => {
      snapshot = next;
      invalidateAnalyticsCache();
      renderAll();
    },
  );

  document.addEventListener('visibilitychange', () => {
    if (!isViewVisible()) {
      clearUiTimers();
      return;
    }
    syncLiveTimer();
    if (dirtyWhileHidden || snapshot?.store.activeSession) {
      dirtyWhileHidden = false;
      lastRefreshAt = Date.now();
      void fetchAllData(true);
    }
  });

  window.addEventListener('pagehide', () => {
    clearUiTimers();
    themeObserver?.disconnect();
    themeObserver = null;
    disposeCharts(mountedChartMap);
  });
}

function observeThemeChanges(): void {
  if (typeof MutationObserver === 'undefined') return;
  const themeKey = () => {
    const t = readThemeFromCss();
    return `${t.isDark}|${t.bg}|${t.cardBg}|${t.text}|${t.primary}`;
  };
  let lastKey = themeKey();
  themeObserver?.disconnect();
  themeObserver = new MutationObserver(() => {
    const key = themeKey();
    if (key !== lastKey && lastResult && snapshot) {
      lastKey = key;
      const toggles = effectiveToggles(snapshot);
      renderCharts(snapshot, lastResult, toggles, chartAdapter, mountedChartMap, habitActions, handleGanttSegmentClick, handleChangeGroupBy);
      lastStructuralSignature = structuralSignatureFromResult(snapshot, anchorDay, lastResult, toggles);
    }
  });
  themeObserver.observe(document.documentElement, { attributes: true, attributeFilter: ['style', 'class'] });
}

function subscribeDataChanged(): void {
  if (typeof PluginAPI.registerHook !== 'function' || !PluginAPI.Hooks?.DATA_CHANGED) return;
  PluginAPI.registerHook(PluginAPI.Hooks.DATA_CHANGED, () => {
    if (snapshot && snapshot.powerPrefs?.liveUiRefresh === false) return;
    if (!isViewVisible()) {
      dirtyWhileHidden = true;
      return;
    }
    const run = () => {
      refreshTimer = null;
      if (!isViewVisible()) {
        dirtyWhileHidden = true;
        return;
      }
      if ($<HTMLDialogElement>('tiCustomizeDialog').open) return;
      lastRefreshAt = Date.now();
      void fetchAllData(true);
    };
    const throttleMs = currentThrottleMs();
    const elapsed = Date.now() - lastRefreshAt;
    if (elapsed >= throttleMs && refreshTimer === null) run();
    else if (refreshTimer === null) refreshTimer = setTimeout(run, throttleMs - elapsed);
  });
}

const boot = async (): Promise<void> => {
  wireEvents();
  observeThemeChanges();
  subscribeDataChanged();
  try {
    await fetchAllData();
  } catch (err) {
    $('tiStatus').textContent = `Could not load TimeQuantum data: ${String(err)}`;
  }
};

if (typeof PluginAPI.onReady === 'function') PluginAPI.onReady(boot);
else void boot();
