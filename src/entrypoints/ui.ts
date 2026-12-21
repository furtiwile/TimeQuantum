import type { PluginAPI as PluginAPIType } from '@super-productivity/plugin-api';
import {
  BackupPayload,
  DEFAULT_CONFIG,
  DEFAULT_PREFS,
  GroupByMode,
  HostMessage,
  HostSnapshot,
  ViewTab,
  VisualToggles,
} from '../domain/types';
import type { AnalyticsResult, ChartAdapter, ChartHandle, SpDataInput } from '../domain/interfaces';
import { sanitizeHabitsMap } from '../domain/config';
import {
  addDays,
  formatClockFromMinutes,
  formatClockTime,
  formatDurationSeconds,
  formatHoursMinutes,
} from '../domain/time';
import { computeAnalytics } from '../application/analyticsService';
import { buildSessionsCsv, parseBackupJson, serializeBackupJson } from '../application/exportService';
import { createEChartsAdapter, readThemeFromCss } from '../infrastructure/echartsAdapter';
import { createBrowserDownloadAdapter } from '../infrastructure/browserDownload';

declare const PluginAPI: PluginAPIType;

const HOST_MESSAGE_TIMEOUT_MS = 15_000;
const LIVE_BANNER_INTERVAL_MS = 15_000;
const DATA_CHANGED_THROTTLE_MS = 10_000;
const MONTH_SHORT = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

const CHART_TOGGLE_DEFS: ReadonlyArray<[keyof VisualToggles, string]> = [
  ['showChartGantt', 'Daily / 7-day Gantt timeline'],
  ['showChartActivityLog', 'Detailed activity log table'],
  ['showChartDailyBars', 'Stacked daily bar chart (with goal line)'],
  ['showChartFocusRatio', 'Focus ratio donut (deep / shallow / break / idle)'],
  ['showChartTopTasks', 'Top tasks / time sinks leaderboard'],
  ['showChartFocusTrend', 'Focus vs. fragmentation trend line'],
  ['showChartFatigueCurve', 'Break timing & fatigue curve'],
  ['showChartWorkdayDrift', 'Start/end workday drift'],
  ['showChartHistograms', 'Session & break length histograms'],
  ['showChartHourHeatmap', 'Hour-of-day productivity heatmap'],
  ['showChartEstimateAccuracy', 'Estimate vs. actual accuracy'],
  ['showChartMonthCalendar', 'Monthly calendar heatmap (Month tab)'],
  ['showChartYearOverview', 'Year overview (Year tab)'],
  ['showChartHabits', 'Habits & focus correlation'],
];

const INSIGHT_TOGGLE_DEFS: ReadonlyArray<[keyof VisualToggles, string]> = [
  ['showInsightContextSwitches', 'Context-switch counter'],
  ['showInsightDeepWork', 'Deep-work & longest session KPI'],
  ['showInsightCallouts', 'Smart coaching callouts'],
  ['showInsightPeriodComparison', 'Period-over-period delta'],
  ['showInsightWorkdaySpan', 'Workday span & consistency'],
  ['showInsightMarkdownReport', 'Markdown summary report card'],
];

const chartAdapter: ChartAdapter = createEChartsAdapter(
  () => (snapshot?.prefs.hoverIdleRefreshSeconds ?? DEFAULT_PREFS.hoverIdleRefreshSeconds) * 1000,
);
const downloader = createBrowserDownloadAdapter(PluginAPI.downloadFile);
const mountedChartMap = new Map<string, ChartHandle<any>>();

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
const lastSectionKeys = new Map<string, string>();

function shouldUpdateSection(section: string, keyObj: unknown): boolean {
  const key = JSON.stringify(keyObj);
  if (lastSectionKeys.get(section) === key) return false;
  lastSectionKeys.set(section, key);
  return true;
}

function $<T extends HTMLElement = HTMLElement>(id: string): T {
  return document.getElementById(id) as T;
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

function sendHostMessage<T = unknown>(message: HostMessage): Promise<T> {
  return new Promise((resolve, reject) => {
    const messageId = `${Date.now()}-${Math.random().toString(36).slice(2)}`;
    const timeout = setTimeout(() => {
      window.removeEventListener('message', handler);
      reject(new Error('Host message timeout'));
    }, HOST_MESSAGE_TIMEOUT_MS);

    function handler(event: MessageEvent) {
      if (event.source !== window.parent || event.data?.messageId !== messageId) return;
      clearTimeout(timeout);
      window.removeEventListener('message', handler);
      if (event.data.type === 'PLUGIN_MESSAGE_ERROR') {
        reject(new Error(String(event.data.error || 'Unknown host error')));
      } else {
        resolve(event.data.result as T);
      }
    }

    window.addEventListener('message', handler);
    window.parent.postMessage({ type: 'PLUGIN_MESSAGE', message, messageId }, '*');
  });
}

function disposeCharts(): void {
  for (const handle of mountedChartMap.values()) handle.dispose();
  mountedChartMap.clear();
}

function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  cls?: string,
  text?: string,
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (cls) node.className = cls;
  if (text !== undefined) node.textContent = text;
  return node;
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

function updateStatusText(): void {
  if (!snapshot) return;
  const devCount = snapshot.store.deviceCount;
  if (!shouldUpdateSection('status', [snapshot.store.sessions.length, devCount])) return;
  $('tiStatus').textContent = `${snapshot.store.sessions.length} logged sessions · ${devCount} device${devCount === 1 ? '' : 's'} synced`;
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
  if (seq !== fetchSeq) return; // Discard stale response from an earlier overlapping fetch

  snapshot = hostSnap;
  if (!anchorDay) anchorDay = hostSnap.dayContext.todayStr;

  const rawState = appState as unknown as Record<string, Record<string, unknown>> | null;
  const workCtx = (rawState?.workContext ?? (rawState?.tag as Record<string, Record<string, unknown>> | undefined)?.entities?.TODAY ?? null) as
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
    if (nextRes && structuralSignatureFromResult(nextRes) === lastStructuralSignature && mountedChartMap.size > 0) {
      lastResult = nextRes;
      updateStatusText();
      renderBanners(nextRes);
      renderLiveBanner();
      renderKpis(nextRes, snapshot.prefs.toggles);
      renderCallouts(nextRes, snapshot.prefs.toggles);
      updateMountedChartsInPlace(nextRes);
      renderActivityLog(nextRes, snapshot.prefs.toggles);
      renderReportCard(nextRes, snapshot.prefs.toggles);
      syncLiveTimer();
      return;
    }

    const prevScrollY = window.scrollY;
    populateFilterSelects();
    renderAll();
    if (prevScrollY > 0) requestAnimationFrame(() => window.scrollTo(0, prevScrollY));
    return;
  }

  populateFilterSelects();
  renderAll();
}

function structuralSignatureFromResult(res: AnalyticsResult): string {
  if (!snapshot) return '';
  const prefs = snapshot.prefs || DEFAULT_PREFS;
  const theme = readThemeFromCss();
  return JSON.stringify({
    tab: prefs.activeTab,
    anchorDay,
    groupBy: prefs.groupBy,
    p: prefs.selectedProjectId,
    t: prefs.selectedTagId,
    toggles: prefs.toggles,
    hasGantt: res.charts.gantt.segments.length > 0,
    ganttRows: res.charts.gantt.rows.length,
    ganttLive: res.charts.gantt.isLive,
    hasTopTasks: res.charts.topTasks.items.length > 0,
    hasHabits: res.charts.habits.items.length > 0,
    disabledHabitCount: res.charts.habits.items.filter((h) => !h.isEnabled).length,
    deletedHabitCount: snapshot.store.deletedHabitIds.length,
    hasDrift: res.charts.workdayDrift.labels.length > 0,
    hasEst: res.charts.estimateAccuracy.items.length > 0,
    hasDeepBadge: res.charts.fatigueCurve.avgBreakAfterDeepMin !== null,
    hasShallowBadge: res.charts.fatigueCurve.avgBreakAfterShallowMin !== null,
    dailyOnly: res.dailyOnlyDayCount,
    themeKey: `${theme.isDark}|${theme.bg}|${theme.cardBg}|${theme.text}|${theme.primary}`,
  });
}

function updateMountedChartsInPlace(res: AnalyticsResult): void {
  const theme = readThemeFromCss();
  const dataByKey: Record<string, unknown> = {
    gantt: res.charts.gantt,
    dailyBars: res.charts.dailyBars,
    sessionHistogram: res.charts.sessionHistogram,
    breakHistogram: res.charts.breakHistogram,
    hourHeatmap: res.charts.hourHeatmap,
    monthCalendar: res.charts.monthCalendar,
    yearMonthlyBars: res.charts.yearOverview,
    yearCalendar: res.charts.yearOverview,
    focusRatio: res.charts.focusRatio,
    topTasks: res.charts.topTasks,
    focusTrend: res.charts.focusTrend,
    fatigueCurve: res.charts.fatigueCurve,
    workdayDrift: res.charts.workdayDrift,
    estimateAccuracy: res.charts.estimateAccuracy,
    habits: res.charts.habits,
  };
  for (const [key, handle] of mountedChartMap.entries()) {
    if (key in dataByKey) handle.update(dataByKey[key], theme);
  }
}

function populateFilterSelects(): void {
  if (!snapshot || !spData) return;
  const prefs = snapshot.prefs;

  const projSel = $<HTMLSelectElement>('tiProjectFilter');
  projSel.replaceChildren(new Option('All Projects', 'all'));
  for (const p of spData.projects) projSel.append(new Option(p.title || p.id, p.id));
  projSel.value = Array.from(projSel.options).some((o) => o.value === prefs.selectedProjectId) ? prefs.selectedProjectId : 'all';

  const tagSel = $<HTMLSelectElement>('tiTagFilter');
  tagSel.replaceChildren(new Option('All Tags', 'all'));
  for (const t of spData.tags) tagSel.append(new Option(t.title || t.id, t.id));
  tagSel.value = Array.from(tagSel.options).some((o) => o.value === prefs.selectedTagId) ? prefs.selectedTagId : 'all';

  $<HTMLSelectElement>('tiGroupBy').value = prefs.groupBy;
}

function syncToolbarUi(): void {
  if (!snapshot) return;
  const tab = snapshot.prefs.activeTab;
  document.querySelectorAll<HTMLButtonElement>('[data-tab]').forEach((btn) => {
    btn.setAttribute('aria-pressed', String(btn.dataset.tab === tab));
  });

  const label = $('tiRangeLabel');
  if (tab === 'today') {
    label.textContent = anchorDay === snapshot.dayContext.todayStr ? `Today (${anchorDay.slice(5)})` : anchorDay;
  } else if (tab === 'week') {
    label.textContent = `${addDays(anchorDay, -6).slice(5)} – ${anchorDay.slice(5)}`;
  } else if (tab === 'month' || tab === 'habits') {
    label.textContent = anchorDay.slice(0, 7);
  } else {
    label.textContent = anchorDay.slice(0, 4);
  }
}

function renderKpis(res: AnalyticsResult, toggles: VisualToggles): void {
  const tab = snapshot?.prefs.activeTab;
  const kpiKey =
    tab === 'habits'
      ? [tab, snapshot?.store.deletedHabitIds.length ?? 0, res.charts.habits.items.map((h) => [h.id, h.isEnabled, h.activeDays, h.bestStreak])]
      : [tab, formatDurationSeconds(res.totals.workSec), res.totals.sessionCount, res.totals.avgDailyMin, res.totals.activeDays, res.totals.totalDays, res.totals.breakCount, formatDurationSeconds(res.totals.breakSec), formatDurationSeconds(res.totals.avgBreakSec), res.hasSessionData, res.insights.deepWorkPct, formatDurationSeconds(res.insights.longestSessionSec), res.insights.taskSwitches, res.insights.switchesPerHour, res.insights.projectSwitches, res.insights.periodComparison.workDeltaPct, res.insights.periodComparison.onlyActiveDaysUsed, res.insights.periodComparison.minActiveDayMinutes, res.insights.workdaySpan, toggles.showInsightPeriodComparison, toggles.showInsightDeepWork, toggles.showInsightContextSwitches, toggles.showInsightWorkdaySpan];
  if (!shouldUpdateSection('kpis', kpiKey)) return;

  const host = $('tiKpis');
  host.replaceChildren();
  const addCard = (label: string, value: string, sub: string) => {
    const card = el('div', 'card');
    card.append(el('div', 'text-muted text-sm', label), el('div', 'ti-kpi-value', value), el('div', 'ti-kpi-sub', sub));
    host.append(card);
  };

  if (snapshot?.prefs.activeTab === 'habits') {
    const items = res.charts.habits.items;
    const enabledCount = items.filter((h) => h.isEnabled).length;
    const disabledCount = items.length - enabledCount;
    const bestStreak = items.reduce((max, h) => Math.max(max, h.bestStreak), 0);
    const activeEntries = items.reduce((sum, h) => sum + h.activeDays, 0);
    addCard('Total Habits', String(items.length), `${snapshot.store.deletedHabitIds.length} deleted / ignored`);
    addCard('Active', String(enabledCount), `${activeEntries} active day-entries this month`);
    addCard('Disabled', String(disabledCount), disabledCount > 0 ? 'Safe to remove below' : 'None disabled');
    addCard('Best Streak', `${bestStreak}d`, 'Across tracked habits');
    return;
  }

  const t = res.totals;
  const cmp = res.insights.periodComparison;
  const workSub =
    toggles.showInsightPeriodComparison && cmp.workDeltaPct !== null
      ? `${cmp.workDeltaPct > 0 ? '+' : ''}${cmp.workDeltaPct}% vs previous period`
      : `${t.sessionCount} logged sessions`;
  addCard('Total Focus Time', formatDurationSeconds(t.workSec), workSub);

  const avgLabel = cmp.onlyActiveDaysUsed
    ? `${t.activeDays} active day${t.activeDays === 1 ? '' : 's'} (≥${cmp.minActiveDayMinutes}m)`
    : `${t.totalDays} calendar day${t.totalDays === 1 ? '' : 's'}`;
  addCard('Avg Daily Focus', formatDurationSeconds(t.avgDailyMin * 60), avgLabel);
  addCard('Avg Break', t.breakCount > 0 ? formatDurationSeconds(t.avgBreakSec) : '—', `${t.breakCount} break${t.breakCount === 1 ? '' : 's'} · ${formatDurationSeconds(t.breakSec)} total`);

  if (toggles.showInsightDeepWork) {
    addCard('Deep Work', res.hasSessionData ? `${res.insights.deepWorkPct}%` : '—', `Longest: ${res.hasSessionData ? formatDurationSeconds(res.insights.longestSessionSec) : '—'}`);
  }
  if (toggles.showInsightContextSwitches) {
    addCard('Context Switches', res.hasSessionData ? String(res.insights.taskSwitches) : '—', res.hasSessionData ? `${res.insights.switchesPerHour}/hr · ${res.insights.projectSwitches} project switches` : 'Needs session logs');
  }
  if (toggles.showInsightWorkdaySpan) {
    const span = res.insights.workdaySpan;
    const spanText = span.avgStartMin !== null && span.avgEndMin !== null ? `${formatClockFromMinutes(span.avgStartMin)}–${formatClockFromMinutes(span.avgEndMin)}` : '—';
    const subParts: string[] = [];
    if (span.consistencyScore !== null) subParts.push(`Consistency ${span.consistencyScore}/100`);
    if (span.eveningSpilloverSec > 0) subParts.push(`After 19:00: ${formatDurationSeconds(span.eveningSpilloverSec)}`);
    addCard('Workday Span', spanText, subParts.join(' · ') || `${span.daysSampled} day${span.daysSampled === 1 ? '' : 's'} sampled`);
  }
}

function renderBanners(res: AnalyticsResult): void {
  if (!snapshot) return;
  if (!shouldUpdateSection('banners', [res.hasDailyOnlyDays, res.dailyOnlyDayCount, snapshot.store.pendingRollupCount, snapshot.config.retentionMonths])) return;
  const host = $('tiBanners');
  host.replaceChildren();
  if (res.hasDailyOnlyDays) {
    const box = el('div', 'callout');
    box.append(el('p', 'text-sm', `${res.dailyOnlyDayCount} day${res.dailyOnlyDayCount === 1 ? '' : 's'} in this view show daily totals only (recorded before TimeQuantum was installed or on a device without the plugin).`));
    host.append(box);
  }
  if (snapshot.store.pendingRollupCount > 0) {
    const box = el('div', 'callout callout--warning');
    box.append(el('p', 'text-sm', `${snapshot.store.pendingRollupCount} older session${snapshot.store.pendingRollupCount === 1 ? '' : 's'} are approaching the ${snapshot.config.retentionMonths}-month retention rollup. Open Export / Backup to save a raw JSON archive.`));
    host.append(box);
  }
}

function renderLiveBanner(): void {
  const banner = $('tiLiveBanner');
  if (!snapshot?.store.activeSession || snapshot.prefs.activeTab !== 'today' || anchorDay !== snapshot.dayContext.todayStr) {
    if (!shouldUpdateSection('liveBanner', null)) return;
    banner.classList.add('hidden');
    return;
  }
  const active = snapshot.store.activeSession;
  const elapsedLabel = formatDurationSeconds(Math.max(0, Math.round((Date.now() - active.startMs) / 1000)));
  if (!shouldUpdateSection('liveBanner', [active.taskId, active.taskTitle, elapsedLabel])) return;
  banner.classList.remove('hidden');
  banner.replaceChildren();
  const p = el('p', 'text-sm');
  p.style.margin = '0';
  p.append(el('span', 'ti-live-dot'), document.createTextNode(`Tracking live: ${active.taskTitle || 'Current task'} — ${elapsedLabel} elapsed`));
  banner.append(p);
}

function renderCallouts(res: AnalyticsResult, toggles: VisualToggles): void {
  const hidden = !toggles.showInsightCallouts || snapshot?.prefs.activeTab === 'habits';
  if (!shouldUpdateSection('callouts', hidden ? null : res.insights.callouts)) return;
  const host = $('tiCallouts');
  host.replaceChildren();
  if (hidden) return;
  for (const c of res.insights.callouts) {
    const cls = c.level === 'warning' ? 'callout callout--warning' : c.level === 'success' ? 'callout callout--success' : 'callout';
    const box = el('div', cls);
    const p = el('p', 'text-sm', c.text);
    p.style.margin = '0';
    box.append(p);
    host.append(box);
  }
}

async function handleHabitAction(msg: HostMessage, successMsg: string): Promise<void> {
  try {
    const res = await sendHostMessage<{ ok: boolean; snapshot: HostSnapshot }>(msg);
    snapshot = res.snapshot;
    renderAll();
    PluginAPI.showSnack({ msg: successMsg, type: 'SUCCESS' });
  } catch (err) {
    PluginAPI.showSnack({ msg: `Habit action failed: ${String(err)}`, type: 'ERROR' });
  }
}

function buildHabitsTable(items: AnalyticsResult['charts']['habits']['items']): HTMLElement {
  const wrap = el('div', 'ti-table-scroll');
  const table = el('table', 'ti-table');
  const hr = el('tr');
  for (const lbl of ['Habit', 'Status', 'Active Days', 'Total', 'Streak / Best', 'Avg Focus (On / Off)', 'Delta', '']) {
    hr.append(el('th', '', lbl));
  }
  const thead = el('thead');
  thead.append(hr);
  const tbody = el('tbody');
  for (const h of items) {
    const tr = el('tr');
    const totalLabel = h.isStopwatch ? formatDurationSeconds(h.totalValue * 60) : String(h.totalValue);
    const onLabel = h.avgFocusOnActiveMin !== null ? formatDurationSeconds(h.avgFocusOnActiveMin * 60) : '—';
    const offLabel = h.avgFocusOnInactiveMin !== null ? formatDurationSeconds(h.avgFocusOnInactiveMin * 60) : '—';
    const deltaLabel = h.focusDeltaMin !== null ? `${h.focusDeltaMin > 0 ? '+' : ''}${h.focusDeltaMin}m` : '—';

    const statusTd = el('td');
    statusTd.append(el('span', 'chip text-sm', h.isEnabled ? 'Active' : 'Disabled'));

    const actionTd = el('td');
    const delBtn = el('button', 'btn-icon btn-danger');
    delBtn.type = 'button';
    delBtn.title = `Delete "${h.title}"`;
    delBtn.setAttribute('aria-label', `Delete ${h.title}`);
    const icon = el('span', 'material-icons', 'delete');
    icon.setAttribute('aria-hidden', 'true');
    delBtn.append(icon);
    delBtn.addEventListener('click', () => {
      void handleHabitAction({ type: 'deleteHabit', habitId: h.id }, `Deleted habit "${h.title}".`);
    });
    actionTd.append(delBtn);

    tr.append(
      el('td', '', h.title),
      statusTd,
      el('td', '', String(h.activeDays)),
      el('td', '', totalLabel),
      el('td', '', `${h.currentStreak} / ${h.bestStreak}`),
      el('td', '', `${onLabel} / ${offLabel}`),
      el('td', '', deltaLabel),
      actionTd,
    );
    tbody.append(tr);
  }
  table.append(thead, tbody);
  wrap.append(table);
  return wrap;
}

function renderHabitsCard(
  host: HTMLElement,
  res: AnalyticsResult,
  theme: ReturnType<typeof readThemeFromCss>,
  isDedicatedTab: boolean,
): void {
  const items = res.charts.habits.items;
  const disabledCount = items.filter((h) => !h.isEnabled).length;
  const card = el('div', 'card ti-span-12');
  const head = el('div', 'ti-card-head');
  const titleGroup = el('div', 'row');
  titleGroup.append(
    el('h2', '', 'Habits & Focus Correlation'),
    el('span', 'chip text-sm', `${items.length} habit${items.length === 1 ? '' : 's'}`),
  );
  const actions = el('div', 'row');
  if (disabledCount > 0) {
    const rmBtn = el('button', 'btn-outline', `Remove disabled (${disabledCount})`);
    rmBtn.type = 'button';
    rmBtn.addEventListener('click', () => {
      void handleHabitAction({ type: 'deleteDisabledHabits' }, `Removed ${disabledCount} disabled habit${disabledCount === 1 ? '' : 's'}.`);
    });
    actions.append(rmBtn);
  }
  if (!isDedicatedTab) {
    const manageBtn = el('button', 'btn-text', 'Open Habits tab');
    manageBtn.type = 'button';
    manageBtn.addEventListener('click', () => {
      if (!snapshot) return;
      snapshot.prefs.activeTab = 'habits';
      renderAll();
      void savePrefs();
    });
    actions.append(manageBtn);
  }
  head.append(titleGroup, actions);
  card.append(head);

  if (items.length === 0) {
    card.append(el('p', 'text-muted text-sm', 'No Simple Counters / Habits logged yet. Track habits in Super Productivity to save them long-term and compare them with your focus time.'));
  } else {
    const box = el('div', isDedicatedTab ? 'ti-chart-box ti-chart-box--tall' : 'ti-chart-box');
    card.append(box);
    mountedChartMap.set('habits', chartAdapter.mountHabits(box, res.charts.habits, theme));
    card.append(buildHabitsTable(items));
  }
  host.append(card);

  if (isDedicatedTab && snapshot && snapshot.store.deletedHabitIds.length > 0) {
    const deletedCard = el('div', 'card ti-span-12');
    const delHead = el('div', 'ti-card-head');
    delHead.append(
      el('h2', '', 'Deleted / Ignored Habits'),
      el('span', 'chip text-sm', String(snapshot.store.deletedHabitIds.length)),
    );
    const list = el('ul', 'list');
    for (const id of snapshot.store.deletedHabitIds) {
      const li = el('li', 'list-item');
      li.append(el('span', 'grow text-sm', id));
      const restoreBtn = el('button', 'btn-outline', 'Restore');
      restoreBtn.type = 'button';
      restoreBtn.addEventListener('click', () => {
        void handleHabitAction({ type: 'restoreHabit', habitId: id }, `Restored habit "${id}".`);
      });
      li.append(restoreBtn);
      list.append(li);
    }
    deletedCard.append(delHead, el('p', 'text-muted text-sm', 'Deleted habits are suppressed across syncs and devices. Restore one to resume tracking it.'), list);
    host.append(deletedCard);
  }
}

function renderCharts(res: AnalyticsResult, toggles: VisualToggles): void {
  disposeCharts();
  const host = $('tiCharts');
  host.replaceChildren();
  const theme = readThemeFromCss();

  if (snapshot?.prefs.activeTab === 'habits') {
    renderHabitsCard(host, res, theme, true);
    return;
  }

  const makeChartCard = (title: string, spanCls: string, boxCls: string, badge?: string): HTMLElement => {
    const card = el('div', `card ${spanCls}`);
    const head = el('div', 'ti-card-head');
    head.append(el('h2', '', title));
    if (badge) head.append(el('span', 'chip text-sm', badge));
    const box = el('div', `ti-chart-box ${boxCls}`);
    card.append(head, box);
    host.append(card);
    return box;
  };

  if (toggles.showChartGantt) {
    const title = snapshot?.prefs.activeTab === 'today' ? 'Daily Timeline (Gantt)' : '7-Day Timeline (Gantt)';
    const badge = res.charts.gantt.isLive ? 'Live' : res.charts.gantt.segments.length === 0 ? (res.hasDailyOnlyDays ? 'Daily total only' : 'No sessions yet') : undefined;
    const box = makeChartCard(title, 'ti-span-12', res.charts.gantt.rows.length > 1 ? 'ti-chart-box--tall' : 'ti-chart-box--compact', badge);
    if (res.charts.gantt.segments.length === 0) {
      const note = res.hasDailyOnlyDays
        ? 'No start/end timestamps exist for this day — Super Productivity only stores daily totals retroactively. Timeline blocks appear automatically as you start, pause, or switch tasks with TimeQuantum installed.'
        : 'No sessions recorded yet. Start a task timer (or pause & resume if one was already running when you installed the plugin) to see blocks here.';
      box.replaceChildren(el('p', 'text-muted text-sm', note));
      box.style.height = 'auto';
      box.style.minHeight = '64px';
    } else {
      mountedChartMap.set('gantt', chartAdapter.mountGantt(box, res.charts.gantt, theme));
    }
  }

  if (toggles.showChartDailyBars) {
    const modeLabel = snapshot?.prefs.groupBy === 'tag' ? 'by Tag' : snapshot?.prefs.groupBy === 'task' ? 'by Task' : 'by Project';
    mountedChartMap.set('dailyBars', chartAdapter.mountDailyBars(makeChartCard(`Daily Focus (${modeLabel})`, 'ti-span-12', 'ti-chart-box'), res.charts.dailyBars, theme));
  }

  if (toggles.showChartHistograms) {
    mountedChartMap.set('sessionHistogram', chartAdapter.mountHistogram(makeChartCard('Session Length Distribution', 'ti-span-6', 'ti-chart-box--compact'), res.charts.sessionHistogram, theme));
    mountedChartMap.set('breakHistogram', chartAdapter.mountHistogram(makeChartCard('Break Length Distribution', 'ti-span-6', 'ti-chart-box--compact'), res.charts.breakHistogram, theme));
  }

  if (toggles.showChartHourHeatmap) {
    mountedChartMap.set('hourHeatmap', chartAdapter.mountHourHeatmap(makeChartCard('Hour-of-Day Productivity Heatmap', 'ti-span-12', 'ti-chart-box'), res.charts.hourHeatmap, theme));
  }

  if (toggles.showChartMonthCalendar && snapshot?.prefs.activeTab === 'month') {
    mountedChartMap.set('monthCalendar', chartAdapter.mountMonthCalendar(makeChartCard(`Monthly Calendar (${res.charts.monthCalendar.month})`, 'ti-span-12', 'ti-chart-box'), res.charts.monthCalendar, theme));
  }

  if (toggles.showChartYearOverview && snapshot?.prefs.activeTab === 'year') {
    mountedChartMap.set('yearMonthlyBars', chartAdapter.mountYearMonthlyBars(makeChartCard(`Monthly Totals (${res.charts.yearOverview.year})`, 'ti-span-12', 'ti-chart-box'), res.charts.yearOverview, theme));
    mountedChartMap.set('yearCalendar', chartAdapter.mountYearCalendar(makeChartCard(`Full-Year Calendar (${res.charts.yearOverview.year})`, 'ti-span-12', 'ti-chart-box--compact'), res.charts.yearOverview, theme));
  }

  if (toggles.showChartFocusRatio) {
    mountedChartMap.set('focusRatio', chartAdapter.mountFocusRatio(makeChartCard('Focus Ratio (Time Split)', 'ti-span-6', 'ti-chart-box'), res.charts.focusRatio, theme));
  }

  if (toggles.showChartTopTasks) {
    const box = makeChartCard('Top Time Sinks', 'ti-span-6', 'ti-chart-box');
    if (res.charts.topTasks.items.length === 0) {
      box.replaceChildren(el('p', 'text-muted text-sm', 'No tracked time in this period yet.'));
      box.style.height = 'auto';
    } else {
      mountedChartMap.set('topTasks', chartAdapter.mountTopTasks(box, res.charts.topTasks, theme));
    }
  }

  if (toggles.showChartFocusTrend) {
    mountedChartMap.set('focusTrend', chartAdapter.mountFocusTrend(makeChartCard('Focus vs. Fragmentation Trend', 'ti-span-12', 'ti-chart-box'), res.charts.focusTrend, theme));
  }

  if (toggles.showChartFatigueCurve) {
    const fc = res.charts.fatigueCurve;
    const badgeParts: string[] = [];
    if (fc.avgBreakAfterDeepMin !== null) badgeParts.push(`After deep: ${fc.avgBreakAfterDeepMin}m break`);
    if (fc.avgBreakAfterShallowMin !== null) badgeParts.push(`After shallow: ${fc.avgBreakAfterShallowMin}m`);
    mountedChartMap.set('fatigueCurve', chartAdapter.mountFatigueCurve(makeChartCard('Break Timing & Fatigue Curve', 'ti-span-6', 'ti-chart-box', badgeParts.join(' · ') || undefined), fc, theme));
  }

  if (toggles.showChartWorkdayDrift) {
    const box = makeChartCard('Workday Start / End Drift', 'ti-span-6', 'ti-chart-box');
    if (res.charts.workdayDrift.labels.length === 0) {
      box.replaceChildren(el('p', 'text-muted text-sm', 'No workday start/end timestamps available in this period yet.'));
      box.style.height = 'auto';
    } else {
      mountedChartMap.set('workdayDrift', chartAdapter.mountWorkdayDrift(box, res.charts.workdayDrift, theme));
    }
  }

  if (toggles.showChartHabits) {
    renderHabitsCard(host, res, theme, false);
  }

  if (toggles.showChartEstimateAccuracy) {
    const badge = res.charts.estimateAccuracy.items.length > 0 ? `Avg ${res.charts.estimateAccuracy.overallVariancePct > 0 ? '+' : ''}${res.charts.estimateAccuracy.overallVariancePct}%` : 'No estimates';
    const card = el('div', 'card ti-span-12');
    const head = el('div', 'ti-card-head');
    head.append(el('h2', '', 'Estimate vs. Actual Accuracy'), el('span', 'chip text-sm', badge));
    card.append(head);
    if (res.charts.estimateAccuracy.items.length > 0) {
      const box = el('div', 'ti-chart-box');
      card.append(box);
      mountedChartMap.set('estimateAccuracy', chartAdapter.mountEstimateAccuracy(box, res.charts.estimateAccuracy, theme));
    } else {
      card.append(el('p', 'text-muted text-sm', 'Add time estimates to tasks in this period to compare estimated vs. actual time.'));
    }
    host.append(card);
  }
}

function renderActivityLog(res: AnalyticsResult, toggles: VisualToggles): void {
  const hidden = !toggles.showChartActivityLog || snapshot?.prefs.activeTab === 'habits';
  const logKey = hidden
    ? null
    : res.activityLog.map((e) => [
        e.dayKey,
        formatClockTime(e.startSec),
        e.kind === 'live' ? 'now' : formatClockTime(e.endSec),
        formatHoursMinutes(e.durationSec),
        e.title,
        e.projectName,
        e.projectColor,
        e.kind,
      ]);
  if (!shouldUpdateSection('activityLog', logKey)) return;
  const host = $('tiActivityLog');
  if (hidden) {
    host.classList.add('hidden');
    host.replaceChildren();
    return;
  }
  host.classList.remove('hidden');
  host.replaceChildren();

  const head = el('div', 'ti-card-head');
  head.append(el('h2', '', 'Activity Breakdown'), el('span', 'chip text-sm', `${res.activityLog.length} entr${res.activityLog.length === 1 ? 'y' : 'ies'}`));
  host.append(head);

  if (res.activityLog.length === 0) {
    host.append(el('p', 'text-muted text-sm', 'No timestamped sessions recorded in this period yet. Start tracking a task to populate this breakdown.'));
    return;
  }

  const wrap = el('div', 'ti-table-scroll');
  const table = el('table', 'ti-table');
  const headRow = el('tr');
  for (const label of ['Date', 'Time', 'Activity', 'Project', 'Type', 'Duration']) {
    headRow.append(el('th', label === 'Duration' ? 'ti-log-dur' : '', label));
  }
  const thead = el('thead');
  thead.append(headRow);
  table.append(thead);

  const tbody = el('tbody');
  let prevDay = '';
  for (const entry of res.activityLog) {
    const tr = el('tr', entry.kind === 'break' ? 'ti-log-row--break' : entry.kind === 'idle' ? 'ti-log-row--idle' : entry.kind === 'live' ? 'ti-log-row--live' : '');
    const dateTd = el('td');
    if (entry.dayKey !== prevDay) {
      prevDay = entry.dayKey;
      const [, mStr, dStr] = entry.dayKey.split('-');
      dateTd.append(el('div', 'ti-log-date-month', MONTH_SHORT[Math.max(0, Number(mStr) - 1)] || mStr), el('div', 'ti-log-date-day', String(Number(dStr))));
    }
    const timeTd = el('td', 'ti-log-time', `${formatClockTime(entry.startSec)} – ${entry.kind === 'live' ? 'now' : formatClockTime(entry.endSec)}`);
    const actTd = el('td');
    if (entry.kind === 'live') actTd.append(el('span', 'ti-live-dot'));
    actTd.append(document.createTextNode(entry.title));
    const projTd = el('td');
    if (entry.projectName !== '—') {
      const dot = el('span', 'ti-log-dot');
      dot.style.background = entry.projectColor;
      projTd.append(dot);
    }
    projTd.append(document.createTextNode(entry.projectName));
    const typeTd = el('td');
    typeTd.append(el('span', 'chip text-sm', entry.kind === 'work' ? 'Work' : entry.kind === 'live' ? 'Live' : entry.kind === 'break' ? 'Break' : 'Idle'));
    tr.append(dateTd, timeTd, actTd, projTd, typeTd, el('td', 'ti-log-dur', formatHoursMinutes(entry.durationSec)));
    tbody.append(tr);
  }
  table.append(tbody);
  wrap.append(table);
  host.append(wrap);
}

function renderReportCard(res: AnalyticsResult, toggles: VisualToggles): void {
  const hidden = !toggles.showInsightMarkdownReport || snapshot?.prefs.activeTab === 'habits';
  if (!shouldUpdateSection('reportCard', hidden ? null : res.insights.markdownReport)) return;
  const host = $('tiReportCard');
  if (hidden) {
    host.classList.add('hidden');
    host.replaceChildren();
    return;
  }
  host.classList.remove('hidden');
  host.replaceChildren();

  const head = el('div', 'ti-card-head');
  head.append(el('h2', '', 'Markdown Summary Report'));
  const copyBtn = el('button', 'btn-outline', 'Copy Markdown');
  copyBtn.type = 'button';
  copyBtn.addEventListener('click', async () => {
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(res.insights.markdownReport);
      } else {
        const ta = el('textarea');
        ta.value = res.insights.markdownReport;
        document.body.append(ta);
        ta.select();
        document.execCommand('copy');
        ta.remove();
      }
      PluginAPI.showSnack({ msg: 'Markdown report copied to clipboard.', type: 'SUCCESS' });
    } catch {
      PluginAPI.showSnack({ msg: 'Could not copy report automatically.', type: 'WARNING' });
    }
  });
  head.append(copyBtn);

  const pre = el('pre', 'text-sm', res.insights.markdownReport);
  pre.style.margin = '0';
  pre.style.whiteSpace = 'pre-wrap';
  host.append(head, pre);
}

function renderAll(): void {
  if (!snapshot || !spData) return;
  lastSectionKeys.clear();
  syncToolbarUi();
  lastResult = computeCurrentAnalytics();
  if (!lastResult) return;
  const toggles = (snapshot.prefs || DEFAULT_PREFS).toggles;

  updateStatusText();
  renderBanners(lastResult);
  renderLiveBanner();
  renderKpis(lastResult, toggles);
  renderCallouts(lastResult, toggles);
  renderCharts(lastResult, toggles);
  renderActivityLog(lastResult, toggles);
  renderReportCard(lastResult, toggles);
  lastStructuralSignature = structuralSignatureFromResult(lastResult);
  syncLiveTimer();
}

function syncLiveTimer(): void {
  if (liveTimer !== null) {
    clearInterval(liveTimer);
    liveTimer = null;
  }
  if (isViewVisible() && snapshot?.store.activeSession && snapshot.prefs.activeTab === 'today' && anchorDay === snapshot.dayContext.todayStr) {
    liveTimer = setInterval(renderLiveBanner, LIVE_BANNER_INTERVAL_MS);
  }
}

async function savePrefs(): Promise<void> {
  if (!snapshot) return;
  try {
    await sendHostMessage({ type: 'savePrefs', prefs: snapshot.prefs });
  } catch (err) {
    PluginAPI.showSnack({ msg: `Failed to save preferences: ${String(err)}`, type: 'ERROR' });
  }
}

function buildCustomizeDialog(): void {
  if (!snapshot) return;
  const fill = (containerId: string, defs: ReadonlyArray<[keyof VisualToggles, string]>) => {
    const container = $(containerId);
    container.replaceChildren();
    for (const [key, label] of defs) {
      const wrap = el('label');
      const cb = el('input');
      cb.type = 'checkbox';
      cb.checked = snapshot!.prefs.toggles[key];
      cb.addEventListener('change', () => {
        if (!snapshot) return;
        snapshot.prefs.toggles[key] = cb.checked;
        renderAll();
        void savePrefs();
      });
      wrap.append(cb, document.createTextNode(label));
      container.append(wrap);
    }
  };
  fill('tiChartToggles', CHART_TOGGLE_DEFS);
  fill('tiInsightToggles', INSIGHT_TOGGLE_DEFS);
  const idleInput = $<HTMLInputElement>('tiHoverIdleSeconds');
  idleInput.value = String(snapshot.prefs.hoverIdleRefreshSeconds);
  idleInput.onchange = () => {
    if (!snapshot) return;
    const raw = Number(idleInput.value);
    const clamped = Number.isFinite(raw) ? Math.min(3600, Math.max(0, Math.round(raw))) : DEFAULT_PREFS.hoverIdleRefreshSeconds;
    snapshot.prefs.hoverIdleRefreshSeconds = clamped;
    idleInput.value = String(clamped);
    void savePrefs();
  };
}

function stepAnchorDay(direction: -1 | 1): void {
  if (!snapshot) return;
  const tab = snapshot.prefs.activeTab;
  if (tab === 'today') anchorDay = addDays(anchorDay, direction);
  else if (tab === 'week') anchorDay = addDays(anchorDay, 7 * direction);
  else if (tab === 'year') anchorDay = `${Number(anchorDay.slice(0, 4)) + direction}-01-01`;
  else {
    const [y, m] = anchorDay.split('-').map(Number);
    const next = new Date(y, m - 1 + direction, 1);
    anchorDay = `${next.getFullYear()}-${String(next.getMonth() + 1).padStart(2, '0')}-01`;
  }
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

  $('tiPrevBtn').addEventListener('click', () => stepAnchorDay(-1));
  $('tiNextBtn').addEventListener('click', () => stepAnchorDay(1));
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
  $('tiCustomizeBtn').addEventListener('click', () => {
    buildCustomizeDialog();
    $<HTMLDialogElement>('tiCustomizeDialog').showModal();
  });
  $('tiBackupBtn').addEventListener('click', () => {
    if (snapshot) {
      $('tiBackupMeta').textContent = `Stored: ${snapshot.store.sessions.length} raw sessions, ${Object.keys(snapshot.store.summaries).length} rolled-up month(s). Oldest raw month: ${snapshot.store.oldestSessionMonth || 'none'}.`;
    }
    $('tiBackupMsg').textContent = '';
    $<HTMLDialogElement>('tiBackupDialog').showModal();
  });
  $('tiBackupCloseBtn').addEventListener('click', () => $<HTMLDialogElement>('tiBackupDialog').close());

  $('tiExportJsonBtn').addEventListener('click', async () => {
    try {
      const payload = await sendHostMessage<BackupPayload>({ type: 'exportBackup' });
      const filename = `time-quantum-backup-${snapshot?.dayContext.todayStr || 'export'}.json`;
      await downloader.download(filename, serializeBackupJson(payload), 'application/json');
      $('tiBackupMsg').textContent = `Exported ${payload.sessions.length} sessions to ${filename}.`;
    } catch (err) {
      $('tiBackupMsg').textContent = `Export failed: ${String(err)}`;
    }
  });

  $('tiExportCsvBtn').addEventListener('click', async () => {
    if (!snapshot) return;
    try {
      const csv = buildSessionsCsv(snapshot.store.sessions, snapshot.store.taskTitles, snapshot.store.projectTitles, snapshot.dayContext.startOfNextDayDiffMs);
      const filename = `time-quantum-sessions-${snapshot.dayContext.todayStr}.csv`;
      await downloader.download(filename, csv, 'text/csv');
      $('tiBackupMsg').textContent = `Exported ${snapshot.store.sessions.length} rows to ${filename}.`;
    } catch (err) {
      $('tiBackupMsg').textContent = `CSV export failed: ${String(err)}`;
    }
  });

  $('tiImportFile').addEventListener('change', async (e) => {
    const input = e.target as HTMLInputElement;
    const file = input.files?.[0];
    if (!file) return;
    try {
      const res = await sendHostMessage<{ ok: boolean; addedSessions: number; snapshot: HostSnapshot }>({
        type: 'importBackup',
        payload: parseBackupJson(await file.text()),
      });
      snapshot = res.snapshot;
      renderAll();
      $('tiBackupMsg').textContent = `Imported! Added ${res.addedSessions} new session(s) after deduplication.`;
    } catch (err) {
      $('tiBackupMsg').textContent = `Import failed: ${String(err)}`;
    } finally {
      input.value = '';
    }
  });

  $('tiPruneBtn').addEventListener('click', async () => {
    try {
      const res = await sendHostMessage<{ ok: boolean; rolledUp: number; snapshot: HostSnapshot }>({ type: 'pruneNow' });
      snapshot = res.snapshot;
      renderAll();
      $('tiBackupMsg').textContent = `Rolled up ${res.rolledUp} expired session(s) into monthly summaries.`;
    } catch (err) {
      $('tiBackupMsg').textContent = `Rollup failed: ${String(err)}`;
    }
  });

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
    disposeCharts();
  });
}

function observeThemeChanges(): void {
  if (typeof MutationObserver === 'undefined') return;
  let lastKey = '';
  const checkTheme = () => {
    const t = readThemeFromCss();
    const key = `${t.isDark}|${t.bg}|${t.cardBg}|${t.text}|${t.primary}`;
    if (key !== lastKey && lastResult && snapshot) {
      lastKey = key;
      renderCharts(lastResult, snapshot.prefs.toggles);
      lastStructuralSignature = structuralSignatureFromResult(lastResult);
    }
  };
  const t0 = readThemeFromCss();
  lastKey = `${t0.isDark}|${t0.bg}|${t0.cardBg}|${t0.text}|${t0.primary}`;

  themeObserver?.disconnect();
  themeObserver = new MutationObserver(checkTheme);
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
