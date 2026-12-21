import { BackupPayload, HostSnapshot, VisualToggles } from '../../domain/types';
import type { FileDownloadPort } from '../../domain/interfaces';
import { clampHoverIdleSeconds } from '../../domain/config';
import { buildSessionsCsv, parseBackupJson, serializeBackupJson } from '../../application/exportService';
import { $, el } from './dom';
import { sendHostMessage } from './hostClient';

export const CHART_TOGGLE_DEFS: ReadonlyArray<[keyof VisualToggles, string]> = [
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

export const INSIGHT_TOGGLE_DEFS: ReadonlyArray<[keyof VisualToggles, string]> = [
  ['showInsightContextSwitches', 'Context-switch counter'],
  ['showInsightDeepWork', 'Deep-work & longest session KPI'],
  ['showInsightCallouts', 'Smart coaching callouts'],
  ['showInsightPeriodComparison', 'Period-over-period delta'],
  ['showInsightWorkdaySpan', 'Workday span & consistency'],
  ['showInsightMarkdownReport', 'Markdown summary report card'],
];

export function openCustomizeDialog(
  getSnapshot: () => HostSnapshot | null,
  onChange: () => void,
  onSavePrefs: () => Promise<void>,
): void {
  const snap = getSnapshot();
  if (!snap) return;

  const fill = (containerId: string, defs: ReadonlyArray<[keyof VisualToggles, string]>) => {
    const container = $(containerId);
    container.replaceChildren();
    for (const [key, label] of defs) {
      const wrap = el('label');
      const cb = el('input');
      cb.type = 'checkbox';
      cb.checked = snap.prefs.toggles[key];
      cb.addEventListener('change', () => {
        const cur = getSnapshot();
        if (!cur) return;
        cur.prefs.toggles[key] = cb.checked;
        onChange();
        void onSavePrefs();
      });
      wrap.append(cb, document.createTextNode(label));
      container.append(wrap);
    }
  };
  fill('tiChartToggles', CHART_TOGGLE_DEFS);
  fill('tiInsightToggles', INSIGHT_TOGGLE_DEFS);

  const idleInput = $<HTMLInputElement>('tiHoverIdleSeconds');
  idleInput.value = String(snap.prefs.hoverIdleRefreshSeconds);
  idleInput.onchange = () => {
    const cur = getSnapshot();
    if (!cur) return;
    const clamped = clampHoverIdleSeconds(Number(idleInput.value));
    cur.prefs.hoverIdleRefreshSeconds = clamped;
    idleInput.value = String(clamped);
    void onSavePrefs();
  };

  $<HTMLDialogElement>('tiCustomizeDialog').showModal();
}

export function wireBackupDialog(
  getSnapshot: () => HostSnapshot | null,
  downloader: FileDownloadPort,
  onSnapshotUpdated: (next: HostSnapshot) => void,
): void {
  $('tiBackupBtn').addEventListener('click', () => {
    const snap = getSnapshot();
    if (snap) {
      $('tiBackupMeta').textContent = `Stored: ${snap.store.sessions.length} raw sessions, ${Object.keys(snap.store.summaries).length} rolled-up month(s). Oldest raw month: ${snap.store.oldestSessionMonth || 'none'}.`;
    }
    $('tiBackupMsg').textContent = '';
    $<HTMLDialogElement>('tiBackupDialog').showModal();
  });
  $('tiBackupCloseBtn').addEventListener('click', () => $<HTMLDialogElement>('tiBackupDialog').close());

  $('tiExportJsonBtn').addEventListener('click', async () => {
    try {
      const payload = await sendHostMessage<BackupPayload>({ type: 'exportBackup' });
      const filename = `time-quantum-backup-${getSnapshot()?.dayContext.todayStr || 'export'}.json`;
      await downloader.download(filename, serializeBackupJson(payload), 'application/json');
      $('tiBackupMsg').textContent = `Exported ${payload.sessions.length} sessions to ${filename}.`;
    } catch (err) {
      $('tiBackupMsg').textContent = `Export failed: ${String(err)}`;
    }
  });

  $('tiExportCsvBtn').addEventListener('click', async () => {
    const snap = getSnapshot();
    if (!snap) return;
    try {
      const csv = buildSessionsCsv(
        snap.store.sessions,
        snap.store.taskTitles,
        snap.store.projectTitles,
        snap.dayContext.startOfNextDayDiffMs,
      );
      const filename = `time-quantum-sessions-${snap.dayContext.todayStr}.csv`;
      await downloader.download(filename, csv, 'text/csv');
      $('tiBackupMsg').textContent = `Exported ${snap.store.sessions.length} rows to ${filename}.`;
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
      onSnapshotUpdated(res.snapshot);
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
      onSnapshotUpdated(res.snapshot);
      $('tiBackupMsg').textContent = `Rolled up ${res.rolledUp} expired session(s) into monthly summaries.`;
    } catch (err) {
      $('tiBackupMsg').textContent = `Rollup failed: ${String(err)}`;
    }
  });
}
