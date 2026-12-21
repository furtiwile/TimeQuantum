import type { PluginAPI as PluginAPIType } from '@super-productivity/plugin-api';
import {
  BackupPayload,
  DEFAULT_CONFIG,
  DEFAULT_PREFS,
  HostMessage,
  HostSnapshot,
  ViewTab,
  VisualToggles,
} from './types';
import {
  AnalyticsResult,
  SpDataInput,
  addDays,
  computeAnalytics,
  formatClockFromMinutes,
} from './analytics';
import { ChartHandle, createEChartsAdapter, readThemeFromCss } from './charts';
import {
  buildSessionsCsv,
  parseBackupJson,
  serializeBackupJson,
  triggerDownload,
} from './export';

declare const PluginAPI: PluginAPIType;

// ---------------------------------------------------------------------------
// Constants & module state
// ---------------------------------------------------------------------------

const HOST_MESSAGE_TIMEOUT_MS = 15_000;
const LIVE_BANNER_INTERVAL_MS = 15_000;
const DATA_CHANGED_THROTTLE_MS = 3_000;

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
];

const INSIGHT_TOGGLE_DEFS: ReadonlyArray<[keyof VisualToggles, string]> = [
  ['showInsightContextSwitches', 'Context-switch counter'],
  ['showInsightDeepWork', 'Deep-work & longest session KPI'],
  ['showInsightCallouts', 'Smart coaching callouts'],
  ['showInsightPeriodComparison', 'Period-over-period delta'],
  ['showInsightWorkdaySpan', 'Workday span & consistency'],
  ['showInsightMarkdownReport', 'Markdown summary report card'],
];

const chartAdapter = createEChartsAdapter();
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

function $<T extends HTMLElement = HTMLElement>(id: string): T {
  return document.getElementById(id) as T;
}

function sendHostMessage<T = unknown>(message: HostMessage): Promise<T> {
  return new Promise((resolve, reject) => {
    const messageId = `${Date.now()}-${Math.random().toString(36).slice(2)}`;
    const timeout = setTimeout(() => {
      window.removeEventListener('message', handler);
      reject(new Error('Host message timeout'));
    }, HOST_MESSAGE_TIMEOUT_MS);

    function handler(event: MessageEvent) {
      if (event.source !== window.parent) return;
      if (!event.data || event.data.messageId !== messageId) return;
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

function fmtDurSec(sec: number): string {
  const totalMin = Math.round(sec / 60);
  const h = Math.floor(totalMin / 60);
  const m = totalMin % 60;
  if (h <= 0) return `${m}m`;
  if (m === 0) return `${h}h`;
  return `${h}h ${m}m`;
}

function disposeCharts(): void {
  for (const handle of mountedChartMap.values()) {
    handle.dispose();
  }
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

async function fetchAllData(isBackgroundRefresh = false): Promise<void> {
  const [hostSnap, tasks, archivedTasks, projects, tags, appState] = await Promise.all([
    sendHostMessage<HostSnapshot>({ type: 'getSnapshot' }),
    PluginAPI.getTasks().catch(() => []),
    PluginAPI.getArchivedTasks().catch(() => []),
    PluginAPI.getAllProjects().catch(() => []),
    PluginAPI.getAllTags().catch(() => []),
    PluginAPI.getAppState().catch(() => null),
  ]);

  snapshot = hostSnap;
  if (!anchorDay) {
    anchorDay = hostSnap.dayContext.todayStr;
  }

  const rawState = appState as unknown as Record<string, any> | null;
  const workCtx = rawState?.workContext || rawState?.tag?.entities?.TODAY || null;

  spData = {
    tasks,
    archivedTasks,
    projects: projects as SpDataInput['projects'],
    tags,
    workContextWorkStart: workCtx?.workStart,
    workContextWorkEnd: workCtx?.workEnd,
    workContextBreakTime: workCtx?.breakTime,
    workContextBreakNr: workCtx?.breakNr,
  };

  if (isBackgroundRefresh) {
    const cfg = snapshot.config || DEFAULT_CONFIG;
    const prefs = snapshot.prefs || DEFAULT_PREFS;
    const nextRes = computeAnalytics(snapshot.store, spData, cfg, {
      tab: prefs.activeTab,
      anchorDay,
      groupBy: prefs.groupBy,
      selectedProjectId: prefs.selectedProjectId,
      selectedTagId: prefs.selectedTagId,
      startOfNextDayDiffMs: snapshot.dayContext.startOfNextDayDiffMs,
      nowMs: Date.now(),
    });
    const nextStructSig = structuralSignatureFromResult(nextRes);
    if (nextStructSig === lastStructuralSignature && mountedChartMap.size > 0) {
      // In-place update: keeps every canvas mounted so there is zero flicker or scroll jump
      lastResult = nextRes;
      const devCount = snapshot.store.deviceCount;
      $('tiStatus').textContent = `${snapshot.store.sessions.length} logged sessions · ${devCount} device${devCount === 1 ? '' : 's'} synced`;
      renderBanners(nextRes);
      renderLiveBanner();
      renderKpis(nextRes, prefs.toggles);
      renderCallouts(nextRes, prefs.toggles);
      updateMountedChartsInPlace(nextRes);
      renderActivityLog(nextRes, prefs.toggles);
      renderReportCard(nextRes, prefs.toggles);
      syncLiveTimer();
      return;
    }

    const prevScrollY = window.scrollY;
    populateFilterSelects();
    renderAll();
    if (prevScrollY > 0) {
      requestAnimationFrame(() => window.scrollTo(0, prevScrollY));
    }
    return;
  }

  populateFilterSelects();
  renderAll();
}

/**
 * Tracks only structural layout changes (tab, filters, toggles, empty-vs-populated
 * card states, theme). When unchanged, background refreshes update every mounted
 * ECharts instance in place via `.update()` without rebuilding `#tiCharts`.
 */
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
  };
  for (const [key, handle] of mountedChartMap.entries()) {
    if (key in dataByKey) {
      handle.update(dataByKey[key], theme);
    }
  }
}

function populateFilterSelects(): void {
  if (!snapshot || !spData) return;
  const prefs = snapshot.prefs;

  const projSel = $<HTMLSelectElement>('tiProjectFilter');
  const prevProj = prefs.selectedProjectId;
  projSel.replaceChildren(new Option('All Projects', 'all'));
  for (const p of spData.projects) {
    projSel.append(new Option(p.title || p.id, p.id));
  }
  projSel.value = Array.from(projSel.options).some((o) => o.value === prevProj) ? prevProj : 'all';

  const tagSel = $<HTMLSelectElement>('tiTagFilter');
  const prevTag = prefs.selectedTagId;
  tagSel.replaceChildren(new Option('All Tags', 'all'));
  for (const t of spData.tags) {
    tagSel.append(new Option(t.title || t.id, t.id));
  }
  tagSel.value = Array.from(tagSel.options).some((o) => o.value === prevTag) ? prevTag : 'all';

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
  } else if (tab === 'month') {
    label.textContent = anchorDay.slice(0, 7);
  } else {
    label.textContent = anchorDay.slice(0, 4);
  }
}

function renderKpis(res: AnalyticsResult, toggles: VisualToggles): void {
  const host = $('tiKpis');
  host.replaceChildren();

  const addCard = (label: string, value: string, sub: string) => {
    const card = el('div', 'card');
    card.append(el('div', 'text-muted text-sm', label), el('div', 'ti-kpi-value', value), el('div', 'ti-kpi-sub', sub));
    host.append(card);
  };

  const t = res.totals;
  const cmp = res.insights.periodComparison;

  let workSub = `${t.sessionCount} logged sessions`;
  if (toggles.showInsightPeriodComparison && cmp.workDeltaPct !== null) {
    const sign = cmp.workDeltaPct > 0 ? '+' : '';
    workSub = `${sign}${cmp.workDeltaPct}% vs previous period`;
  }
  addCard('Total Focus Time', fmtDurSec(t.workSec), workSub);

  const avgLabel = cmp.onlyActiveDaysUsed
    ? `${t.activeDays} active day${t.activeDays === 1 ? '' : 's'} (≥${cmp.minActiveDayMinutes}m)`
    : `${t.totalDays} calendar day${t.totalDays === 1 ? '' : 's'}`;
  addCard('Avg Daily Focus', fmtDurSec(t.avgDailyMin * 60), avgLabel);

  addCard('Avg Break', t.breakCount > 0 ? fmtDurSec(t.avgBreakSec) : '—', `${t.breakCount} break${t.breakCount === 1 ? '' : 's'} · ${fmtDurSec(t.breakSec)} total`);

  if (toggles.showInsightDeepWork) {
    addCard(
      'Deep Work',
      res.hasSessionData ? `${res.insights.deepWorkPct}%` : '—',
      `Longest: ${res.hasSessionData ? fmtDurSec(res.insights.longestSessionSec) : '—'}`,
    );
  }

  if (toggles.showInsightContextSwitches) {
    addCard(
      'Context Switches',
      res.hasSessionData ? String(res.insights.taskSwitches) : '—',
      res.hasSessionData ? `${res.insights.switchesPerHour}/hr · ${res.insights.projectSwitches} project switches` : 'Needs session logs',
    );
  }

  if (toggles.showInsightWorkdaySpan) {
    const span = res.insights.workdaySpan;
    const spanText =
      span.avgStartMin !== null && span.avgEndMin !== null
        ? `${formatClockFromMinutes(span.avgStartMin)}–${formatClockFromMinutes(span.avgEndMin)}`
        : '—';
    const subParts: string[] = [];
    if (span.consistencyScore !== null) subParts.push(`Consistency ${span.consistencyScore}/100`);
    if (span.eveningSpilloverSec > 0) subParts.push(`After 19:00: ${fmtDurSec(span.eveningSpilloverSec)}`);
    addCard('Workday Span', spanText, subParts.join(' · ') || `${span.daysSampled} day${span.daysSampled === 1 ? '' : 's'} sampled`);
  }
}

function renderBanners(res: AnalyticsResult): void {
  if (!snapshot) return;
  const host = $('tiBanners');
  host.replaceChildren();

  if (res.hasDailyOnlyDays) {
    const box = el('div', 'callout');
    box.append(
      el(
        'p',
        'text-sm',
        `${res.dailyOnlyDayCount} day${res.dailyOnlyDayCount === 1 ? '' : 's'} in this view show daily totals only (recorded before TimeQuantum was installed or on a device without the plugin).`,
      ),
    );
    host.append(box);
  }

  if (snapshot.store.pendingRollupCount > 0) {
    const box = el('div', 'callout callout--warning');
    box.append(
      el(
        'p',
        'text-sm',
        `${snapshot.store.pendingRollupCount} older session${snapshot.store.pendingRollupCount === 1 ? '' : 's'} are approaching the ${snapshot.config.retentionMonths}-month retention rollup. Open Export / Backup to save a raw JSON archive.`,
      ),
    );
    host.append(box);
  }
}

function renderLiveBanner(): void {
  const banner = $('tiLiveBanner');
  if (!snapshot?.store.activeSession || snapshot.prefs.activeTab !== 'today' || anchorDay !== snapshot.dayContext.todayStr) {
    banner.classList.add('hidden');
    return;
  }
  const active = snapshot.store.activeSession;
  const elapsedSec = Math.max(0, Math.round((Date.now() - active.startMs) / 1000));
  banner.classList.remove('hidden');
  banner.replaceChildren();
  const p = el('p', 'text-sm');
  p.style.margin = '0';
  const dot = el('span', 'ti-live-dot');
  p.append(dot, document.createTextNode(`Tracking live: ${active.taskTitle || 'Current task'} — ${fmtDurSec(elapsedSec)} elapsed`));
  banner.append(p);
}

function renderCallouts(res: AnalyticsResult, toggles: VisualToggles): void {
  const host = $('tiCallouts');
  host.replaceChildren();
  if (!toggles.showInsightCallouts || res.insights.callouts.length === 0) return;

  for (const c of res.insights.callouts) {
    const cls =
      c.level === 'warning' ? 'callout callout--warning' : c.level === 'success' ? 'callout callout--success' : 'callout';
    const box = el('div', cls);
    const p = el('p', 'text-sm', c.text);
    p.style.margin = '0';
    box.append(p);
    host.append(box);
  }
}

function renderCharts(res: AnalyticsResult, toggles: VisualToggles): void {
  disposeCharts();
  const host = $('tiCharts');
  host.replaceChildren();
  const theme = readThemeFromCss();

  const makeChartCard = (title: string, spanCls: string, boxCls: string, badge?: string): HTMLElement => {
    const card = el('div', `card ${spanCls}`);
    const head = el('div', 'ti-card-head');
    head.append(el('h2', '', title));
    if (badge) {
      head.append(el('span', 'chip text-sm', badge));
    }
    const box = el('div', `ti-chart-box ${boxCls}`);
    card.append(head, box);
    host.append(card);
    return box;
  };

  if (toggles.showChartGantt) {
    const title = snapshot?.prefs.activeTab === 'today' ? 'Daily Timeline (Gantt)' : '7-Day Timeline (Gantt)';
    const badge = res.charts.gantt.isLive
      ? 'Live'
      : res.charts.gantt.segments.length === 0
        ? res.hasDailyOnlyDays
          ? 'Daily total only'
          : 'No sessions yet'
        : undefined;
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
    const modeLabel =
      snapshot?.prefs.groupBy === 'tag'
        ? 'by Tag'
        : snapshot?.prefs.groupBy === 'task'
          ? 'by Task'
          : 'by Project';
    const title = `Daily Focus (${modeLabel})`;
    const box = makeChartCard(title, 'ti-span-12', 'ti-chart-box');
    mountedChartMap.set('dailyBars', chartAdapter.mountDailyBars(box, res.charts.dailyBars, theme));
  }

  if (toggles.showChartHistograms) {
    const sBox = makeChartCard('Session Length Distribution', 'ti-span-6', 'ti-chart-box--compact');
    mountedChartMap.set('sessionHistogram', chartAdapter.mountHistogram(sBox, res.charts.sessionHistogram, theme));
    const bBox = makeChartCard('Break Length Distribution', 'ti-span-6', 'ti-chart-box--compact');
    mountedChartMap.set('breakHistogram', chartAdapter.mountHistogram(bBox, res.charts.breakHistogram, theme));
  }

  if (toggles.showChartHourHeatmap) {
    const box = makeChartCard('Hour-of-Day Productivity Heatmap', 'ti-span-12', 'ti-chart-box');
    mountedChartMap.set('hourHeatmap', chartAdapter.mountHourHeatmap(box, res.charts.hourHeatmap, theme));
  }

  if (toggles.showChartMonthCalendar && snapshot?.prefs.activeTab === 'month') {
    const box = makeChartCard(`Monthly Calendar (${res.charts.monthCalendar.month})`, 'ti-span-12', 'ti-chart-box');
    mountedChartMap.set('monthCalendar', chartAdapter.mountMonthCalendar(box, res.charts.monthCalendar, theme));
  }

  if (toggles.showChartYearOverview && snapshot?.prefs.activeTab === 'year') {
    const mBox = makeChartCard(`Monthly Totals (${res.charts.yearOverview.year})`, 'ti-span-12', 'ti-chart-box');
    mountedChartMap.set('yearMonthlyBars', chartAdapter.mountYearMonthlyBars(mBox, res.charts.yearOverview, theme));
    const cBox = makeChartCard(`Full-Year Calendar (${res.charts.yearOverview.year})`, 'ti-span-12', 'ti-chart-box--compact');
    mountedChartMap.set('yearCalendar', chartAdapter.mountYearCalendar(cBox, res.charts.yearOverview, theme));
  }

  if (toggles.showChartFocusRatio) {
    const box = makeChartCard('Focus Ratio (Time Split)', 'ti-span-6', 'ti-chart-box');
    mountedChartMap.set('focusRatio', chartAdapter.mountFocusRatio(box, res.charts.focusRatio, theme));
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
    const box = makeChartCard('Focus vs. Fragmentation Trend', 'ti-span-12', 'ti-chart-box');
    mountedChartMap.set('focusTrend', chartAdapter.mountFocusTrend(box, res.charts.focusTrend, theme));
  }

  if (toggles.showChartFatigueCurve) {
    const fc = res.charts.fatigueCurve;
    const badgeParts: string[] = [];
    if (fc.avgBreakAfterDeepMin !== null) badgeParts.push(`After deep: ${fc.avgBreakAfterDeepMin}m break`);
    if (fc.avgBreakAfterShallowMin !== null) badgeParts.push(`After shallow: ${fc.avgBreakAfterShallowMin}m`);
    const box = makeChartCard(
      'Break Timing & Fatigue Curve',
      'ti-span-6',
      'ti-chart-box',
      badgeParts.join(' · ') || undefined,
    );
    mountedChartMap.set('fatigueCurve', chartAdapter.mountFatigueCurve(box, fc, theme));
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

  if (toggles.showChartEstimateAccuracy) {
    const badge = res.charts.estimateAccuracy.items.length > 0
      ? `Avg ${res.charts.estimateAccuracy.overallVariancePct > 0 ? '+' : ''}${res.charts.estimateAccuracy.overallVariancePct}%`
      : 'No estimates';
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

function fmtClockTime(epochSec: number): string {
  const d = new Date(epochSec * 1000);
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

function fmtHoursMinutes(sec: number): string {
  const totalMin = Math.round(sec / 60);
  const h = Math.floor(totalMin / 60);
  const m = totalMin % 60;
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
}

const MONTH_SHORT = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

function renderActivityLog(res: AnalyticsResult, toggles: VisualToggles): void {
  const host = $('tiActivityLog');
  if (!toggles.showChartActivityLog) {
    host.classList.add('hidden');
    host.replaceChildren();
    return;
  }

  host.classList.remove('hidden');
  host.replaceChildren();

  const head = el('div', 'ti-card-head');
  head.append(
    el('h2', '', 'Activity Breakdown'),
    el('span', 'chip text-sm', `${res.activityLog.length} entr${res.activityLog.length === 1 ? 'y' : 'ies'}`),
  );
  host.append(head);

  if (res.activityLog.length === 0) {
    host.append(
      el(
        'p',
        'text-muted text-sm',
        'No timestamped sessions recorded in this period yet. Start tracking a task to populate this breakdown.',
      ),
    );
    return;
  }

  const wrap = el('div', 'ti-table-scroll');
  const table = el('table', 'ti-table');
  const thead = el('thead');
  const headRow = el('tr');
  for (const label of ['Date', 'Time', 'Activity', 'Project', 'Type', 'Duration']) {
    const th = el('th', label === 'Duration' ? 'ti-log-dur' : '', label);
    headRow.append(th);
  }
  thead.append(headRow);
  table.append(thead);

  const tbody = el('tbody');
  let prevDay = '';
  for (const entry of res.activityLog) {
    const tr = el('tr', entry.kind === 'break' ? 'ti-log-row--break' : entry.kind === 'idle' ? 'ti-log-row--idle' : entry.kind === 'live' ? 'ti-log-row--live' : '');

    // Date cell: only print month/day on the first row of each day group
    const dateTd = el('td');
    if (entry.dayKey !== prevDay) {
      prevDay = entry.dayKey;
      const [, mStr, dStr] = entry.dayKey.split('-');
      const monthName = MONTH_SHORT[Math.max(0, Number(mStr) - 1)] || mStr;
      dateTd.append(el('div', 'ti-log-date-month', monthName), el('div', 'ti-log-date-day', String(Number(dStr))));
    }

    const timeTd = el('td', 'ti-log-time', `${fmtClockTime(entry.startSec)} – ${entry.kind === 'live' ? 'now' : fmtClockTime(entry.endSec)}`);

    const actTd = el('td');
    if (entry.kind === 'live') {
      actTd.append(el('span', 'ti-live-dot'));
    }
    actTd.append(document.createTextNode(entry.title));

    const projTd = el('td');
    if (entry.projectName !== '—') {
      const dot = el('span', 'ti-log-dot');
      dot.style.background = entry.projectColor;
      projTd.append(dot);
    }
    projTd.append(document.createTextNode(entry.projectName));

    const typeLabel = entry.kind === 'work' ? 'Work' : entry.kind === 'live' ? 'Live' : entry.kind === 'break' ? 'Break' : 'Idle';
    const typeTd = el('td');
    typeTd.append(el('span', 'chip text-sm', typeLabel));

    const durTd = el('td', 'ti-log-dur', fmtHoursMinutes(entry.durationSec));

    tr.append(dateTd, timeTd, actTd, projTd, typeTd, durTd);
    tbody.append(tr);
  }
  table.append(tbody);
  wrap.append(table);
  host.append(wrap);
}

function renderReportCard(res: AnalyticsResult, toggles: VisualToggles): void {
  const host = $('tiReportCard');
  if (!toggles.showInsightMarkdownReport) {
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
  syncToolbarUi();
  const cfg = snapshot.config || DEFAULT_CONFIG;
  const prefs = snapshot.prefs || DEFAULT_PREFS;
  lastResult = computeAnalytics(snapshot.store, spData, cfg, {
    tab: prefs.activeTab,
    anchorDay,
    groupBy: prefs.groupBy,
    selectedProjectId: prefs.selectedProjectId,
    selectedTagId: prefs.selectedTagId,
    startOfNextDayDiffMs: snapshot.dayContext.startOfNextDayDiffMs,
    nowMs: Date.now(),
  });

  const devCount = snapshot.store.deviceCount;
  $('tiStatus').textContent = `${snapshot.store.sessions.length} logged sessions · ${devCount} device${devCount === 1 ? '' : 's'} synced`;

  renderBanners(lastResult);
  renderLiveBanner();
  renderKpis(lastResult, prefs.toggles);
  renderCallouts(lastResult, prefs.toggles);
  renderCharts(lastResult, prefs.toggles);
  renderActivityLog(lastResult, prefs.toggles);
  renderReportCard(lastResult, prefs.toggles);
  lastStructuralSignature = structuralSignatureFromResult(lastResult);
  syncLiveTimer();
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
    liveTimer = setInterval(() => {
      renderLiveBanner();
    }, LIVE_BANNER_INTERVAL_MS);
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
    const tab = snapshot.prefs.activeTab;
    if (tab === 'today') anchorDay = addDays(anchorDay, -1);
    else if (tab === 'week') anchorDay = addDays(anchorDay, -7);
    else if (tab === 'year') {
      const [y] = anchorDay.split('-').map(Number);
      anchorDay = `${y - 1}-01-01`;
    } else {
      const [y, m] = anchorDay.split('-').map(Number);
      const prev = new Date(y, m - 2, 1);
      anchorDay = `${prev.getFullYear()}-${String(prev.getMonth() + 1).padStart(2, '0')}-01`;
    }
    renderAll();
  });

  $('tiNextBtn').addEventListener('click', () => {
    if (!snapshot) return;
    const tab = snapshot.prefs.activeTab;
    if (tab === 'today') anchorDay = addDays(anchorDay, 1);
    else if (tab === 'week') anchorDay = addDays(anchorDay, 7);
    else if (tab === 'year') {
      const [y] = anchorDay.split('-').map(Number);
      anchorDay = `${y + 1}-01-01`;
    } else {
      const [y, m] = anchorDay.split('-').map(Number);
      const next = new Date(y, m, 1);
      anchorDay = `${next.getFullYear()}-${String(next.getMonth() + 1).padStart(2, '0')}-01`;
    }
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
    snapshot.prefs.groupBy = (e.target as HTMLSelectElement).value as 'project' | 'tag' | 'task';
    renderAll();
    void savePrefs();
  });

  $('tiRefreshBtn').addEventListener('click', () => {
    void fetchAllData();
  });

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

  $('tiBackupCloseBtn').addEventListener('click', () => {
    $<HTMLDialogElement>('tiBackupDialog').close();
  });

  $('tiExportJsonBtn').addEventListener('click', async () => {
    try {
      const payload = await sendHostMessage<BackupPayload>({ type: 'exportBackup' });
      const filename = `time-quantum-backup-${snapshot?.dayContext.todayStr || 'export'}.json`;
      await triggerDownload(filename, serializeBackupJson(payload), 'application/json', PluginAPI.downloadFile);
      $('tiBackupMsg').textContent = `Exported ${payload.sessions.length} sessions to ${filename}.`;
    } catch (err) {
      $('tiBackupMsg').textContent = `Export failed: ${String(err)}`;
    }
  });

  $('tiExportCsvBtn').addEventListener('click', async () => {
    if (!snapshot) return;
    try {
      const csv = buildSessionsCsv(
        snapshot.store.sessions,
        snapshot.store.taskTitles,
        snapshot.store.projectTitles,
        snapshot.dayContext.startOfNextDayDiffMs,
      );
      const filename = `time-quantum-sessions-${snapshot.dayContext.todayStr}.csv`;
      await triggerDownload(filename, csv, 'text/csv', PluginAPI.downloadFile);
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
      const text = await file.text();
      const payload = parseBackupJson(text);
      const res = await sendHostMessage<{ ok: boolean; addedSessions: number; snapshot: HostSnapshot }>({
        type: 'importBackup',
        payload,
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
      const res = await sendHostMessage<{ ok: boolean; rolledUp: number; snapshot: HostSnapshot }>({
        type: 'pruneNow',
      });
      snapshot = res.snapshot;
      renderAll();
      $('tiBackupMsg').textContent = `Rolled up ${res.rolledUp} expired session(s) into monthly summaries.`;
    } catch (err) {
      $('tiBackupMsg').textContent = `Rollup failed: ${String(err)}`;
    }
  });

  // Pause timers & refreshes when the app is minimized/hidden; catch up on restore.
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

  // Clean up timers, observer, and ECharts instances when SP unmounts the iframe.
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

  // Throttle (not debounce!): DATA_CHANGED fires ~1x/s while a task timer runs,
  // so a debounce resets forever and starves live updates.
  PluginAPI.registerHook(PluginAPI.Hooks.DATA_CHANGED, () => {
    if (!isViewVisible()) {
      dirtyWhileHidden = true;
      return;
    }
    const now = Date.now();
    const run = () => {
      refreshTimer = null;
      if (!isViewVisible()) {
        dirtyWhileHidden = true;
        return;
      }
      const custOpen = $<HTMLDialogElement>('tiCustomizeDialog').open;
      const backupOpen = $<HTMLDialogElement>('tiBackupDialog').open;
      if (custOpen || backupOpen) return;
      lastRefreshAt = Date.now();
      void fetchAllData(true);
    };

    const elapsed = now - lastRefreshAt;
    if (elapsed >= DATA_CHANGED_THROTTLE_MS && refreshTimer === null) {
      run();
    } else if (refreshTimer === null) {
      refreshTimer = setTimeout(run, DATA_CHANGED_THROTTLE_MS - elapsed);
    }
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

if (typeof PluginAPI.onReady === 'function') {
  PluginAPI.onReady(boot);
} else {
  void boot();
}
