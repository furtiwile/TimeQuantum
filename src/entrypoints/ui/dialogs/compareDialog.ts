import type { HostSnapshot, RangePeriod } from '../../../domain/types';
import type { SpDataInput } from '../../../domain/interfaces';
import {
  addDays,
  formatDisplayDate,
  formatDisplayMonth,
  formatDurationMinutes,
  formatDurationSeconds,
  subtractMonths,
} from '../../../domain/time';
import { computeAnalytics } from '../../../application/analyticsService';
import { $, el } from '../core/dom';
import { sendHostMessage } from '../core/hostClient';
import { wireDialogBackdropClose } from '../components/customControls';
import { createDialogDateField, DialogDateField } from '../components/datePicker';

let periodAField: DialogDateField | null = null;
let periodBField: DialogDateField | null = null;
let compareCancelWired = false;

/** Formats percentage delta between two period values, handling zero and non-finite inputs safely. */
export function formatCompareDelta(a: number, b: number, suffix = ''): string {
  const safeA = Number.isFinite(a) ? a : 0;
  const safeB = Number.isFinite(b) ? b : 0;
  if (safeB === 0) return safeA > 0 ? '+∞' : safeA < 0 ? '−∞' : '0';
  const pct = Math.round(((safeA - safeB) / safeB) * 100);
  return `${pct > 0 ? '+' : ''}${pct}%${suffix}`;
}

/** Formats a comparison period heading label for month or multi-day ranges. */
export function formatComparePeriodLabel(
  comparePeriod: RangePeriod,
  anchor: string,
  days: ReadonlyArray<string>,
): string {
  return comparePeriod === 'month'
    ? formatDisplayMonth(anchor.slice(0, 7))
    : days.length > 0
      ? `${formatDisplayDate(days[0])} – ${formatDisplayDate(days[days.length - 1])}`
      : formatDisplayDate(anchor);
}

export function openCompareDialog(
  snapshot: HostSnapshot,
  spData: SpDataInput | null,
  defaultAnchorDay: string,
  onArchiveLoaded?: (next: HostSnapshot) => void,
): void {
  if (!spData) return;
  const dialog = $<HTMLDialogElement>('tiCompareDialog');
  wireDialogBackdropClose(dialog);

  if (!periodAField) periodAField = createDialogDateField('tiCompareABtn', 'tiCompareALabel', 'tiCompareAPopover');
  if (!periodBField) periodBField = createDialogDateField('tiCompareBBtn', 'tiCompareBLabel', 'tiCompareBPopover');
  periodAField.close();
  periodBField.close();

  if (!compareCancelWired) {
    compareCancelWired = true;
    dialog.addEventListener('cancel', (e) => {
      if (periodAField?.isOpen() || periodBField?.isOpen()) {
        e.preventDefault();
        periodAField?.close();
        periodBField?.close();
      }
    });
  }

  let activeSnapshot = snapshot;
  const archiveYearsInFlight = new Set<string>();
  const ensureYearsLoaded = (daysA: ReadonlyArray<string>, daysB: ReadonlyArray<string>) => {
    const info = activeSnapshot.store.archiveInfo;
    if (!info || info.years.length === 0) return;
    const available = new Set(info.years);
    const loaded = new Set(info.loadedYears);
    const needed = new Set<string>();
    for (const d of daysA) needed.add(d.slice(0, 4));
    for (const d of daysB) needed.add(d.slice(0, 4));
    const missing = Array.from(needed).filter(
      (y) => available.has(y) && !loaded.has(y) && !archiveYearsInFlight.has(y),
    );
    if (missing.length === 0) return;
    for (const y of missing) archiveYearsInFlight.add(y);
    const mergedYears = Array.from(new Set([...info.loadedYears, ...missing]));
    void sendHostMessage<HostSnapshot>({
      type: 'getSnapshot',
      isBackground: true,
      includeArchiveYears: mergedYears,
    })
      .then((nextSnap) => {
        if (!dialog.open) return;
        activeSnapshot = nextSnap;
        onArchiveLoaded?.(nextSnap);
        renderTable();
      })
      .catch(() => {
        // Ignore transient archive load failure
      })
      .finally(() => {
        for (const y of missing) archiveYearsInFlight.delete(y);
      });
  };

  let comparePeriod: RangePeriod =
    snapshot.prefs.activeTab === 'month' ||
    snapshot.prefs.activeTab === 'year' ||
    snapshot.prefs.selectedPeriod === 'month' ||
    snapshot.prefs.selectedPeriod === 'year'
      ? 'month'
      : 'week';

  const defaultBFor = (anchor: string, period: RangePeriod): string =>
    period === 'month'
      ? `${subtractMonths(anchor.slice(0, 7), 1)}-01`
      : addDays(anchor, -7);

  periodAField.setDayKey(defaultAnchorDay, snapshot.dayContext.todayStr);
  periodBField.setDayKey(
    defaultBFor(defaultAnchorDay, comparePeriod),
    snapshot.dayContext.todayStr,
  );

  const renderTable = () => {
    document.querySelectorAll<HTMLButtonElement>('[data-compare-period]').forEach((btn) => {
      btn.setAttribute('aria-pressed', String(btn.dataset.comparePeriod === comparePeriod));
    });
    const anchorA = periodAField!.getDayKey();
    const anchorB = periodBField!.getDayKey();
    const queryBase = {
      tab: comparePeriod,
      period: comparePeriod,
      groupBy: activeSnapshot.prefs.groupBy,
      selectedProjectId: activeSnapshot.prefs.selectedProjectId,
      selectedTagId: activeSnapshot.prefs.selectedTagId,
      selectedWorkMode: activeSnapshot.prefs.selectedWorkMode || 'all',
      workingTagIds: activeSnapshot.prefs.workingTagIds || [],
      nonWorkingTagIds: activeSnapshot.prefs.nonWorkingTagIds || [],
      workingProjectIds: activeSnapshot.prefs.workingProjectIds || [],
      nonWorkingProjectIds: activeSnapshot.prefs.nonWorkingProjectIds || [],
      defaultWorkClassification: activeSnapshot.prefs.defaultWorkClassification || 'working',
      workTagConflictRule: activeSnapshot.prefs.workTagConflictRule || 'working_wins',
      startOfNextDayDiffMs: activeSnapshot.dayContext.startOfNextDayDiffMs,
      nowMs: Date.now(),
      toggles: {
        showChartGantt: false,
        showChartDailyBars: false,
        showChartHistograms: false,
        showChartHourHeatmap: false,
        showChartEstimateAccuracy: false,
        showChartMonthCalendar: false,
        showChartActivityLog: false,
        showChartFocusTrend: false,
        showChartTopTasks: false,
        showChartFatigueCurve: false,
        showChartFocusRatio: false,
        showChartWorkdayDrift: false,
        showChartYearOverview: false,
        showChartWeeklyTrend: false,
        showChartHabits: false,
        showChartVelocity: false,
        showChartTagTrend: false,
        showChartReschedule: false,
        showChartGoalHistory: false,
        showChartDeviceBreakdown: false,
        showChartPlanAdherence: false,
        showInsightCallouts: false,
      },
    };
    const resA = computeAnalytics(activeSnapshot.store, spData, activeSnapshot.config, { ...queryBase, anchorDay: anchorA });
    const resB = computeAnalytics(activeSnapshot.store, spData, activeSnapshot.config, { ...queryBase, anchorDay: anchorB });
    ensureYearsLoaded(resA.rangeDays, resB.rangeDays);

    const rows: ReadonlyArray<[string, string, string, string]> = [
      ['Total Focus', formatDurationSeconds(resA.totals.workSec), formatDurationSeconds(resB.totals.workSec), formatCompareDelta(resA.totals.workSec, resB.totals.workSec)],
      ['Avg Daily Focus', formatDurationMinutes(resA.totals.avgDailyMin), formatDurationMinutes(resB.totals.avgDailyMin), formatCompareDelta(resA.totals.avgDailyMin, resB.totals.avgDailyMin)],
      ['Deep Work %', `${resA.insights.deepWorkPct}%`, `${resB.insights.deepWorkPct}%`, `${resA.insights.deepWorkPct - resB.insights.deepWorkPct > 0 ? '+' : ''}${resA.insights.deepWorkPct - resB.insights.deepWorkPct}pp`],
      ['Breaks', formatDurationSeconds(resA.totals.breakSec), formatDurationSeconds(resB.totals.breakSec), formatCompareDelta(resA.totals.breakSec, resB.totals.breakSec)],
      ['Active Days', `${resA.totals.activeDays}/${resA.totals.totalDays}`, `${resB.totals.activeDays}/${resB.totals.totalDays}`, `${resA.totals.activeDays - resB.totals.activeDays >= 0 ? '+' : ''}${resA.totals.activeDays - resB.totals.activeDays}d`],
      ['Sessions', String(resA.totals.sessionCount), String(resB.totals.sessionCount), formatCompareDelta(resA.totals.sessionCount, resB.totals.sessionCount)],
      ['Switches / hr', String(resA.insights.switchesPerHour), String(resB.insights.switchesPerHour), formatCompareDelta(resA.insights.switchesPerHour, resB.insights.switchesPerHour)],
    ];

    const host = $('tiCompareResults');
    const table = el('table', 'ti-table');
    const thead = el('thead');
    const hRow = el('tr');
    for (const lbl of [
      'Metric',
      `A: ${formatComparePeriodLabel(comparePeriod, anchorA, resA.rangeDays)}`,
      `B: ${formatComparePeriodLabel(comparePeriod, anchorB, resB.rangeDays)}`,
      'Delta (A vs B)',
    ]) {
      hRow.append(el('th', '', lbl));
    }
    thead.append(hRow);
    const tbody = el('tbody');
    const bodyFrag = document.createDocumentFragment();
    for (const [metric, valA, valB, delta] of rows) {
      const tr = el('tr');
      tr.append(el('td', '', metric), el('td', '', valA), el('td', '', valB), el('td', '', delta));
      bodyFrag.append(tr);
    }
    tbody.append(bodyFrag);
    table.append(thead, tbody);
    host.replaceChildren(table);
  };

  periodAField.setOnChange(renderTable);
  periodBField.setOnChange(renderTable);
  document.querySelectorAll<HTMLButtonElement>('[data-compare-period]').forEach((btn) => {
    btn.onclick = () => {
      const nextPeriod = btn.dataset.comparePeriod as RangePeriod;
      if (nextPeriod === comparePeriod) return;
      comparePeriod = nextPeriod;
      periodBField?.setDayKey(
        defaultBFor(periodAField!.getDayKey(), comparePeriod),
        activeSnapshot.dayContext.todayStr,
      );
      renderTable();
    };
  });

  $('tiCompareCloseBtn').onclick = () => {
    periodAField?.close();
    periodBField?.close();
    dialog.close();
  };
  dialog.onclose = () => {
    periodAField?.close();
    periodBField?.close();
  };

  renderTable();
  dialog.showModal();
}
