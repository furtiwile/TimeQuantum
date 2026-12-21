/**
 * Local backup export/import helpers (JSON archive + RFC-4180 CSV).
 */
import { BackupPayload, SessionTuple } from './types';
import { formatDayKey, isValidSessionTuple } from './storage';

export function serializeBackupJson(payload: BackupPayload): string {
  return JSON.stringify(payload, null, 2);
}

export function parseBackupJson(raw: string): BackupPayload {
  const parsed = JSON.parse(raw) as Partial<BackupPayload>;
  if (!parsed || typeof parsed !== 'object' || parsed.schema !== 1) {
    throw new Error('Invalid backup format: expected TimeQuantum schema v1 JSON.');
  }
  if (!Array.isArray(parsed.sessions)) {
    throw new Error('Invalid backup format: missing sessions array.');
  }
  const sessions = parsed.sessions.filter(isValidSessionTuple);
  return {
    schema: 1,
    exportedAt: typeof parsed.exportedAt === 'string' ? parsed.exportedAt : new Date().toISOString(),
    pluginVersion: typeof parsed.pluginVersion === 'string' ? parsed.pluginVersion : 'unknown',
    sessions,
    summaries: parsed.summaries && typeof parsed.summaries === 'object' ? parsed.summaries : {},
    taskTitles: parsed.taskTitles && typeof parsed.taskTitles === 'object' ? parsed.taskTitles : {},
    projectTitles: parsed.projectTitles && typeof parsed.projectTitles === 'object' ? parsed.projectTitles : {},
  };
}

function escapeCsvCell(value: string): string {
  if (/[",\r\n]/.test(value)) {
    return `"${value.replace(/"/g, '""')}"`;
  }
  return value;
}

function formatIsoLocalTime(epochMs: number): string {
  const d = new Date(epochMs);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

export function buildSessionsCsv(
  sessions: SessionTuple[],
  taskTitles: Record<string, string>,
  projectTitles: Record<string, string>,
  startOfNextDayDiffMs = 0,
): string {
  const header = ['date', 'start', 'end', 'duration_min', 'task_id', 'task', 'project_id', 'project', 'kind'];
  const rows: string[] = [header.join(',')];

  const sorted = [...sessions].sort((a, b) => a[0] - b[0]);
  for (const [startSec, durSec, taskId, projId, kind] of sorted) {
    const startMs = startSec * 1000;
    const endMs = (startSec + durSec) * 1000;
    const kindLabel = kind === 0 ? 'work' : kind === 1 ? 'break' : 'idle_discarded';
    const cells = [
      formatDayKey(startMs, startOfNextDayDiffMs),
      formatIsoLocalTime(startMs),
      formatIsoLocalTime(endMs),
      (durSec / 60).toFixed(2),
      taskId,
      taskTitles[taskId] || '',
      projId,
      projectTitles[projId] || '',
      kindLabel,
    ];
    rows.push(cells.map(escapeCsvCell).join(','));
  }

  return rows.join('\n');
}

export async function triggerDownload(
  filename: string,
  content: string,
  mimeType: string,
  downloadApi?: (name: string, data: string) => Promise<void>,
): Promise<void> {
  if (typeof downloadApi === 'function') {
    try {
      await downloadApi(filename, content);
      return;
    } catch {
      // Fall through to Blob download
    }
  }
  const blob = new Blob([content], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
