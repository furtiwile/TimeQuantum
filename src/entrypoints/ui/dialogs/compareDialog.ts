import type { HostSnapshot, RangePeriod } from '../../../domain/types';
import type { SpDataInput } from '../../../domain/interfaces';
import { addDays, formatDisplayDate, formatDisplayMonth, formatDurationMinutes, formatDurationSeconds } from '../../../domain/time';
import { computeAnalytics } from '../../../application/analyticsService';
import { $, el } from '../core/dom';
import { createDialogDateField, DialogDateField } from '../components/datePicker';

let periodAField: DialogDateField | null = null;
let periodBField: DialogDateField | null = null;
let compareBackdropWired = false;

export function openCompareDialog(
  snapshot: HostSnapshot,
  spData: SpDataInput | null,
  defaultAnchorDay: string,
): void {
  if (!spData) return;
  const dialog = $<HTMLDialogElement>('tiCompareDialog');
  if (!compareBackdropWired) {
    compareBackdropWired = true;
    dialog.addEventListener('click', (e) => {
      if (e.target !== dialog) return;
      const rect = dialog.getBoundingClientRect();
      if (e.clientX < rect.left || e.clientX > rect.right || e.clientY < rect.top || e.clientY > rect.bottom) {
        dialog.close();
      }
    });
  }

  if (!periodAField) periodAField = createDialogDateField('tiCompareABtn', 'tiCompareALabel', 'tiCompareAPopover');
  if (!periodBField) periodBField = createDialogDateField('tiCompareBBtn', 'tiCompareBLabel', 'tiCompareBPopover');
  periodAField.close();
  periodBField.close();

  let comparePeriod: RangePeriod =
    snapshot.prefs.selectedPeriod === 'month' ? 'month' : 'week';

  periodAField.setDayKey(defaultAnchorDay, snapshot.dayContext.todayStr);
  periodBField.setDayKey(
    comparePeriod === 'month' ? addDays(defaultAnchorDay, -30) : addDays(defaultAnchorDay, -7),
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
      groupBy: snapshot.prefs.groupBy,
      selectedProjectId: snapshot.prefs.selectedProjectId,
      selectedTagId: snapshot.prefs.selectedTagId,
      selectedWorkMode: snapshot.prefs.selectedWorkMode || 'all',
      workingTagIds: snapshot.prefs.workingTagIds || [],
      nonWorkingTagIds: snapshot.prefs.nonWorkingTagIds || [],
      workingProjectIds: snapshot.prefs.workingProjectIds || [],
      nonWorkingProjectIds: snapshot.prefs.nonWorkingProjectIds || [],
      defaultWorkClassification: snapshot.prefs.defaultWorkClassification || 'working',
      workTagConflictRule: snapshot.prefs.workTagConflictRule || 'working_wins',
      startOfNextDayDiffMs: snapshot.dayContext.startOfNextDayDiffMs,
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
    const resA = computeAnalytics(snapshot.store, spData, snapshot.config, { ...queryBase, anchorDay: anchorA });
    const resB = computeAnalytics(snapshot.store, spData, snapshot.config, { ...queryBase, anchorDay: anchorB });

    const labelFor = (anchor: string, days: string[]) =>
      comparePeriod === 'month'
        ? formatDisplayMonth(anchor.slice(0, 7))
        : days.length > 0
          ? `${formatDisplayDate(days[0])} – ${formatDisplayDate(days[days.length - 1])}`
          : formatDisplayDate(anchor);

    const deltaCell = (a: number, b: number, suffix = ''): string => {
      if (b === 0) return a > 0 ? '+∞' : '0';
      const diff = a - b;
      const pct = Math.round((diff / b) * 100);
      return `${pct > 0 ? '+' : ''}${pct}%${suffix}`;
    };

    const rows: ReadonlyArray<[string, string, string, string]> = [
      ['Total Focus', formatDurationSeconds(resA.totals.workSec), formatDurationSeconds(resB.totals.workSec), deltaCell(resA.totals.workSec, resB.totals.workSec)],
      ['Avg Daily Focus', formatDurationMinutes(resA.totals.avgDailyMin), formatDurationMinutes(resB.totals.avgDailyMin), deltaCell(resA.totals.avgDailyMin, resB.totals.avgDailyMin)],
      ['Deep Work %', `${resA.insights.deepWorkPct}%`, `${resB.insights.deepWorkPct}%`, `${resA.insights.deepWorkPct - resB.insights.deepWorkPct > 0 ? '+' : ''}${resA.insights.deepWorkPct - resB.insights.deepWorkPct}pp`],
      ['Breaks', formatDurationSeconds(resA.totals.breakSec), formatDurationSeconds(resB.totals.breakSec), deltaCell(resA.totals.breakSec, resB.totals.breakSec)],
      ['Active Days', `${resA.totals.activeDays}/${resA.totals.totalDays}`, `${resB.totals.activeDays}/${resB.totals.totalDays}`, `${resA.totals.activeDays - resB.totals.activeDays >= 0 ? '+' : ''}${resA.totals.activeDays - resB.totals.activeDays}d`],
      ['Sessions', String(resA.totals.sessionCount), String(resB.totals.sessionCount), deltaCell(resA.totals.sessionCount, resB.totals.sessionCount)],
      ['Switches / hr', String(resA.insights.switchesPerHour), String(resB.insights.switchesPerHour), deltaCell(resA.insights.switchesPerHour, resB.insights.switchesPerHour)],
    ];

    const host = $('tiCompareResults');
    const table = el('table', 'ti-table');
    const thead = el('thead');
    const hRow = el('tr');
    for (const lbl of ['Metric', `A: ${labelFor(anchorA, resA.rangeDays)}`, `B: ${labelFor(anchorB, resB.rangeDays)}`, 'Delta (A vs B)']) {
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
      comparePeriod = btn.dataset.comparePeriod as RangePeriod;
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
