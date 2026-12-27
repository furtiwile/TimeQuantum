import { SESSION_IDX, SessionTuple, WorkClassification } from '../../domain/types';
import type { ProjectLike, SpDataInput, TagLike, TaskLike } from '../../domain/interfaces';
import { addDays, formatDayKey, parseDayKey } from '../../domain/time';

export interface CachedFilterEntry {
  taskTagsRef: Record<string, string[]> | undefined;
  matchingLeafTasks: TaskLike[];
  statusCache: Map<string, WorkClassification>;
}

export interface SpIndex {
  allById: Map<string, TaskLike>;
  leafTasks: TaskLike[];
  projectById: Map<string, ProjectLike>;
  tagById: Map<string, TagLike>;
  filterCache: Map<string, CachedFilterEntry>;
  tasksRef: TaskLike[];
  tasksLen: number;
  archivedRef: TaskLike[];
  archivedLen: number;
  projectsRef: ProjectLike[];
  projectsLen: number;
  tagsRef: TagLike[];
  tagsLen: number;
}

const spIndexCache = new WeakMap<SpDataInput, SpIndex>();

/** Returns cached SP task/project/tag lookup structures when array references and lengths are unchanged. */
export function getOrBuildSpIndex(sp: SpDataInput): SpIndex {
  const cached = spIndexCache.get(sp);
  if (
    cached &&
    cached.tasksRef === sp.tasks &&
    cached.tasksLen === sp.tasks.length &&
    cached.archivedRef === sp.archivedTasks &&
    cached.archivedLen === sp.archivedTasks.length &&
    cached.projectsRef === sp.projects &&
    cached.projectsLen === sp.projects.length &&
    cached.tagsRef === sp.tags &&
    cached.tagsLen === sp.tags.length
  ) {
    return cached;
  }

  const allById = new Map<string, TaskLike>();
  for (let i = 0; i < sp.archivedTasks.length; i++) {
    const t = sp.archivedTasks[i];
    allById.set(t.id, t);
  }
  for (let i = 0; i < sp.tasks.length; i++) {
    const t = sp.tasks[i];
    allById.set(t.id, t);
  }
  const leafTasks: TaskLike[] = [];
  for (const t of allById.values()) {
    if (!t.subTaskIds?.length) leafTasks.push(t);
  }

  const projectById = new Map<string, ProjectLike>();
  for (let i = 0; i < sp.projects.length; i++) {
    const p = sp.projects[i];
    projectById.set(p.id, p);
  }
  const tagById = new Map<string, TagLike>();
  for (let i = 0; i < sp.tags.length; i++) {
    const t = sp.tags[i];
    tagById.set(t.id, t);
  }

  const entry: SpIndex = {
    allById,
    leafTasks,
    projectById,
    tagById,
    filterCache: new Map(),
    tasksRef: sp.tasks,
    tasksLen: sp.tasks.length,
    archivedRef: sp.archivedTasks,
    archivedLen: sp.archivedTasks.length,
    projectsRef: sp.projects,
    projectsLen: sp.projects.length,
    tagsRef: sp.tags,
    tagsLen: sp.tags.length,
  };
  spIndexCache.set(sp, entry);
  return entry;
}

interface SortedMeta {
  len: number;
  firstSec: number;
  lastSec: number;
  sorted: boolean;
}

const sortedArrayCache = new WeakMap<readonly unknown[], SortedMeta>();

function isArraySortedBySec<T extends readonly [number, ...unknown[]]>(arr: readonly T[]): boolean {
  const len = arr.length;
  if (len <= 1) return true;
  const firstSec = arr[0][0];
  const lastSec = arr[len - 1][0];
  const cached = sortedArrayCache.get(arr);
  if (cached && cached.len === len && cached.firstSec === firstSec && cached.lastSec === lastSec) {
    return cached.sorted;
  }
  let sorted = true;
  let prev = firstSec;
  for (let i = 1; i < len; i++) {
    const cur = arr[i][0];
    if (cur < prev) {
      sorted = false;
      break;
    }
    prev = cur;
  }
  sortedArrayCache.set(arr, { len, firstSec, lastSec, sorted });
  return sorted;
}

/**
 * Returns `[startIdx, endIdx)` bounds for tuples whose `[0]` epoch-second timestamp
 * lies within `[minSec, maxSec]` when sorted; returns `null` if unsorted.
 */
export function findSortedRangeBounds<T extends readonly [number, ...unknown[]]>(
  arr: readonly T[],
  minSec: number,
  maxSec: number,
): [number, number] | null {
  const len = arr.length;
  if (len === 0) return [0, 0];
  if (!isArraySortedBySec(arr)) return null;

  let lo = 0;
  let hi = len;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (arr[mid][0] < minSec) lo = mid + 1;
    else hi = mid;
  }
  const start = lo;

  hi = len;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (arr[mid][0] <= maxSec) lo = mid + 1;
    else hi = mid;
  }
  return [start, lo];
}

/** Binary-search slices sorted sessions to `[minSec, maxSec]`, falling back safely if unsorted. */
export function sliceSessionsByTimeRange(
  sessions: SessionTuple[],
  minSec: number,
  maxSec: number,
): SessionTuple[] {
  const bounds = findSortedRangeBounds(sessions, minSec, maxSec);
  if (bounds) return sessions.slice(bounds[0], bounds[1]);
  const out: SessionTuple[] = [];
  for (let i = 0; i < sessions.length; i++) {
    const s = sessions[i];
    const startSec = s[SESSION_IDX.START_SEC];
    if (startSec >= minSec && startSec <= maxSec) out.push(s);
  }
  return out;
}

/** Conservative `[minSec, maxSec]` bounds for chronological day keys with +/-1 day margin. */
export function rangeTimeBoundsSec(days: readonly string[], diffMs: number): [number, number] {
  if (days.length === 0) return [Infinity, -Infinity];
  const first = days[0];
  const last = days[days.length - 1];
  const minDay = first <= last ? first : last;
  const maxDay = first <= last ? last : first;
  const minSec = Math.floor((parseDayKey(minDay).getTime() + diffMs) / 1000) - 86_400;
  const maxSec = Math.floor((parseDayKey(maxDay).getTime() + diffMs) / 1000) + 172_800;
  return [minSec, maxSec];
}

export interface ContiguousDayMatcher {
  minSec: number;
  maxSec: number;
  matches(epochSec: number): boolean;
}

/**
 * DST-safe fast range matcher for contiguous chronological day keys.
 * Interior timestamps match via two integer comparisons (zero `formatDayKey`).
 */
export function createContiguousDayMatcher(
  days: readonly string[],
  diffMs: number,
  existingDaySet?: Set<string>,
): ContiguousDayMatcher {
  if (days.length === 0) {
    return { minSec: Infinity, maxSec: -Infinity, matches: () => false };
  }
  const [minSec, maxSec] = rangeTimeBoundsSec(days, diffMs);
  const first = days[0];
  const last = days[days.length - 1];
  const minDay = first <= last ? first : last;
  const maxDay = first <= last ? last : first;
  const innerStartSec = Math.floor((parseDayKey(minDay).getTime() + diffMs) / 1000) + 7_200;
  const innerEndSec = Math.floor((parseDayKey(addDays(maxDay, 1)).getTime() + diffMs) / 1000) - 7_200;
  let daySet = existingDaySet ?? null;
  return {
    minSec,
    maxSec,
    matches(epochSec: number): boolean {
      if (epochSec >= innerStartSec && epochSec < innerEndSec) return true;
      if (!daySet) daySet = new Set(days);
      return daySet.has(formatDayKey(epochSec * 1000, diffMs));
    },
  };
}
