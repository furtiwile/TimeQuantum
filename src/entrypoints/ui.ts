import type { PluginAPI as PluginAPIType } from '@super-productivity/plugin-api';
import { DEFAULT_PREFS, GroupByMode, HostSnapshot, ViewTab, WorkModeFilter } from '../domain/types';
import type { AnalyticsResult, ChartAdapter, ChartHandle, ChartTheme, FileDownloadPort, ThemeProvider } from '../domain/interfaces';
import { hasPendingHookDetach } from '../domain/config';
import { hashValue64 } from '../domain/hash';
import { createEChartsAdapter, readThemeFromCss, serializeChartTheme } from '../infrastructure/echarts';
import { createBrowserDownloadAdapter } from '../infrastructure/browserDownload';
import { $, createSectionDiffer } from './ui/core/dom';
import { getFilterSelects, populateFilterSelects, stepAnchorDay, syncTopBarMode, syncToolbarUi, wireStickyTopBar } from './ui/components/toolbar';
import { createDatePickerPopover } from './ui/components/datePicker';
import { flushPendingUndo } from './ui/components/undoToast';
import { renderBanners, renderCallouts, renderKpis, renderLiveBanner, updateStatusText } from './ui/views/kpisView';
import { disposeCharts, renderCharts, structuralSignatureFromResult, updateMountedChartsInPlace } from './ui/views/chartsView';
import { renderActivityLog } from './ui/views/activityLogView';
import { flushSettingsTimers, openCustomizeDialog, wireBackupDialog } from './ui/dialogs/settingsDialog';
import { openCompareDialog } from './ui/dialogs/compareDialog';
import { createUiStore } from './ui/state/uiStore';
import { createDataSyncController } from './ui/controllers/dataSyncController';
import { createActionController } from './ui/controllers/actionController';

declare const PluginAPI: PluginAPIType;
declare const __DEMO_MODE__: boolean | undefined;
const IS_DEMO_MODE = typeof __DEMO_MODE__ === 'boolean' && __DEMO_MODE__;

const store = createUiStore();
const mountedChartMap = new Map<string, ChartHandle<any>>();
const differ = createSectionDiffer();
const downloader: FileDownloadPort = createBrowserDownloadAdapter(PluginAPI.downloadFile);
let cachedTheme: ChartTheme | null = null;
const getTheme: ThemeProvider = () => {
  if (!cachedTheme) cachedTheme = readThemeFromCss();
  return cachedTheme;
};

const chartAdapter: ChartAdapter = createEChartsAdapter(
  () => (store.getSnapshot()?.prefs.hoverIdleRefreshSeconds ?? DEFAULT_PREFS.hoverIdleRefreshSeconds) * 1000,
  () => ({
    disableAnimations: store.getSnapshot()?.powerPrefs?.disableChartAnimations ?? false,
    capDpr: store.getSnapshot()?.powerPrefs?.capChartDpr ?? false,
    lazyMount: store.getSnapshot()?.powerPrefs?.lazyMountCharts ?? false,
  }),
);

let themeObserver: MutationObserver | null = null;
let colorSchemeMql: MediaQueryList | null = null;
let colorSchemeListener: (() => void) | null = null;
let datePicker: ReturnType<typeof createDatePickerPopover> | null = null;
let hasInitialRender = false;

function notify(msg: string, type: 'SUCCESS' | 'WARNING' | 'ERROR'): void {
  PluginAPI.showSnack({ msg, type });
}

function applyDeviceLayout(snap: HostSnapshot): void {
  const root = document.documentElement;
  const mode = snap.powerPrefs?.layoutMode || 'auto';
  const wantMobile = mode === 'mobile';
  const wantDesktop = mode === 'desktop';
  if (root.classList.contains('ti-mobile') !== wantMobile) {
    root.classList.toggle('ti-mobile', wantMobile);
  }
  if (root.classList.contains('ti-desktop-forced') !== wantDesktop) {
    root.classList.toggle('ti-desktop-forced', wantDesktop);
  }
  root.classList.toggle('ti-no-anim', Boolean(snap.powerPrefs?.disableChartAnimations));
  const showSettingsDot =
    hasPendingHookDetach(snap.powerPrefs, snap.registeredHooks).any || Boolean(snap.backupStatus?.isOverdue);
  const warnDot = document.getElementById('tiSettingsWarnDot');
  if (warnDot) {
    warnDot.classList.toggle('hidden', !showSettingsDot);
  }
  const backupDot = document.getElementById('tiDataBackupDot');
  if (backupDot) {
    backupDot.classList.toggle('hidden', !snap.backupStatus?.isOverdue);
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

const dataSync = createDataSyncController({
  pluginApi: PluginAPI,
  store,
  isDemoMode: IS_DEMO_MODE,
  onDataApplied: (shouldPopulateFilters) => applyAnalyticsUpdate(shouldPopulateFilters),
  onLiveTick: () => renderLiveBanner(store.getSnapshot(), store.getAnchorDay(), differ),
});

const actions = createActionController({
  store,
  mountedChartMap,
  getTheme,
  notify,
  applyAnalyticsUpdate: (shouldPopulateFilters) => applyAnalyticsUpdate(shouldPopulateFilters),
  fetchAllData: (isBg) => dataSync.fetchAllData(isBg),
});

function renderAll(precomputedRes?: AnalyticsResult): void {
  const snap = store.getSnapshot();
  const spData = store.getSpData();
  if (!snap || !spData) return;
  const anchorDay = store.getAnchorDay();
  differ.clear();
  applyDeviceLayout(snap);
  syncToolbarUi(snap, anchorDay);
  syncTopBarMode(snap.prefs.topBarMode || 'sticky');
  const nextRes = precomputedRes ?? store.computeCurrentAnalytics();
  if (!nextRes) return;
  store.setLastResult(nextRes);
  const toggles = store.effectiveToggles(snap);

  updateStatusText(snap, differ, toggles);
  renderBanners(snap, nextRes, differ);
  renderDemoIndicators();
  renderLiveBanner(snap, anchorDay, differ);
  renderKpis(snap, nextRes, toggles, differ);
  renderCallouts(snap, nextRes, toggles, differ);
  renderCharts(
    snap,
    nextRes,
    toggles,
    chartAdapter,
    mountedChartMap,
    actions.habitActions,
    actions.handleGanttSegmentClick,
    actions.handleChangeGroupBy,
    getTheme,
    actions.handleGanttEmptySlotClick,
    actions.handleAddActivityEntry,
  );
  renderActivityLog(
    snap,
    nextRes,
    differ,
    actions.handleOpenActivityNotes,
    actions.handleAddActivityEntry,
    actions.handleEditActivityEntry,
    snap.prefs.toggles.showFeatureSessionSplitMerge ? actions.handleMergeSessions : undefined,
  );
  hasInitialRender = true;
  store.setLastStructuralSignature(structuralSignatureFromResult(snap, anchorDay, nextRes, toggles));
  dataSync.syncLiveTimer();
  void dataSync.ensureArchivesForCurrentView();
}

function applyAnalyticsUpdate(shouldPopulateFilters = false): void {
  const snap = store.getSnapshot();
  const spData = store.getSpData();
  if (!snap || !spData) return;
  const anchorDay = store.getAnchorDay();
  applyDeviceLayout(snap);
  syncToolbarUi(snap, anchorDay);
  if (shouldPopulateFilters) {
    const nextFilterSig = hashValue64([
      spData.projects.map((p) => [p.id, p.title, p.theme?.primary]),
      spData.tags.map((t) => [t.id, t.title, (t as { color?: string }).color]),
      snap.prefs.selectedProjectId,
      snap.prefs.selectedTagId,
      snap.prefs.groupBy,
    ]);
    if (nextFilterSig !== store.getLastFilterOptionsSig()) {
      store.setLastFilterOptionsSig(nextFilterSig);
      populateFilterSelects(snap, spData);
    }
  }
  const lastSig = store.getLastStructuralSignature();
  if (lastSig) {
    const nextRes = store.computeCurrentAnalytics();
    const toggles = store.effectiveToggles(snap);
    if (
      nextRes &&
      structuralSignatureFromResult(snap, anchorDay, nextRes, toggles) === lastSig &&
      (hasInitialRender || snap.prefs.activeTab === 'activity' || snap.prefs.activeTab === 'habits')
    ) {
      store.setLastResult(nextRes);
      updateStatusText(snap, differ, toggles);
      renderBanners(snap, nextRes, differ);
      renderDemoIndicators();
      renderLiveBanner(snap, anchorDay, differ);
      renderKpis(snap, nextRes, toggles, differ);
      renderCallouts(snap, nextRes, toggles, differ);
      updateMountedChartsInPlace(mountedChartMap, nextRes, snap, actions.habitActions, getTheme);
      renderActivityLog(
        snap,
        nextRes,
        differ,
        actions.handleOpenActivityNotes,
        actions.handleAddActivityEntry,
        actions.handleEditActivityEntry,
        snap.prefs.toggles.showFeatureSessionSplitMerge ? actions.handleMergeSessions : undefined,
      );
      dataSync.syncLiveTimer();
      void dataSync.ensureArchivesForCurrentView();
      return;
    }
    const prevScrollY = window.scrollY;
    renderAll(nextRes ?? undefined);
    if (prevScrollY > 0) requestAnimationFrame(() => window.scrollTo(0, prevScrollY));
    return;
  }
  renderAll();
}

function wireEvents(): void {
  document.querySelectorAll<HTMLButtonElement>('[data-view="overview"]').forEach((btn) => {
    btn.addEventListener('click', () => actions.handleSelectOverview());
  });
  document.querySelectorAll<HTMLButtonElement>('[data-tab]').forEach((btn) => {
    btn.addEventListener('click', () => actions.handleSelectTab(btn.dataset.tab as ViewTab));
  });

  $('tiPrevBtn').addEventListener('click', () => {
    const snap = store.getSnapshot();
    if (!snap) return;
    store.setAnchorDay(stepAnchorDay(snap.prefs.activeTab, store.getAnchorDay(), -1, snap.prefs.selectedPeriod));
    applyAnalyticsUpdate(false);
  });
  $('tiNextBtn').addEventListener('click', () => {
    const snap = store.getSnapshot();
    if (!snap) return;
    store.setAnchorDay(stepAnchorDay(snap.prefs.activeTab, store.getAnchorDay(), 1, snap.prefs.selectedPeriod));
    applyAnalyticsUpdate(false);
  });
  $('tiTodayBtn').addEventListener('click', () => {
    const snap = store.getSnapshot();
    if (!snap) return;
    store.setAnchorDay(snap.dayContext.todayStr);
    datePicker?.close();
    applyAnalyticsUpdate(false);
  });

  datePicker = createDatePickerPopover({
    anchorBtn: $('tiRangeBtn'),
    popoverEl: $('tiDatePopover'),
    getState: () => {
      const snap = store.getSnapshot();
      const tab = snap?.prefs.activeTab || 'today';
      const period = tab === 'activity' || tab === 'habits' ? (snap?.prefs.selectedPeriod || 'today') : tab;
      const anchor = store.getAnchorDay() || snap?.dayContext.todayStr || '';
      return {
        anchorDay: anchor,
        todayStr: snap?.dayContext.todayStr || '',
        selectedDays: new Set(store.getLastResult()?.rangeDays || (anchor ? [anchor] : [])),
        preferredMode: period === 'year' ? 'year' : period === 'month' ? 'month' : 'day',
      };
    },
    onSelectDay: (dayKey) => {
      store.setAnchorDay(dayKey);
      applyAnalyticsUpdate(false);
    },
  });

  const filterBtn = $('tiFilterBtn');
  const filterPop = $('tiFilterPopover');
  const closeFilterPopover = () => {
    filterPop.classList.add('hidden');
    filterBtn.setAttribute('aria-expanded', 'false');
  };
  $('tiRangeBtn').addEventListener('click', (e) => {
    e.stopPropagation();
    closeFilterPopover();
    datePicker?.toggle();
  });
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
    () => store.getSnapshot()?.prefs.topBarMode || 'sticky',
    () => Boolean(datePicker?.isOpen()) || !filterPop.classList.contains('hidden'),
  );

  const { project: filterProj, tag: filterTag } = getFilterSelects();
  filterProj.setOnChange((val) => actions.handleProjectFilterChange(val));
  filterTag.setOnChange((val) => actions.handleTagFilterChange(val));
  document.querySelectorAll<HTMLButtonElement>('[data-filter-group]').forEach((btn) => {
    btn.addEventListener('click', () => actions.handleChangeGroupBy(btn.dataset.filterGroup as GroupByMode));
  });
  document.querySelectorAll<HTMLButtonElement>('[data-filter-work-mode]').forEach((btn) => {
    btn.addEventListener('click', () => actions.handleWorkModeChange(btn.dataset.filterWorkMode as WorkModeFilter));
  });

  $('tiCompareBtn').addEventListener('click', () => {
    const snap = store.getSnapshot();
    if (!snap) return;
    openCompareDialog(
      snap,
      store.getSpData(),
      store.getAnchorDay() || snap.dayContext.todayStr,
      (nextSnap) => {
        store.setSnapshot(nextSnap);
        store.invalidateAnalyticsCache();
      },
    );
  });
  $('tiRefreshBtn').addEventListener('click', () => void dataSync.fetchAllData());
  $('tiCustomizeBtn').addEventListener('click', () =>
    openCustomizeDialog(
      () => store.getSnapshot(),
      () => {
        store.invalidateAnalyticsCache();
        renderAll();
      },
      actions.savePrefs,
      store.getSpData(),
      (next) => {
        store.setSnapshot(next);
        store.invalidateAnalyticsCache();
        const nextRes = store.computeCurrentAnalytics();
        if (nextRes) {
          store.setLastResult(nextRes);
          const handle = mountedChartMap.get('deviceBreakdown');
          if (handle) {
            handle.update(nextRes.charts.deviceBreakdown, getTheme());
            return;
          }
        }
        renderAll();
      },
      (next) => {
        store.setSnapshot(next);
        store.invalidateAnalyticsCache();
        applyDeviceLayout(next);
        renderAll();
      },
    ),
  );
  wireBackupDialog(
    () => store.getSnapshot(),
    downloader,
    (next) => {
      store.setSnapshot(next);
      store.invalidateAnalyticsCache();
      renderAll();
    },
  );

  ['tiCustomizeDialog', 'tiEntryDialog', 'tiCompareDialog', 'tiNotesDialog', 'tiHabitEditDialog'].forEach((id) => {
    document.getElementById(id)?.addEventListener('close', () => dataSync.flushIfDirty());
  });
  document.addEventListener('visibilitychange', () => dataSync.handleVisibilityChange());
  window.addEventListener('focus', () => dataSync.handleWindowFocusChange(true));
  window.addEventListener('blur', () => dataSync.handleWindowFocusChange(false));
  window.addEventListener('pagehide', () => {
    flushPendingUndo();
    flushSettingsTimers(true);
    dataSync.clearTimers();
    themeObserver?.disconnect();
    themeObserver = null;
    if (colorSchemeMql && colorSchemeListener) {
      colorSchemeMql.removeEventListener('change', colorSchemeListener);
    }
    colorSchemeMql = null;
    colorSchemeListener = null;
    disposeCharts(mountedChartMap);
  });
}

function observeThemeChanges(): void {
  let lastKey = serializeChartTheme(getTheme());

  const handleThemeMaybeChanged = () => {
    cachedTheme = null;
    const key = serializeChartTheme(getTheme());
    const res = store.getLastResult();
    const snap = store.getSnapshot();
    if (key !== lastKey && res && snap) {
      lastKey = key;
      updateMountedChartsInPlace(mountedChartMap, res, snap, actions.habitActions, getTheme);
    }
  };

  if (typeof MutationObserver !== 'undefined') {
    themeObserver?.disconnect();
    themeObserver = new MutationObserver(handleThemeMaybeChanged);
    themeObserver.observe(document.documentElement, { attributes: true, attributeFilter: ['style', 'class'] });
  }

  if (colorSchemeMql && colorSchemeListener) {
    colorSchemeMql.removeEventListener('change', colorSchemeListener);
    colorSchemeMql = null;
    colorSchemeListener = null;
  }
  if (typeof window !== 'undefined' && typeof window.matchMedia === 'function') {
    colorSchemeMql = window.matchMedia('(prefers-color-scheme: dark)');
    colorSchemeListener = handleThemeMaybeChanged;
    colorSchemeMql.addEventListener('change', colorSchemeListener);
  }
}

const boot = async (): Promise<void> => {
  wireEvents();
  observeThemeChanges();
  dataSync.subscribeDataChanged();
  try {
    await dataSync.fetchAllData();
  } catch (err) {
    $('tiStatus').textContent = `Could not load TimeQuantum data: ${String(err)}`;
  }
};

if (typeof PluginAPI.onReady === 'function') PluginAPI.onReady(boot);
else void boot();
