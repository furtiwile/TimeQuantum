import {
  BackupPayload,
  BootView,
  GroupByMode,
  HostSnapshot,
  NotesCompressionMode,
  NotesStorageEstimateReport,
  RangePeriod,
  TopBarMode,
  VisualToggles,
} from '../../domain/types';
import type { FileDownloadPort, SpDataInput } from '../../domain/interfaces';
import {
  clampHoverIdleSeconds,
  clampNotesCompressionDays,
  colorForKey,
  normalizeNotesCompressionMode,
} from '../../domain/config';
import { buildSessionsCsv, parseBackupJson, serializeBackupJson } from '../../application/exportService';
import { $, el } from './dom';
import { sendHostMessage } from './hostClient';
import { createCustomSelect, CustomSelectController } from './customControls';
import { syncTopBarMode } from './toolbar';

let defaultProjSelect: CustomSelectController | null = null;
let defaultTagSelect: CustomSelectController | null = null;

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  const kb = bytes / 1024;
  return kb < 1024 ? `${kb.toFixed(1)} KB` : `${(kb / 1024).toFixed(2)} MB`;
}

export const CHART_TOGGLE_DEFS: ReadonlyArray<[keyof VisualToggles, string]> = [
  ['showChartGantt', 'Daily / 7-day Gantt timeline'],
  ['showChartDailyBars', 'Stacked daily bar chart (with goal line)'],
  ['showChartFocusRatio', 'Focus ratio donut (deep / shallow / break / idle)'],
  ['showChartTopTasks', 'Breakdown donut & ranked list'],
  ['showChartWeeklyTrend', 'Last 12 weeks trend'],
  ['showChartFocusTrend', 'Focus vs. fragmentation trend line'],
  ['showChartFatigueCurve', 'Break timing & fatigue curve'],
  ['showChartWorkdayDrift', 'Start/end workday drift'],
  ['showChartHistograms', 'Session & break length histograms'],
  ['showChartHourHeatmap', 'Hour-of-day productivity heatmap'],
  ['showChartEstimateAccuracy', 'Estimate vs. actual accuracy'],
  ['showChartMonthCalendar', 'Monthly calendar heatmap (Month tab)'],
  ['showChartYearOverview', 'Year overview (Year tab)'],
  ['showChartHabits', 'Habits & focus correlation'],
  ['showChartVelocity', 'Task completion & velocity'],
  ['showChartTagTrend', 'Historical tag breakdown'],
  ['showChartReschedule', 'Reschedules & recurring tasks'],
  ['showChartGoalHistory', 'Daily goal history'],
  ['showChartDeviceBreakdown', 'Per-device breakdown'],
  ['showChartPlanAdherence', 'Plan adherence'],
];

export const INSIGHT_TOGGLE_DEFS: ReadonlyArray<[keyof VisualToggles, string]> = [
  ['showInsightContextSwitches', 'Context-switch counter'],
  ['showInsightDeepWork', 'Deep-work & longest session KPI'],
  ['showInsightCallouts', 'Smart coaching callouts (all)'],
  ['showCalloutFragmentedFocus', 'Callout: fragmented focus / deep work'],
  ['showCalloutLongStretch', 'Callout: long stretch without break'],
  ['showCalloutHighSwitching', 'Callout: high context switching'],
  ['showCalloutPeakWindow', 'Callout: peak focus window'],
  ['showCalloutBestDeepWindow', 'Callout: best deep-work window'],
  ['showCalloutInterruptedTask', 'Callout: interrupted task alert'],
  ['showInsightPeriodComparison', 'Period-over-period delta'],
  ['showInsightWorkdaySpan', 'Workday span & consistency'],
  ['showFeatureSessionSplitMerge', 'Session split & merge controls'],
  ['showFeatureProjectGoals', 'Per-project weekly target bars'],
  ['showFeatureComparePeriods', 'Compare two periods button'],
];

let deviceSaveTimer: ReturnType<typeof setTimeout> | null = null;
let idleSaveTimer: ReturnType<typeof setTimeout> | null = null;
let customizeBackdropWired = false;

export function openCustomizeDialog(
  getSnapshot: () => HostSnapshot | null,
  onChange: () => void,
  onSavePrefs: () => Promise<void>,
  spData: SpDataInput | null = null,
  onDeviceLabelSaved?: (next: HostSnapshot) => void,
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

  const syncBootButtons = () => {
    const cur = getSnapshot();
    if (!cur) return;
    document.querySelectorAll<HTMLButtonElement>('[data-default-view]').forEach((btn) => {
      btn.setAttribute('aria-pressed', String(btn.dataset.defaultView === cur.prefs.defaultView));
    });
    document.querySelectorAll<HTMLButtonElement>('[data-default-period]').forEach((btn) => {
      btn.setAttribute('aria-pressed', String(btn.dataset.defaultPeriod === cur.prefs.defaultPeriod));
    });
    document.querySelectorAll<HTMLButtonElement>('[data-default-group]').forEach((btn) => {
      btn.setAttribute('aria-pressed', String(btn.dataset.defaultGroup === cur.prefs.defaultGroupBy));
    });
    document.querySelectorAll<HTMLButtonElement>('[data-topbar-mode]').forEach((btn) => {
      btn.setAttribute('aria-pressed', String(btn.dataset.topbarMode === (cur.prefs.topBarMode || 'sticky')));
    });
  };
  syncBootButtons();
  document.querySelectorAll<HTMLButtonElement>('[data-topbar-mode]').forEach((btn) => {
    btn.onclick = () => {
      const cur = getSnapshot();
      if (!cur) return;
      const mode = btn.dataset.topbarMode as TopBarMode;
      cur.prefs.topBarMode = mode;
      syncTopBarMode(mode);
      syncBootButtons();
      void onSavePrefs();
    };
  });
  document.querySelectorAll<HTMLButtonElement>('[data-default-view]').forEach((btn) => {
    btn.onclick = () => {
      const cur = getSnapshot();
      if (!cur) return;
      cur.prefs.defaultView = btn.dataset.defaultView as BootView;
      syncBootButtons();
      void onSavePrefs();
    };
  });
  document.querySelectorAll<HTMLButtonElement>('[data-default-period]').forEach((btn) => {
    btn.onclick = () => {
      const cur = getSnapshot();
      if (!cur) return;
      cur.prefs.defaultPeriod = btn.dataset.defaultPeriod as RangePeriod;
      syncBootButtons();
      void onSavePrefs();
    };
  });
  document.querySelectorAll<HTMLButtonElement>('[data-default-group]').forEach((btn) => {
    btn.onclick = () => {
      const cur = getSnapshot();
      if (!cur) return;
      cur.prefs.defaultGroupBy = btn.dataset.defaultGroup as GroupByMode;
      syncBootButtons();
      void onSavePrefs();
    };
  });

  if (!defaultProjSelect) defaultProjSelect = createCustomSelect($('tiDefaultProjectWrap'), 'All Projects');
  if (!defaultTagSelect) defaultTagSelect = createCustomSelect($('tiDefaultTagWrap'), 'All Tags');
  defaultProjSelect.close();
  defaultTagSelect.close();
  defaultProjSelect.setOptions(
    [
      { value: 'all', label: 'All Projects' },
      ...(spData?.projects || []).map((p) => ({
        value: p.id,
        label: p.title || p.id,
        color: colorForKey(p.id, p.theme?.primary),
      })),
    ],
    snap.prefs.defaultProjectId || 'all',
  );
  defaultTagSelect.setOptions(
    [
      { value: 'all', label: 'All Tags' },
      ...(spData?.tags || []).map((t) => ({
        value: t.id,
        label: t.title || t.id,
        color: colorForKey(t.id, (t as { color?: string }).color),
      })),
    ],
    snap.prefs.defaultTagId || 'all',
  );
  defaultProjSelect.setOnChange((val) => {
    const cur = getSnapshot();
    if (!cur) return;
    cur.prefs.defaultProjectId = val;
    void onSavePrefs();
  });
  defaultTagSelect.setOnChange((val) => {
    const cur = getSnapshot();
    if (!cur) return;
    cur.prefs.defaultTagId = val;
    void onSavePrefs();
  });

  const dialog = $<HTMLDialogElement>('tiCustomizeDialog');
  if (!customizeBackdropWired) {
    customizeBackdropWired = true;
    dialog.addEventListener('click', (e) => {
      if (e.target !== dialog) return;
      const rect = dialog.getBoundingClientRect();
      const inside =
        e.clientX >= rect.left &&
        e.clientX <= rect.right &&
        e.clientY >= rect.top &&
        e.clientY <= rect.bottom;
      if (!inside) dialog.close();
    });
  }

  const idleInput = $<HTMLInputElement>('tiHoverIdleSeconds');
  idleInput.value = String(snap.prefs.hoverIdleRefreshSeconds);
  const saveIdle = () => {
    const cur = getSnapshot();
    if (!cur) return;
    const clamped = clampHoverIdleSeconds(Number(idleInput.value));
    cur.prefs.hoverIdleRefreshSeconds = clamped;
    void onSavePrefs();
  };
  idleInput.oninput = () => {
    if (idleSaveTimer !== null) clearTimeout(idleSaveTimer);
    idleSaveTimer = setTimeout(saveIdle, 350);
  };
  idleInput.onchange = () => {
    if (idleSaveTimer !== null) clearTimeout(idleSaveTimer);
    saveIdle();
    idleInput.value = String(getSnapshot()?.prefs.hoverIdleRefreshSeconds ?? 180);
  };

  const deviceInput = $<HTMLInputElement>('tiDeviceLabelInput');
  deviceInput.value = snap.store.ownDeviceLabel || '';
  const saveDeviceLabel = async () => {
    try {
      const res = await sendHostMessage<{ ok: boolean; snapshot: HostSnapshot }>({
        type: 'setDeviceLabel',
        label: deviceInput.value.trim(),
      });
      onDeviceLabelSaved?.(res.snapshot);
    } catch {
      // Ignore save errors
    }
  };
  deviceInput.oninput = () => {
    if (deviceSaveTimer !== null) clearTimeout(deviceSaveTimer);
    deviceSaveTimer = setTimeout(() => void saveDeviceLabel(), 350);
  };
  deviceInput.onchange = () => {
    if (deviceSaveTimer !== null) clearTimeout(deviceSaveTimer);
    void saveDeviceLabel();
  };

  const goalsHost = $('tiProjectGoalsList');
  goalsHost.replaceChildren();
  for (const p of spData?.projects || []) {
    const row = el('div', 'row');
    row.style.alignItems = 'center';
    row.style.justifyContent = 'space-between';
    const lbl = el('span', 'text-sm', p.title || p.id);
    const input = el('input');
    input.type = 'number';
    input.min = '0';
    input.max = '168';
    input.step = '0.5';
    input.placeholder = '0h';
    input.style.width = '88px';
    input.value = snap.prefs.projectWeeklyGoals?.[p.id] ? String(snap.prefs.projectWeeklyGoals[p.id]) : '';
    input.onchange = () => {
      const cur = getSnapshot();
      if (!cur) return;
      const val = Number(input.value);
      if (!cur.prefs.projectWeeklyGoals) cur.prefs.projectWeeklyGoals = {};
      if (Number.isFinite(val) && val > 0) cur.prefs.projectWeeklyGoals[p.id] = val;
      else delete cur.prefs.projectWeeklyGoals[p.id];
      onChange();
      void onSavePrefs();
    };
    row.append(lbl, input);
    goalsHost.append(row);
  }

  dialog.showModal();
}

export function wireBackupDialog(
  getSnapshot: () => HostSnapshot | null,
  downloader: FileDownloadPort,
  onSnapshotUpdated: (next: HostSnapshot) => void,
): void {
  let draftMode: NotesCompressionMode = 'after_days';
  let draftDays = 7;

  const syncNotesControls = () => {
    document.querySelectorAll<HTMLButtonElement>('[data-notes-mode]').forEach((btn) => {
      btn.setAttribute('aria-pressed', btn.dataset.notesMode === draftMode ? 'true' : 'false');
    });
    $('tiNotesDaysRow').classList.toggle('hidden', draftMode !== 'after_days');
    const slider = $<HTMLInputElement>('tiNotesDaysSlider');
    const num = $<HTMLInputElement>('tiNotesDaysInput');
    slider.value = String(Math.min(30, draftDays));
    num.value = String(draftDays);
  };

  const renderBackupStatsAndNotes = (snap: HostSnapshot | null) => {
    const statsEl = $('tiBackupStats');
    statsEl.replaceChildren();
    const summaryEl = $('tiNotesStorageSummary');
    if (!snap) {
      summaryEl.textContent = '';
      return;
    }
    const stats: ReadonlyArray<[string, string]> = [
      [String(snap.store.sessions.length), 'Raw Sessions'],
      [String(Object.keys(snap.store.summaries).length), 'Rolled-Up Months'],
      [String(Object.keys(snap.store.taskNotes || {}).length), 'Saved Notes'],
      [snap.store.oldestSessionMonth || '—', 'Oldest Raw Month'],
    ];
    for (const [val, lbl] of stats) {
      const chip = el('div', 'ti-stat-chip');
      chip.append(el('div', 'ti-stat-chip-val', val), el('div', 'ti-stat-chip-lbl', lbl));
      statsEl.append(chip);
    }
    const ns = snap.store.notesStorage;
    if (ns) {
      const total = ns.recentBytes + ns.archiveBytes;
      const archLabel = ns.archiveCompressed ? 'compressed' : 'plain';
      const rollupNote = ns.lastRollupDay ? ` · Last rollover: ${ns.lastRollupDay}` : '';
      summaryEl.textContent =
        `Current size: ${formatBytes(total)} (${formatBytes(ns.recentBytes)} plain recent + ${formatBytes(ns.archiveBytes)} ${archLabel} archive)${rollupNote}`;
    } else {
      summaryEl.textContent = 'No note storage stats yet.';
    }
  };

  $('tiBackupBtn').addEventListener('click', () => {
    const snap = getSnapshot();
    renderBackupStatsAndNotes(snap);
    if (snap) {
      draftMode = normalizeNotesCompressionMode(snap.prefs.notesCompressionMode);
      draftDays = clampNotesCompressionDays(snap.prefs.notesCompressionDays);
    }
    syncNotesControls();
    $('tiNotesEstimateContainer').classList.add('hidden');
    $('tiNotesEstimateContainer').replaceChildren();
    $('tiBackupMsg').textContent = '';
    $<HTMLDialogElement>('tiBackupDialog').showModal();
  });
  $('tiBackupCloseBtn').addEventListener('click', () => $<HTMLDialogElement>('tiBackupDialog').close());

  document.querySelectorAll<HTMLButtonElement>('[data-notes-mode]').forEach((btn) => {
    btn.addEventListener('click', () => {
      draftMode = normalizeNotesCompressionMode(btn.dataset.notesMode);
      syncNotesControls();
    });
  });

  const slider = $<HTMLInputElement>('tiNotesDaysSlider');
  const numInput = $<HTMLInputElement>('tiNotesDaysInput');
  slider.addEventListener('input', () => {
    draftDays = clampNotesCompressionDays(Number(slider.value));
    numInput.value = String(draftDays);
  });
  numInput.addEventListener('change', () => {
    draftDays = clampNotesCompressionDays(Number(numInput.value));
    slider.value = String(Math.min(30, draftDays));
    numInput.value = String(draftDays);
  });

  $('tiNotesApplyBtn').addEventListener('click', async () => {
    try {
      const res = await sendHostMessage<{ ok: boolean; snapshot: HostSnapshot }>({
        type: 'applyNotesCompression',
        mode: draftMode,
        days: draftDays,
      });
      onSnapshotUpdated(res.snapshot);
      renderBackupStatsAndNotes(res.snapshot);
      $('tiBackupMsg').textContent =
        draftMode === 'off'
          ? 'Note compression turned off (all notes stored plain).'
          : draftMode === 'always'
            ? 'All notes compressed.'
            : `Keeping last ${draftDays} day(s) plain; older notes compressed.`;
    } catch (err) {
      $('tiBackupMsg').textContent = `Compression update failed: ${String(err)}`;
    }
  });

  $('tiNotesEstimateBtn').addEventListener('click', async () => {
    const container = $('tiNotesEstimateContainer');
    container.classList.remove('hidden');
    container.textContent = 'Calculating…';
    try {
      const res = await sendHostMessage<{ ok: boolean; report: NotesStorageEstimateReport }>({
        type: 'estimateNotesStorage',
      });
      const table = el('table', 'ti-estimate-table');
      const thead = el('thead');
      const hRow = el('tr');
      for (const h of ['Option', 'Plain', 'Compressed', 'Total', 'vs. Now']) {
        hRow.append(el('th', '', h));
      }
      thead.append(hRow);
      const tbody = el('tbody');
      for (const row of res.report.estimates) {
        const tr = el('tr');
        const delta =
          row.savedBytes > 0
            ? `−${formatBytes(row.savedBytes)}`
            : row.savedBytes < 0
              ? `+${formatBytes(-row.savedBytes)}`
              : '0 B';
        tr.append(
          el('td', '', row.label),
          el('td', '', formatBytes(row.recentBytes)),
          el('td', '', formatBytes(row.archiveBytes)),
          el('td', '', formatBytes(row.totalBytes)),
          el('td', '', delta),
        );
        tbody.append(tr);
      }
      table.append(thead, tbody);
      container.replaceChildren(table);
    } catch (err) {
      container.textContent = `Estimate failed: ${String(err)}`;
    }
  });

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
