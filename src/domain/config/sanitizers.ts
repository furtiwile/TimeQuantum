import {
  ActiveSessionCheckpoint,
  DeviceBlob,
  HabitRecord,
  MonthlySummary,
  SESSION_KIND,
  SessionTuple,
} from '../types/session';
import { BREAK_BUCKET_EDGES_SEC, SESSION_BUCKET_EDGES_SEC } from '../types/constants';
import {
  CompletionTuple,
  PendingRecurringEntry,
  RECURRING_OUTCOME,
  RecurringEventTuple,
  RescheduleTuple,
} from '../types/telemetry';

export function sessionKey(tuple: SessionTuple): string {
  return `${tuple[0]}:${tuple[1]}:${tuple[2]}:${tuple[4]}`;
}

export function createEmptyDeviceBlob(deviceId: string): DeviceBlob {
  return {
    schema: 1,
    deviceId,
    deviceLabel: '',
    updatedAt: Date.now(),
    sessions: [],
    summaries: {},
    taskTitles: {},
    projectTitles: {},
    taskParents: {},
    taskTags: {},
    tagTitles: {},
    dailyGoals: {},
    completions: [],
    reschedules: [],
    recurringEvents: [],
    recurringTitles: {},
    pendingRecurring: {},
    planSnapshots: {},
    habits: {},
    deletedHabitIds: [],
    deletedSessionKeys: [],
    activeSession: null,
  };
}

export function isValidSessionTuple(item: unknown): item is SessionTuple {
  return (
    Array.isArray(item) &&
    item.length === 5 &&
    typeof item[0] === 'number' &&
    Number.isFinite(item[0]) &&
    typeof item[1] === 'number' &&
    Number.isFinite(item[1]) &&
    item[1] >= 0 &&
    typeof item[2] === 'string' &&
    typeof item[3] === 'string' &&
    (item[4] === SESSION_KIND.WORK || item[4] === SESSION_KIND.BREAK || item[4] === SESSION_KIND.IDLE_DISCARDED)
  );
}

export function sanitizeStringMap(raw: unknown): Record<string, string> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    if (typeof v === 'string') out[k] = v;
  }
  return out;
}

export function sanitizeStringArray(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  return Array.from(new Set(raw.filter((v): v is string => typeof v === 'string' && v.length > 0)));
}

export function sanitizeHabitsMap(raw: unknown): Record<string, HabitRecord> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  const out: Record<string, HabitRecord> = {};
  for (const [id, item] of Object.entries(raw as Record<string, unknown>)) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
    const h = item as Partial<HabitRecord>;
    const countOnDay: Record<string, number> = {};
    if (h.countOnDay && typeof h.countOnDay === 'object' && !Array.isArray(h.countOnDay)) {
      for (const [d, v] of Object.entries(h.countOnDay as Record<string, unknown>)) {
        if (typeof v === 'number' && Number.isFinite(v) && v >= 0) {
          countOnDay[d] = v;
        }
      }
    }
    out[id] = {
      id: typeof h.id === 'string' && h.id ? h.id : id,
      title: typeof h.title === 'string' && h.title ? h.title : id,
      type: typeof h.type === 'string' && h.type ? h.type : 'ClickCounter',
      isEnabled: typeof h.isEnabled === 'boolean' ? h.isEnabled : true,
      countOnDay,
    };
  }
  return out;
}

export function sanitizeStringArrayMap(raw: unknown): Record<string, string[]> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  const out: Record<string, string[]> = {};
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    if (Array.isArray(v)) {
      const clean = v.filter((s): s is string => typeof s === 'string' && s.length > 0);
      if (clean.length > 0) out[k] = clean;
    }
  }
  return out;
}

export function sanitizeNumberMap(raw: unknown): Record<string, number> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  const out: Record<string, number> = {};
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    if (typeof v === 'number' && Number.isFinite(v) && v >= 0) out[k] = v;
  }
  return out;
}

export function sanitizeNestedNumberMap(raw: unknown): Record<string, Record<string, number>> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  const out: Record<string, Record<string, number>> = {};
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    const inner = sanitizeNumberMap(v);
    if (Object.keys(inner).length > 0) out[k] = inner;
  }
  return out;
}

export function sanitizeActiveSession(raw: unknown): ActiveSessionCheckpoint | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const a = raw as Partial<ActiveSessionCheckpoint>;
  if (typeof a.taskId !== 'string' || typeof a.startMs !== 'number' || !Number.isFinite(a.startMs)) {
    return null;
  }
  return {
    taskId: a.taskId,
    taskTitle: typeof a.taskTitle === 'string' ? a.taskTitle : '',
    projectId: typeof a.projectId === 'string' ? a.projectId : '',
    projectTitle: typeof a.projectTitle === 'string' ? a.projectTitle : '',
    startMs: a.startMs,
    startTimeSpentMs:
      typeof a.startTimeSpentMs === 'number' && Number.isFinite(a.startTimeSpentMs) ? a.startTimeSpentMs : 0,
    lastHeartbeatMs:
      typeof a.lastHeartbeatMs === 'number' && Number.isFinite(a.lastHeartbeatMs) ? a.lastHeartbeatMs : a.startMs,
    dayKey: typeof a.dayKey === 'string' ? a.dayKey : '',
  };
}

export function sanitizePendingRecurring(raw: unknown): Record<string, PendingRecurringEntry> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  const out: Record<string, PendingRecurringEntry> = {};
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    if (!v || typeof v !== 'object' || Array.isArray(v)) continue;
    const p = v as Partial<PendingRecurringEntry>;
    if (typeof p.taskId === 'string' && typeof p.repeatCfgId === 'string' && typeof p.dueDay === 'string') {
      out[k] = {
        taskId: p.taskId,
        repeatCfgId: p.repeatCfgId,
        dueDay: p.dueDay,
        title: typeof p.title === 'string' ? p.title : '',
      };
    }
  }
  return out;
}

function finiteNonNeg(val: unknown): number {
  return typeof val === 'number' && Number.isFinite(val) && val >= 0 ? val : 0;
}

function sanitizeNumberArray(raw: unknown, expectedLen: number): number[] {
  const out = new Array<number>(expectedLen).fill(0);
  if (!Array.isArray(raw)) return out;
  const limit = Math.min(expectedLen, raw.length);
  for (let i = 0; i < limit; i++) out[i] = finiteNonNeg(raw[i]);
  return out;
}

export function sanitizeSummariesMap(raw: unknown): Record<string, MonthlySummary> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  const out: Record<string, MonthlySummary> = {};
  for (const [month, item] of Object.entries(raw as Record<string, unknown>)) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
    const s = item as Partial<MonthlySummary>;
    out[month] = {
      month: typeof s.month === 'string' && s.month ? s.month : month,
      workSec: finiteNonNeg(s.workSec),
      breakSec: finiteNonNeg(s.breakSec),
      breakCount: finiteNonNeg(s.breakCount),
      sessionCount: finiteNonNeg(s.sessionCount),
      deepWorkSec: finiteNonNeg(s.deepWorkSec),
      contextSwitches: finiteNonNeg(s.contextSwitches),
      byProject: sanitizeNumberMap(s.byProject),
      sessionBuckets: sanitizeNumberArray(s.sessionBuckets, SESSION_BUCKET_EDGES_SEC.length + 1),
      breakBuckets: sanitizeNumberArray(s.breakBuckets, BREAK_BUCKET_EDGES_SEC.length + 1),
      hourTotalsSec: sanitizeNumberArray(s.hourTotalsSec, 24),
    };
  }
  return out;
}

export function sanitizeSummariesByDevice(raw: unknown): Record<string, Record<string, MonthlySummary>> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  const out: Record<string, Record<string, MonthlySummary>> = {};
  for (const [devId, map] of Object.entries(raw as Record<string, unknown>)) {
    if (!map || typeof map !== 'object' || Array.isArray(map)) continue;
    out[devId] = sanitizeSummariesMap(map);
  }
  return out;
}

export function isValidCompletionTuple(c: unknown): c is CompletionTuple {
  return (
    Array.isArray(c) &&
    c.length >= 6 &&
    typeof c[0] === 'number' &&
    Number.isFinite(c[0]) &&
    typeof c[1] === 'string' &&
    typeof c[2] === 'string' &&
    typeof c[3] === 'number' &&
    Number.isFinite(c[3]) &&
    typeof c[4] === 'number' &&
    Number.isFinite(c[4]) &&
    typeof c[5] === 'number' &&
    Number.isFinite(c[5])
  );
}

export function isValidRescheduleTuple(r: unknown): r is RescheduleTuple {
  return (
    Array.isArray(r) &&
    r.length >= 5 &&
    typeof r[0] === 'number' &&
    Number.isFinite(r[0]) &&
    typeof r[1] === 'string' &&
    typeof r[2] === 'string' &&
    typeof r[3] === 'string' &&
    typeof r[4] === 'string'
  );
}

export function isValidRecurringEventTuple(e: unknown): e is RecurringEventTuple {
  return (
    Array.isArray(e) &&
    e.length >= 3 &&
    typeof e[0] === 'string' &&
    typeof e[1] === 'string' &&
    (e[2] === RECURRING_OUTCOME.DONE || e[2] === RECURRING_OUTCOME.SKIPPED || e[2] === RECURRING_OUTCOME.MISSED)
  );
}

export function sanitizeCompletionTuples(raw: unknown): CompletionTuple[] {
  return Array.isArray(raw) ? raw.filter(isValidCompletionTuple) : [];
}

export function sanitizeRescheduleTuples(raw: unknown): RescheduleTuple[] {
  return Array.isArray(raw) ? raw.filter(isValidRescheduleTuple) : [];
}

export function sanitizeRecurringEventTuples(raw: unknown): RecurringEventTuple[] {
  return Array.isArray(raw) ? raw.filter(isValidRecurringEventTuple) : [];
}

export function parseDeviceBlob(raw: string | null, fallbackDeviceId: string): DeviceBlob {
  if (!raw) return createEmptyDeviceBlob(fallbackDeviceId);
  try {
    const parsed = JSON.parse(raw) as Partial<DeviceBlob>;
    if (!parsed || typeof parsed !== 'object') return createEmptyDeviceBlob(fallbackDeviceId);
    const sessions = Array.isArray(parsed.sessions) ? parsed.sessions.filter(isValidSessionTuple) : [];
    const completions = sanitizeCompletionTuples(parsed.completions);
    const reschedules = sanitizeRescheduleTuples(parsed.reschedules);
    const recurringEvents = sanitizeRecurringEventTuples(parsed.recurringEvents);
    const noteUpdatedAt = sanitizeNumberMap(parsed.noteUpdatedAt);
    const habitEditUpdatedAt = sanitizeNestedNumberMap(parsed.habitEditUpdatedAt);
    const taskRepeatCfgIds = sanitizeStringMap(parsed.taskRepeatCfgIds);
    return {
      schema: 1,
      deviceId: typeof parsed.deviceId === 'string' && parsed.deviceId ? parsed.deviceId : fallbackDeviceId,
      deviceLabel: typeof parsed.deviceLabel === 'string' ? parsed.deviceLabel.trim().slice(0, 32) : '',
      updatedAt: typeof parsed.updatedAt === 'number' ? parsed.updatedAt : Date.now(),
      sessions,
      summaries: sanitizeSummariesMap(parsed.summaries),
      taskTitles: sanitizeStringMap(parsed.taskTitles),
      projectTitles: sanitizeStringMap(parsed.projectTitles),
      taskParents: sanitizeStringMap(parsed.taskParents),
      taskTags: sanitizeStringArrayMap(parsed.taskTags),
      tagTitles: sanitizeStringMap(parsed.tagTitles),
      ...(Object.keys(taskRepeatCfgIds).length > 0 ? { taskRepeatCfgIds } : {}),
      dailyGoals: sanitizeNumberMap(parsed.dailyGoals),
      completions,
      reschedules,
      recurringEvents,
      recurringTitles: sanitizeStringMap(parsed.recurringTitles),
      pendingRecurring: sanitizePendingRecurring(parsed.pendingRecurring),
      planSnapshots: sanitizeStringArrayMap(parsed.planSnapshots),
      habits: sanitizeHabitsMap(parsed.habits),
      ...(Object.keys(habitEditUpdatedAt).length > 0 ? { habitEditUpdatedAt } : {}),
      ...(Object.keys(noteUpdatedAt).length > 0 ? { noteUpdatedAt } : {}),
      deletedHabitIds: sanitizeStringArray(parsed.deletedHabitIds),
      deletedSessionKeys: sanitizeStringArray(parsed.deletedSessionKeys),
      activeSession: sanitizeActiveSession(parsed.activeSession),
    };
  } catch {
    return createEmptyDeviceBlob(fallbackDeviceId);
  }
}
