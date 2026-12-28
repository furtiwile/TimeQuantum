import type { SpDataInput } from '../../../domain/interfaces';
import { parseDayKey } from '../../../domain/time';

export const MIN_SPLIT_DURATION_SEC = 180;

export interface ActivitySuggestion {
  taskId: string;
  title: string;
  titleLower: string;
  projectId: string;
  projectName: string;
  projectLower: string;
  note: string;
}

export interface ActivitySuggestionsInput {
  tasks: SpDataInput['tasks'] | undefined;
  archivedTasks: SpDataInput['archivedTasks'] | undefined;
  projects: SpDataInput['projects'] | undefined;
  taskTitles: Record<string, string> | undefined;
  taskNotes: Record<string, string> | undefined;
  projectTitles: Record<string, string> | undefined;
}

export interface CompiledActivitySuggestions {
  byTitle: Map<string, ActivitySuggestion>;
  sorted: ActivitySuggestion[];
}

export type ResolvedTimeRange =
  | { ok: true; startSec: number; endSec: number; durationSec: number }
  | { ok: false; error: string };

/** Combines a logical day key and `HH:MM` wall-clock string into epoch seconds with cutoff rollover. */
export function combineLogicalDayAndTime(
  dayKey: string,
  hhmm: string,
  startOfNextDayDiffMs: number,
): number {
  const [hRaw, mRaw] = hhmm.split(':').map(Number);
  const safeH = Number.isFinite(hRaw) ? Math.min(23, Math.max(0, Math.trunc(hRaw))) : 0;
  const safeM = Number.isFinite(mRaw) ? Math.min(59, Math.max(0, Math.trunc(mRaw))) : 0;
  const dt = parseDayKey(dayKey);
  dt.setHours(safeH, safeM, 0, 0);
  if (startOfNextDayDiffMs > 0 && (safeH * 60 + safeM) * 60_000 < startOfNextDayDiffMs) {
    dt.setDate(dt.getDate() + 1);
  }
  return Math.floor(dt.getTime() / 1000);
}

/** Validates and resolves start/end `HH:MM` inputs on a logical day, handling DST-safe overnight wrap. */
export function resolveActivityTimeRange(
  dayKey: string,
  startHhmm: string,
  endHhmm: string,
  startOfNextDayDiffMs: number,
): ResolvedTimeRange {
  if (!dayKey || !startHhmm || !endHhmm) {
    return { ok: false, error: 'Please provide date, start time, and end time.' };
  }
  const dayCutoffMs = Math.max(0, Number.isFinite(startOfNextDayDiffMs) ? startOfNextDayDiffMs : 0);
  const startSec = combineLogicalDayAndTime(dayKey, startHhmm, dayCutoffMs);
  let endSec = combineLogicalDayAndTime(dayKey, endHhmm, dayCutoffMs);

  if (endSec <= startSec) {
    const startDt = new Date(endSec * 1000);
    startDt.setDate(startDt.getDate() + 1);
    const nextDayEndSec = Math.floor(startDt.getTime() / 1000);
    const logicalEndDt = parseDayKey(dayKey);
    logicalEndDt.setDate(logicalEndDt.getDate() + 1);
    const logicalDayEndSec = Math.floor(logicalEndDt.getTime() / 1000) + Math.floor(dayCutoffMs / 1000);
    if (nextDayEndSec > startSec && nextDayEndSec <= logicalDayEndSec) {
      endSec = nextDayEndSec;
    }
  }

  if (endSec <= startSec) {
    return { ok: false, error: 'End time must be after start time.' };
  }
  return { ok: true, startSec, endSec, durationSec: endSec - startSec };
}

export function canSplitActivityEntry(durationSec: number): boolean {
  return Number.isFinite(durationSec) && durationSec >= MIN_SPLIT_DURATION_SEC;
}

export function computeSplitMidpointSec(startSec: number, endSec: number): number {
  return Math.round((startSec + endSec) / 2);
}

/** Builds deduplicated, code-unit sorted activity suggestions with precomputed lowercase keys. */
export function buildActivitySuggestions(input: ActivitySuggestionsInput): CompiledActivitySuggestions {
  const projMap = new Map((input.projects || []).map((p) => [p.id, p]));
  const byTitle = new Map<string, ActivitySuggestion>();
  const addSuggestion = (taskId: string, title: string, projectId: string, note: string) => {
    const clean = title.trim();
    if (!clean) return;
    const key = clean.toLowerCase();
    if (byTitle.has(key)) return;
    const p = projectId ? projMap.get(projectId) : undefined;
    const projectName = p?.title || input.projectTitles?.[projectId] || '';
    byTitle.set(key, {
      taskId,
      title: clean,
      titleLower: key,
      projectId,
      projectName,
      projectLower: projectName.toLowerCase(),
      note,
    });
  };
  for (const t of input.tasks || []) {
    addSuggestion(t.id, t.title || '', t.projectId || '', t.notes || '');
  }
  for (const t of input.archivedTasks || []) {
    addSuggestion(t.id, t.title || '', t.projectId || '', t.notes || '');
  }
  for (const [id, title] of Object.entries(input.taskTitles || {})) {
    addSuggestion(id, title, '', input.taskNotes?.[id] || '');
  }
  const sorted = Array.from(byTitle.values()).sort((a, b) =>
    a.titleLower < b.titleLower ? -1 : a.titleLower > b.titleLower ? 1 : 0,
  );
  return { byTitle, sorted };
}

/** Early-exit substring filter returning up to `limit` matching suggestions. */
export function filterActivitySuggestions(
  sorted: ReadonlyArray<ActivitySuggestion>,
  query: string,
  limit = 40,
): ActivitySuggestion[] {
  const q = query.trim().toLowerCase();
  const max = Math.max(0, limit);
  const matches: ActivitySuggestion[] = [];
  for (let i = 0; i < sorted.length && matches.length < max; i++) {
    const s = sorted[i];
    if (!q || s.titleLower.includes(q) || s.projectLower.includes(q)) {
      matches.push(s);
    }
  }
  return matches;
}
