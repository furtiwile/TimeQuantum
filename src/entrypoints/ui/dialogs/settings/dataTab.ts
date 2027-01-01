import type {
  BackupDeviceScope,
  BackupExportOptions,
  BackupPayload,
  BackupRangeScope,
  BackupReminderDays,
  HostSnapshot,
  LocalBackupReceipt,
  NotesCompressionMode,
  NotesStorageEstimateReport,
} from '../../../../domain/types';
import type { FileDownloadPort } from '../../../../domain/interfaces';
import { clampNotesCompressionDays, normalizeNotesCompressionMode } from '../../../../domain/config';
import {
  buildHabitsCsv,
  buildSessionsCsv,
  compressBackupGzip,
  parseBackupFileBytes,
  serializeBackupJson,
} from '../../../../application/storage/exportService';
import {
  BackupIntegrityStatus,
  BackupPreview,
  computeStoreBackupHash,
  summarizeBackupPreview,
  verifyBackupIntegrity,
} from '../../../../application/storage/backupService';
import { utf8ByteLength } from '../../../../application/storage/compression';
import { $, el, iconEl } from '../../core/dom';
import { sendHostMessage } from '../../core/hostClient';
import { formatBytes, registerDataTabRefresher } from './settingsControls';

function formatRelativeBackupTime(ms: number, daysSince: number | null): string {
  const dt = new Date(ms);
  const hh = String(dt.getHours()).padStart(2, '0');
  const mm = String(dt.getMinutes()).padStart(2, '0');
  if (daysSince === 0) return `Today at ${hh}:${mm}`;
  if (daysSince === 1) return `Yesterday at ${hh}:${mm}`;
  if (daysSince !== null) return `${daysSince} day(s) ago`;
  return `${dt.toISOString().slice(0, 10)} ${hh}:${mm}`;
}

function formatDeltaSummary(deltaSessions: number, deltaNotes: number, deltaHabits: number): string {
  const parts: string[] = [];
  if (deltaSessions !== 0) parts.push(`${deltaSessions > 0 ? '+' : ''}${deltaSessions} session${Math.abs(deltaSessions) === 1 ? '' : 's'}`);
  if (deltaNotes !== 0) parts.push(`${deltaNotes > 0 ? '+' : ''}${deltaNotes} note${Math.abs(deltaNotes) === 1 ? '' : 's'}`);
  if (deltaHabits !== 0) parts.push(`${deltaHabits > 0 ? '+' : ''}${deltaHabits} habit${Math.abs(deltaHabits) === 1 ? '' : 's'}`);
  return parts.length > 0 ? parts.join(', ') : 'edits since last backup';
}

function buildIntegrityBadge(status: BackupIntegrityStatus): HTMLElement {
  const meta: Record<BackupIntegrityStatus, [string, string]> = {
    verified: ['verified', 'Checksum verified'],
    legacy: ['info', 'Legacy backup (no checksum)'],
    mismatch: ['error', 'Checksum mismatch — file may be modified or corrupted'],
  };
  const [icon, label] = meta[status];
  const pill = el('span', `ti-integrity-pill ti-integrity-pill--${status}`);
  pill.append(iconEl(icon), document.createTextNode(label));
  return pill;
}

export function wireBackupDialog(
  getSnapshot: () => HostSnapshot | null,
  downloader: FileDownloadPort,
  onSnapshotUpdated: (next: HostSnapshot) => void,
): void {
  let draftMode: NotesCompressionMode = 'after_days';
  let draftDays = 7;
  let customRange: BackupRangeScope = 'all';
  let customDevice: BackupDeviceScope = 'all';
  let customFormat: 'json.gz' | 'json' = 'json.gz';

  const syncNotesControls = () => {
    document.querySelectorAll<HTMLButtonElement>('[data-notes-mode]').forEach((btn) => {
      btn.setAttribute('aria-pressed', btn.dataset.notesMode === draftMode ? 'true' : 'false');
    });
    $('tiNotesDaysRow').classList.toggle('hidden', draftMode !== 'after_days');
    $<HTMLInputElement>('tiNotesDaysSlider').value = String(Math.min(30, draftDays));
    $<HTMLInputElement>('tiNotesDaysInput').value = String(draftDays);
  };

  const syncCustomExportControls = () => {
    document.querySelectorAll<HTMLButtonElement>('[data-exp-range]').forEach((btn) => {
      btn.setAttribute('aria-pressed', String(btn.dataset.expRange === customRange));
    });
    document.querySelectorAll<HTMLButtonElement>('[data-exp-device]').forEach((btn) => {
      btn.setAttribute('aria-pressed', String(btn.dataset.expDevice === customDevice));
    });
    document.querySelectorAll<HTMLButtonElement>('[data-exp-format]').forEach((btn) => {
      btn.setAttribute('aria-pressed', String(btn.dataset.expFormat === customFormat));
    });
  };

  const syncReminderButtons = (days: number) => {
    document.querySelectorAll<HTMLButtonElement>('[data-backup-reminder]').forEach((btn) => {
      btn.setAttribute('aria-pressed', String(Number(btn.dataset.backupReminder) === days));
    });
  };

  const renderHealthCard = (snap: HostSnapshot | null) => {
    const card = $('tiBackupHealthCard');
    const iconElNode = $('tiBackupHealthIcon');
    const titleEl = $('tiBackupHealthTitle');
    const subEl = $('tiBackupHealthSub');
    const historyDetails = $('tiBackupHistoryDetails');
    const historyList = $('tiBackupHistoryList');

    card.classList.remove('ti-backup-health--ok', 'ti-backup-health--warn');
    if (!snap) {
      titleEl.textContent = 'Backup status unavailable';
      subEl.textContent = '';
      historyDetails.classList.add('hidden');
      return;
    }

    const status = snap.backupStatus;
    const reminderDays = snap.powerPrefs?.backupReminderDays ?? 30;
    syncReminderButtons(reminderDays);

    if (!status || !status.lastReceipt) {
      card.classList.add('ti-backup-health--warn');
      iconElNode.textContent = 'cloud_off';
      titleEl.textContent = 'No full backup recorded on this device yet';
      const hasData = (status?.currentSessionCount ?? snap.store.sessions.length) > 0;
      subEl.textContent = hasData
        ? `${snap.store.sessions.length} session(s) stored in sync. Download a .json.gz backup for offline protection.`
        : 'Start tracking or export a baseline backup anytime.';
    } else if (!status.hasChangesSinceBackup) {
      card.classList.add('ti-backup-health--ok');
      iconElNode.textContent = 'verified_user';
      titleEl.textContent = 'Backed up on this device';
      subEl.textContent = `Last full backup: ${formatRelativeBackupTime(status.lastReceipt.exportedAtMs, status.daysSinceLastBackup)} (${status.lastReceipt.filename}) · 0 changes since backup`;
    } else {
      card.classList.add(status.isOverdue ? 'ti-backup-health--warn' : 'ti-backup-health--ok');
      iconElNode.textContent = status.isOverdue ? 'warning_amber' : 'shield';
      const when = formatRelativeBackupTime(status.lastReceipt.exportedAtMs, status.daysSinceLastBackup);
      const delta = formatDeltaSummary(status.deltaSessions, status.deltaNotes, status.deltaHabits);
      titleEl.textContent = status.isOverdue ? `Backup overdue (${status.daysSinceLastBackup}d since last)` : 'Changes pending since last backup';
      subEl.textContent = `Last full backup: ${when} (${status.lastReceipt.filename}) · ${delta}`;
    }

    const history = status?.history || [];
    if (history.length === 0) {
      historyDetails.classList.add('hidden');
      historyList.replaceChildren();
    } else {
      historyDetails.classList.remove('hidden');
      const frag = document.createDocumentFragment();
      for (const h of history) {
        const row = el('div', 'ti-backup-history-row');
        const left = el('div', 'stack');
        left.style.gap = '2px';
        left.append(
          el('strong', '', h.filename),
          el('span', 'text-muted', `${h.exportedDay} · ${h.scope === 'full' ? 'Full' : 'Custom'} · ${h.sessionCount} sess · ${h.noteCount} notes`),
        );
        const right = el('span', 'text-muted', `${formatBytes(h.byteSize)}${h.integrityHash ? ` · #${h.integrityHash.slice(0, 6)}` : ''}`);
        row.append(left, right);
        frag.append(row);
      }
      historyList.replaceChildren(frag);
    }

    const showSettingsDot = Boolean(status?.isOverdue);
    document.getElementById('tiDataBackupDot')?.classList.toggle('hidden', !showSettingsDot);
  };

  const renderBackupStatsAndNotes = (snap: HostSnapshot | null) => {
    renderHealthCard(snap);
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

  const runBackupDownload = async (
    format: 'json.gz' | 'json',
    scope: 'full' | 'custom',
    options?: BackupExportOptions,
  ): Promise<boolean> => {
    const msgEl = $('tiBackupMsg');
    try {
      const payload = await sendHostMessage<BackupPayload>({ type: 'exportBackup', options });
      const today = getSnapshot()?.dayContext.todayStr || 'export';
      const suffix = scope === 'custom' ? '-custom' : '';
      const filename = `time-quantum-backup${suffix}-${today}.${format}`;
      let byteSize = 0;
      if (format === 'json.gz') {
        const gz = compressBackupGzip(payload);
        byteSize = gz.byteLength;
        await downloader.download(filename, gz, 'application/gzip');
      } else {
        const json = serializeBackupJson(payload);
        byteSize = utf8ByteLength(json);
        await downloader.download(filename, json, 'application/json');
      }
      const snap = getSnapshot();
      const receipt: LocalBackupReceipt = {
        exportedAtMs: Date.now(),
        exportedDay: today,
        filename,
        scope,
        format,
        byteSize,
        sessionCount: payload.sessions.length,
        noteCount: Object.keys(payload.taskNotes || {}).length,
        habitCount: Object.keys(payload.habits || {}).length,
        dataHash:
          scope === 'full' && snap?.backupStatus?.currentDataHash
            ? snap.backupStatus.currentDataHash
            : snap
              ? computeStoreBackupHash(snap.store)
              : '',
        integrityHash: payload.integrityHash || '',
      };
      try {
        const recRes = await sendHostMessage<{ ok: boolean; snapshot: HostSnapshot }>({
          type: 'recordLocalBackup',
          receipt,
        });
        onSnapshotUpdated(recRes.snapshot);
        renderBackupStatsAndNotes(recRes.snapshot);
      } catch {
        // Download succeeded even if receipt persistence failed
      }
      msgEl.textContent = `Exported ${payload.sessions.length} session(s) (${formatBytes(byteSize)}) to ${filename}.`;
      return true;
    } catch (err) {
      msgEl.textContent = `Export failed: ${String(err)}`;
      return false;
    }
  };

  let pendingImportPayload: BackupPayload | null = null;
  let importInFlight = false;
  let notesApplyInFlight = false;
  let pruneInFlight = false;

  const hideImportPreview = () => {
    pendingImportPayload = null;
    $('tiImportPreview').classList.add('hidden');
    $('tiImportIntegrityBadge').classList.add('hidden');
    $('tiImportIntegrityBadge').replaceChildren();
    $<HTMLInputElement>('tiImportRestorePrefsCb').checked = false;
    $<HTMLInputElement>('tiImportSafetyBackupCb').checked = true;
  };

  const hideVerifyResult = () => {
    $('tiVerifyResult').classList.add('hidden');
    $('tiVerifyResult').replaceChildren();
  };

  const verifyPayloadAgainstHost = async (
    payload: BackupPayload,
  ): Promise<{ preview: BackupPreview; integrity: BackupIntegrityStatus }> => {
    try {
      const res = await sendHostMessage<{ ok: boolean; preview: BackupPreview; integrity: BackupIntegrityStatus }>({
        type: 'verifyBackup',
        payload,
      });
      if (res?.ok && res.preview) return { preview: res.preview, integrity: res.integrity };
    } catch {
      // Fallback to local snapshot comparison
    }
    const snap = getSnapshot();
    return {
      preview: summarizeBackupPreview(
        payload,
        snap?.store.sessions || [],
        snap?.dayContext.startOfNextDayDiffMs || 0,
      ),
      integrity: verifyBackupIntegrity(payload),
    };
  };

  registerDataTabRefresher((snap) => {
    renderBackupStatsAndNotes(snap);
    if (snap) {
      draftMode = normalizeNotesCompressionMode(snap.prefs.notesCompressionMode);
      draftDays = clampNotesCompressionDays(snap.prefs.notesCompressionDays);
    }
    syncNotesControls();
    syncCustomExportControls();
    $('tiNotesEstimateContainer').classList.add('hidden');
    $('tiNotesEstimateContainer').replaceChildren();
    hideImportPreview();
    hideVerifyResult();
    $('tiBackupMsg').textContent = '';
  });

  $('tiQuickBackupBtn').addEventListener('click', () => void runBackupDownload('json.gz', 'full'));
  $('tiExportGzipBtn').addEventListener('click', () => void runBackupDownload('json.gz', 'full'));
  $('tiExportJsonBtn').addEventListener('click', () => void runBackupDownload('json', 'full'));

  document.querySelectorAll<HTMLButtonElement>('[data-backup-reminder]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const snap = getSnapshot();
      if (!snap) return;
      const days = Number(btn.dataset.backupReminder) as BackupReminderDays;
      syncReminderButtons(days);
      try {
        const res = await sendHostMessage<{ ok: boolean; snapshot: HostSnapshot }>({
          type: 'saveDevicePowerPrefs',
          powerPrefs: { ...snap.powerPrefs, backupReminderDays: days },
        });
        onSnapshotUpdated(res.snapshot);
        renderBackupStatsAndNotes(res.snapshot);
        $('tiBackupMsg').textContent = days === 0 ? 'Backup reminders turned off on this device.' : `Backup reminder set to every ${days} day(s) on this device.`;
      } catch (err) {
        $('tiBackupMsg').textContent = `Could not update reminder: ${String(err)}`;
      }
    });
  });

  document.querySelectorAll<HTMLButtonElement>('[data-exp-range]').forEach((btn) => {
    btn.addEventListener('click', () => {
      customRange = (btn.dataset.expRange || 'all') as BackupRangeScope;
      syncCustomExportControls();
    });
  });
  document.querySelectorAll<HTMLButtonElement>('[data-exp-device]').forEach((btn) => {
    btn.addEventListener('click', () => {
      customDevice = (btn.dataset.expDevice || 'all') as BackupDeviceScope;
      syncCustomExportControls();
    });
  });
  document.querySelectorAll<HTMLButtonElement>('[data-exp-format]').forEach((btn) => {
    btn.addEventListener('click', () => {
      customFormat = btn.dataset.expFormat === 'json' ? 'json' : 'json.gz';
      syncCustomExportControls();
    });
  });

  $('tiCustomExportBtn').addEventListener('click', () => {
    const options: BackupExportOptions = {
      includeSessions: $<HTMLInputElement>('tiCustomExpSessions').checked,
      includeNotes: $<HTMLInputElement>('tiCustomExpNotes').checked,
      includeHabits: $<HTMLInputElement>('tiCustomExpHabits').checked,
      includeTelemetry: $<HTMLInputElement>('tiCustomExpTelemetry').checked,
      includePrefs: $<HTMLInputElement>('tiCustomExpPrefs').checked,
      range: customRange,
      deviceScope: customDevice,
    };
    const isDefaultFull =
      options.includeSessions &&
      options.includeNotes &&
      options.includeHabits &&
      options.includeTelemetry &&
      options.includePrefs &&
      options.range === 'all' &&
      options.deviceScope === 'all';
    void runBackupDownload(customFormat, isDefaultFull ? 'full' : 'custom', options);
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
      $('tiBackupMsg').textContent = `Exported ${fullPayload.sessions.length} session row(s) to ${filename}.`;
    } catch (err) {
      $('tiBackupMsg').textContent = `CSV export failed: ${String(err)}`;
    }
  });

  $('tiExportHabitsCsvBtn').addEventListener('click', async () => {
    const snap = getSnapshot();
    if (!snap) return;
    try {
      const fullPayload = await sendHostMessage<BackupPayload>({ type: 'exportBackup' });
      const csv = buildHabitsCsv(fullPayload.habits || {});
      const filename = `time-quantum-habits-${snap.dayContext.todayStr}.csv`;
      await downloader.download(filename, csv, 'text/csv');
      $('tiBackupMsg').textContent = `Exported habits to ${filename}.`;
    } catch (err) {
      $('tiBackupMsg').textContent = `Habits CSV export failed: ${String(err)}`;
    }
  });

  $('tiVerifyFile').addEventListener('change', async (e) => {
    const input = e.target as HTMLInputElement;
    const file = input.files?.[0];
    if (!file) return;
    hideImportPreview();
    const box = $('tiVerifyResult');
    box.classList.remove('hidden');
    box.textContent = 'Verifying backup…';
    try {
      const bytes = new Uint8Array(await file.arrayBuffer());
      const payload = parseBackupFileBytes(bytes);
      const { preview, integrity } = await verifyPayloadAgainstHost(payload);
      const span = preview.oldestDay && preview.newestDay ? ` (${preview.oldestDay} – ${preview.newestDay})` : '';
      const info = el(
        'div',
        'text-sm',
        `${file.name}: ${preview.totalSessions} session(s)${span} · ${preview.newSessions} not yet on this device · ${preview.habitCount} habit(s) · ${preview.noteCount} note(s).`,
      );
      info.style.marginTop = '6px';
      box.replaceChildren(buildIntegrityBadge(integrity), info);
      $('tiBackupMsg').textContent = '';
    } catch (err) {
      box.replaceChildren(buildIntegrityBadge('mismatch'), el('div', 'text-sm', `Could not read ${file.name}: ${String(err)}`));
    } finally {
      input.value = '';
    }
  });

  $('tiImportFile').addEventListener('change', async (e) => {
    const input = e.target as HTMLInputElement;
    const file = input.files?.[0];
    if (!file) return;
    hideVerifyResult();
    try {
      const bytes = new Uint8Array(await file.arrayBuffer());
      const payload = parseBackupFileBytes(bytes);
      pendingImportPayload = payload;
      const { preview, integrity } = await verifyPayloadAgainstHost(payload);
      const span = preview.oldestDay && preview.newestDay ? ` (${preview.oldestDay} – ${preview.newestDay})` : '';
      const badgeHost = $('tiImportIntegrityBadge');
      badgeHost.replaceChildren(buildIntegrityBadge(integrity));
      badgeHost.classList.remove('hidden');
      $('tiImportPreviewText').textContent =
        `Contains ${preview.totalSessions} session(s)${span} · ${preview.newSessions} new · ${preview.habitCount} habit(s) · ${preview.noteCount} note(s).`;
      $('tiImportRestorePrefsRow').classList.toggle('hidden', !preview.hasPrefs);
      $<HTMLInputElement>('tiImportRestorePrefsCb').checked = false;
      $<HTMLInputElement>('tiImportSafetyBackupCb').checked = true;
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
    const downloadSafety = $<HTMLInputElement>('tiImportSafetyBackupCb').checked;
    try {
      if (downloadSafety) {
        const ok = await runBackupDownload('json.gz', 'full');
        if (!ok) {
          importInFlight = false;
          return;
        }
      }
      const res = await sendHostMessage<{ ok: boolean; addedSessions: number; snapshot: HostSnapshot }>({
        type: 'importBackup',
        payload,
        restorePrefs,
      });
      hideImportPreview();
      onSnapshotUpdated(res.snapshot);
      renderBackupStatsAndNotes(res.snapshot);
      const prefNote = restorePrefs && payload.prefs ? ' Preferences restored.' : '';
      const safetyNote = downloadSafety ? ' Safety backup saved.' : '';
      $('tiBackupMsg').textContent = `Imported! Added ${res.addedSessions} new session(s) after deduplication.${prefNote}${safetyNote}`;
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
