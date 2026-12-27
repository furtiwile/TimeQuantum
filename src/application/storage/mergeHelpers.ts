import {
  CompletionTuple,
  PendingRecurringEntry,
  RECURRING_OUTCOME,
  RecurringEventTuple,
  RescheduleTuple,
} from '../../domain/types';
import {
  isValidCompletionTuple,
  isValidRecurringEventTuple,
  isValidRescheduleTuple,
  sanitizeStringArray,
} from '../../domain/config';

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

export function mergeCompletionTupleLists(
  lists: ReadonlyArray<ReadonlyArray<CompletionTuple> | undefined>,
): CompletionTuple[] {
  const flat: CompletionTuple[] = [];
  let sorted = true;
  let prevSec = -Infinity;
  for (let i = 0; i < lists.length; i++) {
    const list = lists[i];
    if (!Array.isArray(list)) continue;
    for (let j = 0; j < list.length; j++) {
      const c = list[j];
      if (!isValidCompletionTuple(c)) continue;
      if (c[0] < prevSec) sorted = false;
      prevSec = c[0];
      flat.push(c);
    }
  }
  if (flat.length <= 1) return flat;
  if (!sorted) flat.sort((a, b) => a[0] - b[0]);

  let write = 0;
  let runStart = 0;
  let runSec = flat[0][0];
  for (let read = 0; read < flat.length; read++) {
    const cur = flat[read];
    if (cur[0] !== runSec) {
      runStart = write;
      runSec = cur[0];
    }
    let dup = false;
    for (let k = runStart; k < write; k++) {
      if (flat[k][1] === cur[1]) {
        dup = true;
        break;
      }
    }
    if (!dup) flat[write++] = cur;
  }
  flat.length = write;
  return flat;
}

export function mergeCompletionTuples(
  existing: CompletionTuple[] | undefined,
  incoming: CompletionTuple[] | undefined,
): CompletionTuple[] {
  return mergeCompletionTupleLists([existing, incoming]);
}

export function mergeRescheduleTupleLists(
  lists: ReadonlyArray<ReadonlyArray<RescheduleTuple> | undefined>,
): RescheduleTuple[] {
  const seen = new Set<string>();
  const out: RescheduleTuple[] = [];
  let sorted = true;
  let prevSec = -Infinity;
  for (let i = 0; i < lists.length; i++) {
    const list = lists[i];
    if (!Array.isArray(list)) continue;
    for (let j = 0; j < list.length; j++) {
      const r = list[j];
      if (!isValidRescheduleTuple(r)) continue;
      const k = `${r[1]}:${r[3]}:${r[4]}`;
      if (seen.has(k)) continue;
      seen.add(k);
      if (r[0] < prevSec) sorted = false;
      prevSec = r[0];
      out.push(r);
    }
  }
  if (!sorted) out.sort((a, b) => a[0] - b[0]);
  return out;
}

export function mergeRescheduleTuples(
  existing: RescheduleTuple[] | undefined,
  incoming: RescheduleTuple[] | undefined,
): RescheduleTuple[] {
  return mergeRescheduleTupleLists([existing, incoming]);
}

export function mergeRecurringEventTupleLists(
  lists: ReadonlyArray<ReadonlyArray<RecurringEventTuple> | undefined>,
): RecurringEventTuple[] {
  const map = new Map<string, RecurringEventTuple>();
  for (let i = 0; i < lists.length; i++) {
    const list = lists[i];
    if (!Array.isArray(list)) continue;
    for (let j = 0; j < list.length; j++) {
      const e = list[j];
      if (!isValidRecurringEventTuple(e)) continue;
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

export function mergeRecurringEventTuples(
  existing: RecurringEventTuple[] | undefined,
  incoming: RecurringEventTuple[] | undefined,
): RecurringEventTuple[] {
  return mergeRecurringEventTupleLists([existing, incoming]);
}
