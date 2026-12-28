import type { BackupPayload, HostSnapshot, NotesCompressionMode, NotesStorageEstimateReport } from '../../../../domain/types';
import type { FileDownloadPort } from '../../../../domain/interfaces';
import { clampNotesCompressionDays, normalizeNotesCompressionMode } from '../../../../domain/config';
import { buildSessionsCsv, parseBackupJson, serializeBackupJson } from '../../../../application/storage/exportService';
import { summarizeBackupPreview } from '../../../../application/storage/backupService';
import { $, el } from '../../core/dom';
import { sendHostMessage } from '../../core/hostClient';
import { formatBytes, registerDataTabRefresher } from './settingsControls';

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
    $<HTMLInputElement>('tiNotesDaysSlider').value = String(Math.min(30, draftDays));
    $<HTMLInputElement>('tiNotesDaysInput').value = String(draftDays);
  };

  const renderBackupStatsAndNotes = (snap: HostSnapshot | null) => {
    const statsEl = $('tiBackupStats');
    const summaryEl = $('tiNotesStorageSummary');
    if (!snap) {
      statsEl.replaceChildren();
      summaryEl.textContent = '';
      return;
    }
    const stats: ReadonlyArray<[string, string]> = [
      [String(snap.store.sessions.length), 'Raw Sessions'],
      [String(Object.keys(snap.store.summaries || {}).length), 'Rolled-Up Months'],
      [String(Object.keys(snap.store.taskNotes || {}).length), 'Saved Notes'],
      [snap.store.oldestSessionMonth || '—', 'Oldest Raw Month'],
    ];
    const statsFrag = document.createDocumentFragment();
    for (const [val, lbl] of stats) {
      const chip = el('div', 'ti-stat-chip');
      chip.append(el('div', 'ti-stat-chip-val', val), el('div', 'ti-stat-chip-lbl', lbl));
      statsFrag.append(chip);
    }
    statsEl.replaceChildren(statsFrag);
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

    const archiveEl = $('tiArchiveStatusSummary');
    const ai = snap.store.archiveInfo;
    if (ai && ai.years.length > 0) {
      const loadedNote = ai.loadedYears.length > 0 ? ` · loaded: ${ai.loadedYears.join(', ')}` : '';
      const bytesNote = ai.totalCompressedBytes > 0 ? ` · ${formatBytes(ai.totalCompressedBytes)} compressed` : '';
      archiveEl.textContent = `Cold archives: ${ai.years.join(', ')} (${ai.archiveKeyCount} key${ai.archiveKeyCount === 1 ? '' : 's'}${bytesNote}${loadedNote})`;
    } else {
      archiveEl.textContent = 'No cold archives yet — expired sessions & telemetry move here losslessly.';
    }
  };

  let pendingImportPayload: BackupPayload | null = null;
  let importInFlight = false;
  let notesApplyInFlight = false;
  let pruneInFlight = false;
  const hideImportPreview = () => {
    pendingImportPayload = null;
    $('tiImportPreview').classList.add('hidden');
    $<HTMLInputElement>('tiImportRestorePrefsCb').checked = false;
  };

  registerDataTabRefresher((snap) => {
    renderBackupStatsAndNotes(snap);
    if (snap) {
      draftMode = normalizeNotesCompressionMode(snap.prefs.notesCompressionMode);
      draftDays = clampNotesCompressionDays(snap.prefs.notesCompressionDays);
    }
    syncNotesControls();
    $('tiNotesEstimateContainer').classList.add('hidden');
    $('tiNotesEstimateContainer').replaceChildren();
    hideImportPreview();
    $('tiBackupMsg').textContent = '';
  });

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
    if (notesApplyInFlight) return;
    notesApplyInFlight = true;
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
    } finally {
      notesApplyInFlight = false;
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
      const bodyFrag = document.createDocumentFragment();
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
        bodyFrag.append(tr);
      }
      tbody.append(bodyFrag);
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
      const fullPayload = await sendHostMessage<BackupPayload>({ type: 'exportBackup' });
      const csv = buildSessionsCsv(
        fullPayload.sessions,
        fullPayload.taskTitles,
        fullPayload.projectTitles,
        snap.dayContext.startOfNextDayDiffMs,
      );
      const filename = `time-quantum-sessions-${snap.dayContext.todayStr}.csv`;
      await downloader.download(filename, csv, 'text/csv');
      $('tiBackupMsg').textContent = `Exported ${fullPayload.sessions.length} rows to ${filename}.`;
    } catch (err) {
      $('tiBackupMsg').textContent = `CSV export failed: ${String(err)}`;
    }
  });

  $('tiImportFile').addEventListener('change', async (e) => {
    const input = e.target as HTMLInputElement;
    const file = input.files?.[0];
    if (!file) return;
    try {
      const payload = parseBackupJson(await file.text());
      pendingImportPayload = payload;
      const snap = getSnapshot();
      const preview = summarizeBackupPreview(
        payload,
        snap?.store.sessions || [],
        snap?.dayContext.startOfNextDayDiffMs || 0,
      );
      const span = preview.oldestDay && preview.newestDay ? ` (${preview.oldestDay} – ${preview.newestDay})` : '';
      $('tiImportPreviewText').textContent =
        `Contains ${preview.totalSessions} session(s)${span} · ${preview.newSessions} new · ${preview.habitCount} habit(s) · ${preview.noteCount} note(s).`;
      $('tiImportRestorePrefsRow').classList.toggle('hidden', !preview.hasPrefs);
      $<HTMLInputElement>('tiImportRestorePrefsCb').checked = false;
      $('tiImportPreview').classList.remove('hidden');
      $('tiBackupMsg').textContent = '';
    } catch (err) {
      hideImportPreview();
      $('tiBackupMsg').textContent = `Import failed: ${String(err)}`;
    } finally {
      input.value = '';
    }
  });

  $('tiImportCancelBtn').addEventListener('click', () => {
    hideImportPreview();
    $('tiBackupMsg').textContent = 'Import cancelled.';
  });

  $('tiImportConfirmBtn').addEventListener('click', async () => {
    if (!pendingImportPayload || importInFlight) return;
    importInFlight = true;
    const payload = pendingImportPayload;
    const restorePrefs = $<HTMLInputElement>('tiImportRestorePrefsCb').checked;
    try {
      const res = await sendHostMessage<{ ok: boolean; addedSessions: number; snapshot: HostSnapshot }>({
        type: 'importBackup',
        payload,
        restorePrefs,
      });
      hideImportPreview();
      onSnapshotUpdated(res.snapshot);
      renderBackupStatsAndNotes(res.snapshot);
      const prefNote = restorePrefs && payload.prefs ? ' Preferences restored.' : '';
      $('tiBackupMsg').textContent = `Imported! Added ${res.addedSessions} new session(s) after deduplication.${prefNote}`;
    } catch (err) {
      $('tiBackupMsg').textContent = `Import failed: ${String(err)}`;
    } finally {
      importInFlight = false;
    }
  });

  $('tiPruneBtn').addEventListener('click', async () => {
    if (pruneInFlight) return;
    pruneInFlight = true;
    try {
      const res = await sendHostMessage<{ ok: boolean; rolledUp: number; snapshot: HostSnapshot }>({ type: 'pruneNow' });
      onSnapshotUpdated(res.snapshot);
      renderBackupStatsAndNotes(res.snapshot);
      $('tiBackupMsg').textContent = `Archived ${res.rolledUp} expired session(s) into cold yearly archives.`;
    } catch (err) {
      $('tiBackupMsg').textContent = `Archive failed: ${String(err)}`;
    } finally {
      pruneInFlight = false;
    }
  });
}
