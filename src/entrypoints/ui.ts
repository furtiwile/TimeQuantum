import type { PluginAPI as PluginAPIType } from '@super-productivity/plugin-api';
import {
  DEFAULT_CONFIG,
  DEFAULT_PREFS,
  GroupByMode,
  HostMessage,
  HostSnapshot,
  ViewTab,
} from '../domain/types';
import type { ActivityLogEntry, AnalyticsResult, ChartAdapter, ChartHandle, GanttSegment, SpDataInput } from '../domain/interfaces';
import { sanitizeHabitsMap } from '../domain/config';
import { formatClockFromMinutes, formatClockTime, formatDisplayDate, formatDurationMinutes } from '../domain/time';
import { computeAnalytics } from '../application/analyticsService';
import { createEChartsAdapter, readThemeFromCss } from '../infrastructure/echartsAdapter';
import { createBrowserDownloadAdapter } from '../infrastructure/browserDownload';
import { $, createSectionDiffer } from './ui/dom';
import { sendHostMessage } from './ui/hostClient';
import { populateFilterSelects, stepAnchorDay, syncToolbarUi } from './ui/toolbar';
import { renderBanners, renderCallouts, renderKpis, renderLiveBanner, updateStatusText } from './ui/kpisView';
import { disposeCharts, renderCharts, structuralSignatureFromResult, updateMountedChartsInPlace } from './ui/chartsView';
import { renderActivityLog } from './ui/activityLogView';
import { renderReportCard } from './ui/reportCardView';
import { openCustomizeDialog, wireBackupDialog } from './ui/dialogs';
import { openNotesDialog } from './ui/notesDialog';

declare const PluginAPI: PluginAPIType;

const LIVE_BANNER_INTERVAL_MS = 15_000;
const DATA_CHANGED_THROTTLE_MS = 10_000;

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

const chartAdapter: ChartAdapter = createEChartsAdapter(
  () => (snapshot?.prefs.hoverIdleRefreshSeconds ?? DEFAULT_PREFS.hoverIdleRefreshSeconds) * 1000,
);

const habitActions = {
  onHabitAction: (msg: HostMessage, successMsg: string) => void handleHabitAction(msg, successMsg),
  onOpenHabitsTab: () => {
    if (!snapshot) return;
    snapshot.prefs.activeTab = 'habits';
    renderAll();
    void savePrefs();
  },
};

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
  return computeAnalytics(snapshot.store, spData, snapshot.config || DEFAULT_CONFIG, {
    tab: prefs.activeTab,
    anchorDay,
    groupBy: prefs.groupBy,
    selectedProjectId: prefs.selectedProjectId,
    selectedTagId: prefs.selectedTagId,
    startOfNextDayDiffMs: snapshot.dayContext.startOfNextDayDiffMs,
    nowMs: Date.now(),
  });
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
    snapshot?.store.activeSession &&
    snapshot.prefs.activeTab === 'today' &&
    anchorDay === snapshot.dayContext.todayStr
  ) {
    liveTimer = setInterval(() => renderLiveBanner(snapshot, anchorDay, differ), LIVE_BANNER_INTERVAL_MS);
  }
}

function renderAll(): void {
  if (!snapshot || !spData) return;
  differ.clear();
  syncToolbarUi(snapshot, anchorDay);
  lastResult = computeCurrentAnalytics();
  if (!lastResult) return;
  const toggles = (snapshot.prefs || DEFAULT_PREFS).toggles;

  updateStatusText(snapshot, differ);
  renderBanners(snapshot, lastResult, differ);
  renderLiveBanner(snapshot, anchorDay, differ);
  renderKpis(snapshot, lastResult, toggles, differ);
  renderCallouts(snapshot, lastResult, toggles, differ);
  renderCharts(snapshot, lastResult, toggles, chartAdapter, mountedChartMap, habitActions, handleGanttSegmentClick);
  renderActivityLog(snapshot, lastResult, differ, handleOpenActivityNotes);
  renderReportCard(snapshot, lastResult, toggles, differ, notify);
  lastStructuralSignature = structuralSignatureFromResult(snapshot, anchorDay, lastResult);
  syncLiveTimer();
}

async function fetchAllData(isBackgroundRefresh = false): Promise<void> {
  const seq = ++fetchSeq;
  const [hostSnap, tasks, archivedTasks, projects, tags, appState] = await Promise.all([
    sendHostMessage<HostSnapshot>({ type: 'getSnapshot' }),
    PluginAPI.getTasks().catch(() => []),
    PluginAPI.getArchivedTasks().catch(() => []),
    PluginAPI.getAllProjects().catch(() => []),
    PluginAPI.getAllTags().catch(() => []),
    PluginAPI.getAppState().catch(() => null),
  ]);
  if (seq !== fetchSeq) return;

  snapshot = hostSnap;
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

  if (isBackgroundRefresh) {
    const nextRes = computeCurrentAnalytics();
    if (
      nextRes &&
      structuralSignatureFromResult(snapshot, anchorDay, nextRes) === lastStructuralSignature &&
      (mountedChartMap.size > 0 || snapshot.prefs.activeTab === 'activity' || snapshot.prefs.activeTab === 'habits')
    ) {
      lastResult = nextRes;
      const toggles = snapshot.prefs.toggles;
      updateStatusText(snapshot, differ);
      renderBanners(snapshot, nextRes, differ);
      renderLiveBanner(snapshot, anchorDay, differ);
      renderKpis(snapshot, nextRes, toggles, differ);
      renderCallouts(snapshot, nextRes, toggles, differ);
      updateMountedChartsInPlace(mountedChartMap, nextRes);
      renderActivityLog(snapshot, nextRes, differ, handleOpenActivityNotes);
      renderReportCard(snapshot, nextRes, toggles, differ, notify);
      syncLiveTimer();
      return;
    }

    const prevScrollY = window.scrollY;
    populateFilterSelects(snapshot, spData);
    renderAll();
    if (prevScrollY > 0) requestAnimationFrame(() => window.scrollTo(0, prevScrollY));
    return;
  }

  populateFilterSelects(snapshot, spData);
  renderAll();
}

function wireEvents(): void {
  document.querySelectorAll<HTMLButtonElement>('[data-tab]').forEach((btn) => {
    btn.addEventListener('click', () => {
      if (!snapshot) return;
      snapshot.prefs.activeTab = btn.dataset.tab as ViewTab;
      renderAll();
      void savePrefs();
    });
  });

  $('tiPrevBtn').addEventListener('click', () => {
    if (!snapshot) return;
    anchorDay = stepAnchorDay(snapshot.prefs.activeTab, anchorDay, -1);
    renderAll();
  });
  $('tiNextBtn').addEventListener('click', () => {
    if (!snapshot) return;
    anchorDay = stepAnchorDay(snapshot.prefs.activeTab, anchorDay, 1);
    renderAll();
  });
  $('tiTodayBtn').addEventListener('click', () => {
    if (!snapshot) return;
    anchorDay = snapshot.dayContext.todayStr;
    renderAll();
  });

  $('tiProjectFilter').addEventListener('change', (e) => {
    if (!snapshot) return;
    snapshot.prefs.selectedProjectId = (e.target as HTMLSelectElement).value;
    renderAll();
    void savePrefs();
  });
  $('tiTagFilter').addEventListener('change', (e) => {
    if (!snapshot) return;
    snapshot.prefs.selectedTagId = (e.target as HTMLSelectElement).value;
    renderAll();
    void savePrefs();
  });
  $('tiGroupBy').addEventListener('change', (e) => {
    if (!snapshot) return;
    snapshot.prefs.groupBy = (e.target as HTMLSelectElement).value as GroupByMode;
    renderAll();
    void savePrefs();
  });

  $('tiRefreshBtn').addEventListener('click', () => void fetchAllData());
  $('tiCustomizeBtn').addEventListener('click', () =>
    openCustomizeDialog(() => snapshot, renderAll, savePrefs),
  );
  wireBackupDialog(
    () => snapshot,
    downloader,
    (next) => {
      snapshot = next;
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
      renderCharts(snapshot, lastResult, snapshot.prefs.toggles, chartAdapter, mountedChartMap, habitActions, handleGanttSegmentClick);
      lastStructuralSignature = structuralSignatureFromResult(snapshot, anchorDay, lastResult);
    }
  });
  themeObserver.observe(document.documentElement, { attributes: true, attributeFilter: ['style', 'class'] });
}

function subscribeDataChanged(): void {
  if (typeof PluginAPI.registerHook !== 'function' || !PluginAPI.Hooks?.DATA_CHANGED) return;
  PluginAPI.registerHook(PluginAPI.Hooks.DATA_CHANGED, () => {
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
      if ($<HTMLDialogElement>('tiCustomizeDialog').open || $<HTMLDialogElement>('tiBackupDialog').open) return;
      lastRefreshAt = Date.now();
      void fetchAllData(true);
    };
    const elapsed = Date.now() - lastRefreshAt;
    if (elapsed >= DATA_CHANGED_THROTTLE_MS && refreshTimer === null) run();
    else if (refreshTimer === null) refreshTimer = setTimeout(run, DATA_CHANGED_THROTTLE_MS - elapsed);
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
