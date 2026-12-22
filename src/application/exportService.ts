import { BackupPayload, SESSION_IDX, SESSION_KIND, SessionTuple } from '../domain/types';
import { isValidSessionTuple, sanitizeHabitsMap, sanitizeStringArray, sanitizeStringMap } from '../domain/config';
import { formatDayKey, formatIsoLocalTimestamp } from '../domain/time';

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
  return {
    schema: 1,
    exportedAt: typeof parsed.exportedAt === 'string' ? parsed.exportedAt : new Date().toISOString(),
    pluginVersion: typeof parsed.pluginVersion === 'string' ? parsed.pluginVersion : 'unknown',
    sessions: parsed.sessions.filter(isValidSessionTuple),
    summaries: parsed.summaries && typeof parsed.summaries === 'object' ? parsed.summaries : {},
    taskTitles: sanitizeStringMap(parsed.taskTitles),
    projectTitles: sanitizeStringMap(parsed.projectTitles),
    taskParents: sanitizeStringMap(parsed.taskParents),
    taskNotes: sanitizeStringMap(parsed.taskNotes),
    habits: sanitizeHabitsMap(parsed.habits),
    deletedHabitIds: sanitizeStringArray(parsed.deletedHabitIds),
    deletedSessionKeys: sanitizeStringArray(parsed.deletedSessionKeys),
  };
}

function escapeCsvCell(value: string): string {
  return /[",\r\n]/.test(value) ? `"${value.replace(/"/g, '""')}"` : value;
}

export function buildSessionsCsv(
  sessions: SessionTuple[],
  taskTitles: Record<string, string>,
  projectTitles: Record<string, string>,
  startOfNextDayDiffMs = 0,
): string {
  const header = ['date', 'start', 'end', 'duration_min', 'task_id', 'task', 'project_id', 'project', 'kind'];
  const rows: string[] = [header.join(',')];

  const sorted = [...sessions].sort((a, b) => a[SESSION_IDX.START_SEC] - b[SESSION_IDX.START_SEC]);
  for (const [startSec, durSec, taskId, projId, kind] of sorted) {
    const startMs = startSec * 1000;
    const endMs = (startSec + durSec) * 1000;
    const kindLabel =
      kind === SESSION_KIND.WORK ? 'work' : kind === SESSION_KIND.BREAK ? 'break' : 'idle_discarded';
    const cells = [
      formatDayKey(startMs, startOfNextDayDiffMs),
      formatIsoLocalTimestamp(startMs),
      formatIsoLocalTimestamp(endMs),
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
