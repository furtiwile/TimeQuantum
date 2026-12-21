import type { HostSnapshot, VisualToggles } from '../../domain/types';
import type { AnalyticsResult } from '../../domain/interfaces';
import { formatClockFromMinutes, formatDurationSeconds } from '../../domain/time';
import { $, SectionDiffer, el } from './dom';

export function updateStatusText(snapshot: HostSnapshot, differ: SectionDiffer): void {
  const devCount = snapshot.store.deviceCount;
  if (!differ.shouldUpdate('status', [snapshot.store.sessions.length, devCount])) return;
  $('tiStatus').textContent = `${snapshot.store.sessions.length} logged sessions · ${devCount} device${devCount === 1 ? '' : 's'} synced`;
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

export function renderLiveBanner(snapshot: HostSnapshot | null, anchorDay: string, differ: SectionDiffer): void {
  const banner = $('tiLiveBanner');
  if (!snapshot?.store.activeSession || snapshot.prefs.activeTab !== 'today' || anchorDay !== snapshot.dayContext.todayStr) {
    if (!differ.shouldUpdate('liveBanner', null)) return;
    banner.classList.add('hidden');
    return;
  }
  const active = snapshot.store.activeSession;
  const elapsedLabel = formatDurationSeconds(Math.max(0, Math.round((Date.now() - active.startMs) / 1000)));
  if (!differ.shouldUpdate('liveBanner', [active.taskId, active.taskTitle, elapsedLabel])) return;
  banner.classList.remove('hidden');
  banner.replaceChildren();
  const p = el('p', 'text-sm');
  p.style.margin = '0';
  p.append(
    el('span', 'ti-live-dot'),
    document.createTextNode(`Tracking live: ${active.taskTitle || 'Current task'} — ${elapsedLabel} elapsed`),
  );
  banner.append(p);
}

export function renderKpis(
  snapshot: HostSnapshot,
  res: AnalyticsResult,
  toggles: VisualToggles,
  differ: SectionDiffer,
): void {
  const tab = snapshot.prefs.activeTab;
  const kpiKey =
    tab === 'habits'
      ? [
          tab,
          snapshot.store.deletedHabitIds.length,
          res.charts.habits.items.map((h) => [h.id, h.isEnabled, h.activeDays, h.bestStreak]),
        ]
      : tab === 'activity'
        ? [
            tab,
            formatDurationSeconds(res.totals.workSec),
            res.totals.sessionCount,
            res.totals.breakCount,
            formatDurationSeconds(res.totals.breakSec),
            res.activityLog.filter((e) => e.hasNotes).length,
          ]
        : [
          tab,
          formatDurationSeconds(res.totals.workSec),
          res.totals.sessionCount,
          res.totals.avgDailyMin,
          res.totals.activeDays,
          res.totals.totalDays,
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
          res.insights.workdaySpan,
          toggles.showInsightPeriodComparison,
          toggles.showInsightDeepWork,
          toggles.showInsightContextSwitches,
          toggles.showInsightWorkdaySpan,
        ];
  if (!differ.shouldUpdate('kpis', kpiKey)) return;

  const host = $('tiKpis');
  host.replaceChildren();
  const addCard = (label: string, value: string, sub: string) => {
    const card = el('div', 'card');
    card.append(el('div', 'text-muted text-sm', label), el('div', 'ti-kpi-value', value), el('div', 'ti-kpi-sub', sub));
    host.append(card);
  };

  if (tab === 'habits') {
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

  if (tab === 'activity') {
    const withNotes = res.activityLog.filter((e) => e.hasNotes).length;
    const daysWithActivity = new Set(res.activityLog.map((e) => e.dayKey)).size;
    addCard('Focus Time', formatDurationSeconds(res.totals.workSec), `${daysWithActivity} day${daysWithActivity === 1 ? '' : 's'} with entries`);
    addCard('Sessions', String(res.totals.sessionCount), `${res.activityLog.length} total log entries`);
    addCard('Breaks', formatDurationSeconds(res.totals.breakSec), `${res.totals.breakCount} break${res.totals.breakCount === 1 ? '' : 's'}`);
    addCard('With Notes', String(withNotes), withNotes > 0 ? 'Click any noted row to read' : 'No saved notes in this month');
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
  addCard(
    'Avg Break',
    t.breakCount > 0 ? formatDurationSeconds(t.avgBreakSec) : '—',
    `${t.breakCount} break${t.breakCount === 1 ? '' : 's'} · ${formatDurationSeconds(t.breakSec)} total`,
  );

  if (toggles.showInsightDeepWork) {
    addCard(
      'Deep Work',
      res.hasSessionData ? `${res.insights.deepWorkPct}%` : '—',
      `Longest: ${res.hasSessionData ? formatDurationSeconds(res.insights.longestSessionSec) : '—'}`,
    );
  }
  if (toggles.showInsightContextSwitches) {
    addCard(
      'Context Switches',
      res.hasSessionData ? String(res.insights.taskSwitches) : '—',
      res.hasSessionData
        ? `${res.insights.switchesPerHour}/hr · ${res.insights.projectSwitches} project switches`
        : 'Needs session logs',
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
    if (span.eveningSpilloverSec > 0) subParts.push(`After 19:00: ${formatDurationSeconds(span.eveningSpilloverSec)}`);
    addCard('Workday Span', spanText, subParts.join(' · ') || `${span.daysSampled} day${span.daysSampled === 1 ? '' : 's'} sampled`);
  }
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
