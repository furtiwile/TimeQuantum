import {
  CompletionTuple,
  PendingRecurringEntry,
  RECURRING_OUTCOME,
  RecurringEventTuple,
  RescheduleTuple,
} from '../../domain/types';
import { sanitizeStringArray } from '../../domain/config';

export function mergeTaskTagsMap(
  target: Record<string, string[]>,
  incoming: Record<string, string[]> | undefined,
): void {
  if (!incoming || typeof incoming !== 'object') return;
  for (const [tid, tags] of Object.entries(incoming)) {
    if (Array.isArray(tags)) target[tid] = sanitizeStringArray(tags);
  }
}

export function mergeDailyGoalsMap(
  target: Record<string, number>,
  incoming: Record<string, number> | undefined,
): void {
  if (!incoming || typeof incoming !== 'object') return;
  for (const [day, mins] of Object.entries(incoming)) {
    if (typeof mins === 'number' && Number.isFinite(mins) && mins > 0) {
      target[day] = Math.round(mins);
    }
  }
}

export function mergePlanSnapshotsMap(
  target: Record<string, string[]>,
  incoming: Record<string, string[]> | undefined,
): void {
  if (!incoming || typeof incoming !== 'object') return;
  for (const [day, ids] of Object.entries(incoming)) {
    if (!target[day] && Array.isArray(ids)) {
      target[day] = sanitizeStringArray(ids);
    }
  }
}

export function mergePendingRecurringMap(
  target: Record<string, PendingRecurringEntry>,
  incoming: Record<string, PendingRecurringEntry> | undefined,
): void {
  if (!incoming || typeof incoming !== 'object') return;
  for (const [k, entry] of Object.entries(incoming)) {
    if (
      !entry ||
      typeof entry !== 'object' ||
      typeof entry.taskId !== 'string' ||
      typeof entry.repeatCfgId !== 'string' ||
      typeof entry.dueDay !== 'string'
    ) {
      continue;
    }
    const clean: PendingRecurringEntry = {
      taskId: entry.taskId,
      repeatCfgId: entry.repeatCfgId,
      dueDay: entry.dueDay,
      title: typeof entry.title === 'string' ? entry.title : entry.repeatCfgId,
    };
    if (!target[k] || clean.dueDay > target[k].dueDay) {
      target[k] = clean;
    }
  }
}

export function mergeCompletionTuples(
  existing: CompletionTuple[] | undefined,
  incoming: CompletionTuple[] | undefined,
): CompletionTuple[] {
  const map = new Map<string, CompletionTuple>();
  for (const c of existing || []) map.set(`${c[1]}:${c[0]}`, c);
  if (Array.isArray(incoming)) {
    for (const c of incoming) {
      if (Array.isArray(c) && c.length >= 6 && typeof c[0] === 'number' && typeof c[1] === 'string') {
        const k = `${c[1]}:${c[0]}`;
        if (!map.has(k)) map.set(k, c);
      }
    }
  }
  return Array.from(map.values());
}

export function mergeRescheduleTuples(
  existing: RescheduleTuple[] | undefined,
  incoming: RescheduleTuple[] | undefined,
): RescheduleTuple[] {
  const map = new Map<string, RescheduleTuple>();
  for (const r of existing || []) map.set(`${r[1]}:${r[3]}:${r[4]}`, r);
  if (Array.isArray(incoming)) {
    for (const r of incoming) {
      if (
        Array.isArray(r) &&
        r.length >= 5 &&
        typeof r[0] === 'number' &&
        typeof r[1] === 'string' &&
        typeof r[3] === 'string' &&
        typeof r[4] === 'string'
      ) {
        const k = `${r[1]}:${r[3]}:${r[4]}`;
        if (!map.has(k)) map.set(k, r);
      }
    }
  }
  return Array.from(map.values());
}

export function mergeRecurringEventTuples(
  existing: RecurringEventTuple[] | undefined,
  incoming: RecurringEventTuple[] | undefined,
): RecurringEventTuple[] {
  const map = new Map<string, RecurringEventTuple>();
  for (const e of existing || []) map.set(`${e[0]}:${e[1]}`, e);
  if (Array.isArray(incoming)) {
    for (const e of incoming) {
      if (!Array.isArray(e) || e.length < 3) continue;
      const k = `${e[0]}:${e[1]}`;
      const prev = map.get(k);
      if (
        !prev ||
        e[2] === RECURRING_OUTCOME.DONE ||
        (e[2] === RECURRING_OUTCOME.SKIPPED && prev[2] === RECURRING_OUTCOME.MISSED)
      ) {
        map.set(k, e);
      }
    }
  }
  return Array.from(map.values());
}
