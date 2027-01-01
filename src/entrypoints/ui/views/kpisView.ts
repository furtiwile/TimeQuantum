import type { HostSnapshot, VisualToggles } from '../../../domain/types';
import type { AnalyticsResult } from '../../../domain/interfaces';
import { formatClockFromMinutes, formatDurationMinutes, formatDurationSeconds } from '../../../domain/time';
import { $, SectionDiffer, el } from '../core/dom';

export function updateStatusText(snapshot: HostSnapshot, differ: SectionDiffer, toggles?: VisualToggles): void {
  const devCount = snapshot.store.deviceCount;
  const workMode = snapshot.prefs.selectedWorkMode || 'all';
  const showBadge = toggles?.showWorkModeBadge ?? snapshot.prefs.toggles.showWorkModeBadge ?? true;
  if (!differ.shouldUpdate('status', [snapshot.store.sessions.length, devCount, workMode, showBadge])) return;
  const statusEl = $('tiStatus');
  statusEl.textContent = `${snapshot.store.sessions.length} logged sessions · ${devCount} device${devCount === 1 ? '' : 's'} synced`;
  if (workMode !== 'all' && showBadge) {
    const label = workMode === 'working' ? 'Working only' : 'Non-Working only';
    statusEl.append(el('span', `ti-workmode-badge ti-workmode-badge--${workMode}`, label));
  }
}

export function renderBanners(snapshot: HostSnapshot, res: AnalyticsResult, differ: SectionDiffer): void {
  if (
    !differ.shouldUpdate('banners', [
      res.hasDailyOnlyDays,
      res.dailyOnlyDayCount,
      snapshot.store.pendingRollupCount,
      snapshot.config.retentionMonths,
    ])
  ) {
    return;
  }
  const host = $('tiBanners');
  const frag = document.createDocumentFragment();
  if (res.hasDailyOnlyDays) {
    const box = el('div', 'callout');
    box.append(
      el(
        'p',
        'text-sm',
        `${res.dailyOnlyDayCount} day${res.dailyOnlyDayCount === 1 ? '' : 's'} in this view show daily totals only (recorded before TimeQuantum was installed or on a device without the plugin).`,
      ),
    );
    frag.append(box);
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
    frag.append(box);
  }
  host.replaceChildren(frag);
}

export function renderLiveBanner(snapshot: HostSnapshot | null, anchorDay: string, differ: SectionDiffer): void {
  const banner = $('tiLiveBanner');
  if (!snapshot?.store.activeSession || snapshot.prefs.activeTab !== 'today' || anchorDay !== snapshot.dayContext.todayStr) {
    if (!differ.shouldUpdate('liveBanner', null)) return;
    banner.classList.add('hidden');
    return;
  }
  const active = snapshot.store.activeSession;
  const elapsedSec = Number.isFinite(active.startMs) ? Math.max(0, Math.round((Date.now() - active.startMs) / 1000)) : 0;
  const elapsedLabel = formatDurationSeconds(elapsedSec);
  if (!differ.shouldUpdate('liveBanner', [active.taskId, active.taskTitle, elapsedLabel])) return;
  banner.classList.remove('hidden');
  const titleText = active.taskTitle || 'Current task';
  const existingPill = banner.querySelector<HTMLElement>('.ti-live-pill');
  if (existingPill) {
    const strongEl = existingPill.querySelector('strong');
    const elapsedEl = existingPill.querySelector<HTMLElement>('.ti-live-elapsed');
    if (strongEl && elapsedEl) {
      if (strongEl.textContent !== titleText) strongEl.textContent = titleText;
      if (elapsedEl.textContent !== elapsedLabel) elapsedEl.textContent = elapsedLabel;
      return;
    }
  }
  const pill = el('div', 'ti-live-pill');
  pill.append(
    el('span', 'ti-live-dot'),
    el('span', '', `Tracking live: `),
    el('strong', '', titleText),
    el('span', 'ti-live-elapsed', elapsedLabel),
  );
  banner.replaceChildren(pill);
}

export function renderKpis(
  snapshot: HostSnapshot,
  res: AnalyticsResult,
  toggles: VisualToggles,
  differ: SectionDiffer,
): void {
  const tab = snapshot.prefs.activeTab;
  let activityNotesCount = 0;
  if (tab === 'activity') {
    for (const e of res.activityLog) {
      if (e.hasNotes) activityNotesCount++;
    }
  }
  const kpiKey =
    tab === 'habits'
      ? [
          tab,
          snapshot.prefs.selectedPeriod,
          snapshot.store.deletedHabitIds.length,
          res.charts.habits.items.map((h) => [h.id, h.isEnabled, h.activeDays, h.bestStreak]),
        ]
      : tab === 'activity'
        ? [
            tab,
            snapshot.prefs.selectedPeriod,
            formatDurationSeconds(res.totals.workSec),
            res.totals.sessionCount,
            res.totals.breakCount,
            formatDurationSeconds(res.totals.breakSec),
            activityNotesCount,
          ]
        : [
          tab,
          formatDurationSeconds(res.totals.workSec),
          res.totals.sessionCount,
          res.totals.avgDailyMin,
          res.totals.activeDays,
          res.totals.totalDays,
          res.totals.daysOnTarget,
          res.totals.periodGoalMin,
          res.totals.breakCount,
          formatDurationSeconds(res.totals.breakSec),
          formatDurationSeconds(res.totals.avgBreakSec),
          res.hasSessionData,
          res.insights.deepWorkPct,
          formatDurationSeconds(res.insights.longestSessionSec),
          res.insights.taskSwitches,
          res.insights.switchesPerHour,
          res.insights.projectSwitches,
          res.insights.periodComparison.workDeltaPct,
          res.insights.periodComparison.onlyActiveDaysUsed,
          res.insights.periodComparison.minActiveDayMinutes,
          res.insights.periodComparison.isPaced,
          res.insights.periodComparison.pacedDays,
          res.insights.workdaySpan,
          toggles.showInsightPeriodComparison,
          toggles.showInsightDeepWork,
          toggles.showInsightContextSwitches,
          toggles.showInsightWorkdaySpan,
        ];
  if (!differ.shouldUpdate('kpis', kpiKey)) return;

  const host = $('tiKpis');
  const cardFrag = document.createDocumentFragment();
  const addCard = (label: string, value: string, sub: string) => {
    const card = el('div', 'card');
    card.append(el('div', 'text-muted text-sm', label), el('div', 'ti-kpi-value', value), el('div', 'ti-kpi-sub', sub));
    cardFrag.append(card);
  };

  const periodLabel = (() => {
    const p = snapshot.prefs.selectedPeriod || 'month';
    if (p === 'today') return 'today';
    if (p === 'week') return 'in the last 7 days';
    if (p === 'year') return 'this year';
    return 'this month';
  })();

  if (tab === 'habits') {
    host.classList.remove('ti-kpis--hero');
    const items = res.charts.habits.items;
    let enabledCount = 0;
    let bestStreak = 0;
    let activeEntries = 0;
    for (const h of items) {
      if (h.isEnabled) enabledCount++;
      if (h.bestStreak > bestStreak) bestStreak = h.bestStreak;
      activeEntries += h.activeDays;
    }
    const disabledCount = items.length - enabledCount;
    addCard('Total Habits', String(items.length), `${snapshot.store.deletedHabitIds.length} deleted / ignored`);
    addCard('Active', String(enabledCount), `${activeEntries} active day-entries ${periodLabel}`);
    addCard('Disabled', String(disabledCount), disabledCount > 0 ? 'Safe to remove below' : 'None disabled');
    addCard('Best Streak', `${bestStreak}d`, 'Across tracked habits');
    host.replaceChildren(cardFrag);
    return;
  }

  if (tab === 'activity') {
    host.classList.remove('ti-kpis--hero');
    const daysWithActivity = new Set(res.activityLog.map((e) => e.dayKey)).size;
    addCard('Focus Time', formatDurationSeconds(res.totals.workSec), `${daysWithActivity} day${daysWithActivity === 1 ? '' : 's'} with entries`);
    addCard('Sessions', String(res.totals.sessionCount), `${res.activityLog.length} total log entries`);
    addCard('Breaks', formatDurationSeconds(res.totals.breakSec), `${res.totals.breakCount} break${res.totals.breakCount === 1 ? '' : 's'}`);
    addCard('With Notes', String(activityNotesCount), activityNotesCount > 0 ? 'Click any noted row to read' : `No saved notes ${periodLabel}`);
    host.replaceChildren(cardFrag);
    return;
  }

  host.classList.add('ti-kpis--hero');
  const t = res.totals;
  const cmp = res.insights.periodComparison;
  const workMin = Number.isFinite(t.workSec) ? Math.round(t.workSec / 60) : 0;
  const goalMin = Number.isFinite(t.periodGoalMin) ? Math.max(1, t.periodGoalMin) : 1;
  const pct = Math.round((workMin / goalMin) * 100);
  const diffMin = workMin - goalMin;
  const targetMet = diffMin >= 0;

  const hero = el('div', 'card ti-hero');
  const topRow = el('div', 'ti-hero-top');
  const figureWrap = el('div');
  figureWrap.append(
    el('span', 'ti-hero-figure', formatDurationSeconds(t.workSec)),
    el('span', 'ti-hero-target', `of ${formatDurationMinutes(goalMin)} target`),
  );
  const statusText = targetMet
    ? `${pct}% · ${diffMin === 0 ? 'target met' : `${formatDurationMinutes(diffMin)} over target`}`
    : `${pct}% · ${formatDurationMinutes(-diffMin)} left to target`;
  topRow.append(figureWrap, el('span', 'text-muted text-sm', statusText));

  const track = el('div', 'ti-progress-track');
  const fill = el('div', targetMet ? 'ti-progress-fill ti-progress-fill--met' : 'ti-progress-fill');
  fill.style.width = `${Math.min(100, Math.max(0, pct))}%`;
  track.append(fill);

  const metrics = el('div', 'ti-hero-metrics');
  const addMetric = (value: string, label: string, valCls?: string) => {
    const cell = el('div');
    cell.append(
      el('div', valCls ? `ti-hero-metric-val ${valCls}` : 'ti-hero-metric-val', value),
      el('div', 'ti-hero-metric-lbl', label),
    );
    metrics.append(cell);
  };

  const avgSub = cmp.onlyActiveDaysUsed
    ? `Avg active day (≥${cmp.minActiveDayMinutes}m)`
    : `Avg across ${t.totalDays} days`;
  addMetric(formatDurationMinutes(t.avgDailyMin), avgSub);
  addMetric(targetMet ? 'Met' : formatDurationMinutes(-diffMin), 'Left to target');
  addMetric(`${t.daysOnTarget} of ${t.activeDays || t.totalDays}`, 'Days on target');

  if (toggles.showInsightPeriodComparison && cmp.workDeltaPct !== null) {
    const arrow = cmp.workDeltaPct > 0 ? '↑ ' : cmp.workDeltaPct < 0 ? '↓ ' : '';
    const cls = cmp.workDeltaPct > 0 ? 'ti-hero-metric-val--up' : cmp.workDeltaPct < 0 ? 'ti-hero-metric-val--down' : undefined;
    const paceSuffix = cmp.isPaced
      ? tab === 'year'
        ? ' (YTD)'
        : tab === 'month'
          ? ' (MTD)'
          : cmp.pacedDays
            ? ` (${cmp.pacedDays}d)`
            : ''
      : '';
    addMetric(`${arrow}${Math.abs(cmp.workDeltaPct)}%`, `vs previous period${paceSuffix}`, cls);
  }

  addMetric(
    t.breakCount > 0 ? formatDurationSeconds(t.avgBreakSec) : '—',
    `Avg break (${t.breakCount})`,
  );

  if (toggles.showInsightDeepWork) {
    addMetric(
      res.hasSessionData ? `${res.insights.deepWorkPct}%` : '—',
      `Deep work · longest ${res.hasSessionData ? formatDurationSeconds(res.insights.longestSessionSec) : '—'}`,
    );
  }
  if (toggles.showInsightContextSwitches) {
    addMetric(
      res.hasSessionData ? String(res.insights.taskSwitches) : '—',
      res.hasSessionData ? `Switches (${res.insights.switchesPerHour}/hr)` : 'Context switches',
    );
  }
  if (toggles.showInsightWorkdaySpan) {
    const span = res.insights.workdaySpan;
    const spanText =
      span.avgStartMin !== null && span.avgEndMin !== null
        ? `${formatClockFromMinutes(span.avgStartMin)}–${formatClockFromMinutes(span.avgEndMin)}`
        : '—';
    addMetric(
      spanText,
      span.consistencyScore !== null ? `Workday span · ${span.consistencyScore}/100` : 'Workday span',
    );
  }

  hero.append(topRow, track, metrics);
  host.replaceChildren(hero);
}

export function renderCallouts(
  snapshot: HostSnapshot,
  res: AnalyticsResult,
  toggles: VisualToggles,
  differ: SectionDiffer,
): void {
  const hidden =
    !toggles.showInsightCallouts ||
    snapshot.prefs.activeTab === 'habits' ||
    snapshot.prefs.activeTab === 'activity';
  if (!differ.shouldUpdate('callouts', hidden ? null : res.insights.callouts)) return;
  const host = $('tiCallouts');
  if (hidden) {
    host.replaceChildren();
    return;
  }
  const frag = document.createDocumentFragment();
  for (const c of res.insights.callouts) {
    const iconName = c.level === 'warning' ? 'warning_amber' : c.level === 'success' ? 'bolt' : 'insights';
    const pill = el('div', `ti-callout-pill ti-callout-pill--${c.level}`);
    const icon = el('span', 'material-icons', iconName);
    icon.setAttribute('aria-hidden', 'true');
    pill.append(icon, el('span', '', c.text));
    frag.append(pill);
  }
  host.replaceChildren(frag);
}
