import {
  CompletionTuple,
  DEFAULT_CONFIG,
  DEFAULT_PREFS,
  DeviceSessionBucket,
  HabitRecord,
  MergedStoreData,
  PluginConfig,
  RECURRING_OUTCOME,
  RecurringEventTuple,
  RescheduleTuple,
  SESSION_KIND,
  SessionTuple,
  UiPreferences,
} from '../../domain/types';
import type { SpDataInput } from '../../domain/interfaces';
import { addDays, formatDayKey, parseDayKey } from '../../domain/time';

export interface DemoDataset {
  store: MergedStoreData;
  spData: SpDataInput;
  config: PluginConfig;
  prefs: UiPreferences;
}

/** Deterministic Mulberry32 PRNG so showcase screenshots are crisp and repeatable. */
function createRng(seed: number): () => number {
  let s = seed | 0;
  return () => {
    s = (s + 0x6d2b79f5) | 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const DEMO_PROJECTS = [
  { id: 'proj_api', title: 'Platform API', color: '#3b82f6' },
  { id: 'proj_design', title: 'Product Design', color: '#8b5cf6' },
  { id: 'proj_learn', title: 'Learning', color: '#10b981' },
  { id: 'proj_ops', title: 'Operations', color: '#f59e0b' },
  { id: 'proj_life', title: 'Personal', color: '#ec4899' },
] as const;

const DEMO_TAGS = [
  { id: 'tag_deep', title: 'deep-work', color: '#22c55e' },
  { id: 'tag_meet', title: 'meeting', color: '#f97316' },
  { id: 'tag_review', title: 'review', color: '#06b6d4' },
  { id: 'tag_docs', title: 'docs', color: '#a855f7' },
  { id: 'tag_bug', title: 'bugfix', color: '#ef4444' },
  { id: 'tag_res', title: 'research', color: '#eab308' },
] as const;

const DEMO_TASK_DEFS: ReadonlyArray<{
  id: string;
  title: string;
  projectId: string;
  tags: string[];
  parentId?: string;
  estMin: number;
  note?: string;
}> = [
  { id: 't_auth', title: 'OAuth token refresh pipeline', projectId: 'proj_api', tags: ['tag_deep', 'tag_bug'], estMin: 180, note: 'Checklist:\n- Rotate refresh tokens atomically\n- Add retry backoff for 429 responses\n- Verify mobile reconnect flow' },
  { id: 't_api_parent', title: 'v2 Billing Endpoints', projectId: 'proj_api', tags: ['tag_deep'], estMin: 240 },
  { id: 't_api_sub1', title: 'Implement usage metering webhook', projectId: 'proj_api', tags: ['tag_deep'], parentId: 't_api_parent', estMin: 120, note: 'Idempotency key stored in Redis with 24h TTL.\nPayload verified with HMAC-SHA256.' },
  { id: 't_api_sub2', title: 'Write OpenAPI schema & examples', projectId: 'proj_api', tags: ['tag_docs'], parentId: 't_api_parent', estMin: 90, note: 'Cover error shapes 400, 401, 409, and 429.' },
  { id: 't_ui_ds', title: 'Refactor modal & button tokens', projectId: 'proj_design', tags: ['tag_deep', 'tag_review'], estMin: 150, note: 'Standardized control height to 36px across top bar and dialogs.' },
  { id: 't_ui_flow', title: 'Onboarding flow wireframes', projectId: 'proj_design', tags: ['tag_res'], estMin: 120, note: 'Tested 2-step vs 3-step setup with 4 users. 2-step cut drop-off by 30%.' },
  { id: 't_ui_audit', title: 'Dark-mode contrast audit', projectId: 'proj_design', tags: ['tag_review'], estMin: 90 },
  { id: 't_learn_sys', title: 'Read Designing Data-Intensive Apps', projectId: 'proj_learn', tags: ['tag_deep', 'tag_res'], estMin: 120, note: 'Chapter 7 notes: snapshot isolation prevents phantom reads in most OLTP workloads.' },
  { id: 't_learn_rust', title: 'Rust async runtime exercises', projectId: 'proj_learn', tags: ['tag_deep'], estMin: 100 },
  { id: 't_ops_ci', title: 'Optimize CI build cache', projectId: 'proj_ops', tags: ['tag_bug', 'tag_docs'], estMin: 90, note: 'Reduced average release build time from 3m40s to 58s.' },
  { id: 't_ops_sync', title: 'Team sprint sync', projectId: 'proj_ops', tags: ['tag_meet'], estMin: 45 },
  { id: 't_ops_pr', title: 'Code reviews & triage', projectId: 'proj_ops', tags: ['tag_review'], estMin: 60 },
  { id: 't_life_plan', title: 'Weekly planning & review', projectId: 'proj_life', tags: ['tag_docs'], estMin: 45, note: 'Reviewed weekly goals, trimmed backlog, blocked deep-work mornings.' },
  { id: 't_life_budget', title: 'Monthly budget check-in', projectId: 'proj_life', tags: ['tag_review'], estMin: 30 },
];

const DEMO_DEVICES = [
  { id: 'demo_ws', label: 'Workstation', weight: 0.58 },
  { id: 'demo_lp', label: 'Laptop', weight: 0.31 },
  { id: 'demo_ph', label: 'Phone', weight: 0.11 },
] as const;

const RECURRING_DEFS = [
  { id: 'rec_standup', title: 'Daily Standup' },
  { id: 'rec_inbox', title: 'Inbox Zero' },
  { id: 'rec_review', title: 'Weekly Review' },
] as const;

/** Builds a deterministic 365-day demo dataset covering every TimeQuantum chart and feature. */
export function buildDemoDataset(todayStr = formatDayKey(Date.now(), 0)): DemoDataset {
  const rng = createRng(20261222);
  const startDay = addDays(todayStr, -364);

  const sessions: SessionTuple[] = [];
  const deviceBuckets: DeviceSessionBucket[] = DEMO_DEVICES.map((d) => ({
    deviceId: d.id,
    label: d.label,
    sessions: [],
  }));

  const taskTitles: Record<string, string> = {};
  const projectTitles: Record<string, string> = Object.fromEntries(DEMO_PROJECTS.map((p) => [p.id, p.title]));
  const tagTitles: Record<string, string> = Object.fromEntries(DEMO_TAGS.map((t) => [t.id, t.title]));
  const taskParents: Record<string, string> = {};
  const taskTags: Record<string, string[]> = {};
  const taskNotes: Record<string, string> = {};
  const taskTimeByDay = new Map<string, Map<string, number>>();
  const taskTotalTime = new Map<string, number>();

  for (const t of DEMO_TASK_DEFS) {
    taskTitles[t.id] = t.title;
    if (t.parentId) taskParents[t.id] = t.parentId;
    if (t.tags.length > 0) taskTags[t.id] = [...t.tags];
    if (t.note) taskNotes[t.id] = t.note;
  }

  const dailyGoals: Record<string, number> = {};
  const completions: CompletionTuple[] = [];
  const reschedules: RescheduleTuple[] = [];
  const recurringEvents: RecurringEventTuple[] = [];
  const recurringTitles: Record<string, string> = Object.fromEntries(RECURRING_DEFS.map((r) => [r.id, r.title]));
  const planSnapshots: Record<string, string[]> = {};

  const habits: Record<string, HabitRecord> = {
    h_deep: { id: 'h_deep', title: 'Morning Deep Work', type: 'ClickCounter', isEnabled: true, countOnDay: {} },
    h_move: { id: 'h_move', title: 'Exercise', type: 'ClickCounter', isEnabled: true, countOnDay: {} },
    h_read: { id: 'h_read', title: 'Reading', type: 'StopWatch', isEnabled: true, countOnDay: {} },
    h_cold: { id: 'h_cold', title: 'Cold Shower', type: 'ClickCounter', isEnabled: false, countOnDay: {} },
  };

  const leafDefs = DEMO_TASK_DEFS.filter((t) => t.id !== 't_api_parent');
  const pickDeviceIdx = (): number => {
    const r = rng();
    if (r < DEMO_DEVICES[0].weight) return 0;
    if (r < DEMO_DEVICES[0].weight + DEMO_DEVICES[1].weight) return 1;
    return 2;
  };

  const addTaskDayTime = (taskId: string, dayKey: string, ms: number) => {
    let m = taskTimeByDay.get(taskId);
    if (!m) {
      m = new Map();
      taskTimeByDay.set(taskId, m);
    }
    m.set(dayKey, (m.get(dayKey) || 0) + ms);
    taskTotalTime.set(taskId, (taskTotalTime.get(taskId) || 0) + ms);
  };

  for (let i = 0; i < 365; i++) {
    const dayKey = addDays(startDay, i);
    const dt = parseDayKey(dayKey);
    const dow = dt.getDay(); // 0=Sun..6=Sat
    const isWeekend = dow === 0 || dow === 6;

    // Realistic goal progression across the year
    dailyGoals[dayKey] = i < 120 ? 300 : i < 245 ? 360 : 390;

    // Slight seasonal energy wave + weekday preference
    const seasonBoost = Math.sin((i / 365) * Math.PI * 2) * 0.12;
    const activeProb = isWeekend ? 0.34 : dow === 5 ? 0.88 : 0.96;
    const isActive = dayKey === todayStr || rng() < activeProb;

    // Habits
    if (!isWeekend && rng() < 0.72) habits.h_deep.countOnDay[dayKey] = 1;
    if (rng() < (isWeekend ? 0.65 : 0.52)) habits.h_move.countOnDay[dayKey] = 1;
    if (rng() < 0.58) habits.h_read.countOnDay[dayKey] = (20 + Math.floor(rng() * 40)) * 60_000;
    if (i < 160 && rng() < 0.4) habits.h_cold.countOnDay[dayKey] = 1;

    // Recurring task outcomes
    if (!isWeekend) {
      const r1 = rng();
      recurringEvents.push([
        dayKey,
        'rec_standup',
        r1 < 0.82 ? RECURRING_OUTCOME.DONE : r1 < 0.92 ? RECURRING_OUTCOME.SKIPPED : RECURRING_OUTCOME.MISSED,
      ]);
      const r2 = rng();
      recurringEvents.push([
        dayKey,
        'rec_inbox',
        r2 < 0.68 ? RECURRING_OUTCOME.DONE : r2 < 0.84 ? RECURRING_OUTCOME.SKIPPED : RECURRING_OUTCOME.MISSED,
      ]);
    }
    if (dow === 5) {
      const r3 = rng();
      recurringEvents.push([
        dayKey,
        'rec_review',
        r3 < 0.76 ? RECURRING_OUTCOME.DONE : r3 < 0.9 ? RECURRING_OUTCOME.SKIPPED : RECURRING_OUTCOME.MISSED,
      ]);
    }

    if (!isActive) continue;

    // Morning start jitter (08:15–09:45 on weekdays, 10:00–12:30 on weekends)
    let cursorMin = isWeekend
      ? 600 + Math.floor(rng() * 150)
      : 495 + Math.floor(rng() * 90);
    const targetBlocks = isWeekend
      ? 2 + Math.floor(rng() * 3)
      : Math.max(4, Math.min(9, Math.round((5 + rng() * 4) * (1 + seasonBoost))));
    const dayDeviceIdx = pickDeviceIdx();
    const plannedIds: string[] = [];

    for (let b = 0; b < targetBlocks; b++) {
      const task = leafDefs[Math.floor(rng() * leafDefs.length)];
      if (b < 4 && !plannedIds.includes(task.id)) plannedIds.push(task.id);

      const isDeep = rng() < (isWeekend ? 0.35 : 0.56);
      const durMin = isDeep ? 32 + Math.floor(rng() * 58) : 10 + Math.floor(rng() * 20);
      const startDate = new Date(dt.getFullYear(), dt.getMonth(), dt.getDate(), 0, cursorMin, 0);
      const startSec = Math.floor(startDate.getTime() / 1000);
      const durSec = durMin * 60;

      // Avoid generating future sessions on today
      if (dayKey === todayStr && startSec > Math.floor(Date.now() / 1000) - 900) break;

      const tuple: SessionTuple = [startSec, durSec, task.id, task.projectId, SESSION_KIND.WORK];
      sessions.push(tuple);
      deviceBuckets[dayDeviceIdx].sessions.push(tuple);
      addTaskDayTime(task.id, dayKey, durSec * 1000);

      // Occasional task completion
      if (rng() < 0.36) {
        const estMs = task.estMin * 60_000;
        const spentMs = Math.round(estMs * (0.72 + rng() * 0.65));
        const createdSec = startSec - Math.floor((2 + rng() * 72) * 3600);
        completions.push([startSec + durSec, task.id, task.projectId, estMs, spentMs, createdSec]);
      }

      // Occasional forward reschedule
      if (!isWeekend && rng() < 0.14) {
        reschedules.push([startSec + 120, task.id, task.projectId, dayKey, addDays(dayKey, 1 + Math.floor(rng() * 3))]);
      }

      cursorMin += durMin;

      // Break or rare discarded idle between sessions
      if (b < targetBlocks - 1) {
        const gapMin = rng() < 0.25 ? 25 + Math.floor(rng() * 35) : 5 + Math.floor(rng() * 18);
        const gapStartSec = Math.floor(new Date(dt.getFullYear(), dt.getMonth(), dt.getDate(), 0, cursorMin, 0).getTime() / 1000);
        if (rng() < 0.08) {
          const idleSec = Math.min(gapMin * 60, 600 + Math.floor(rng() * 600));
          const idleTuple: SessionTuple = [gapStartSec, idleSec, task.id, task.projectId, SESSION_KIND.IDLE_DISCARDED];
          sessions.push(idleTuple);
          deviceBuckets[dayDeviceIdx].sessions.push(idleTuple);
        } else if (rng() < 0.55) {
          const breakTuple: SessionTuple = [gapStartSec, gapMin * 60, '', '', SESSION_KIND.BREAK];
          sessions.push(breakTuple);
          deviceBuckets[dayDeviceIdx].sessions.push(breakTuple);
        }
        cursorMin += gapMin;
      }
      if (cursorMin > 1360) break;
    }

    if (plannedIds.length > 0) planSnapshots[dayKey] = plannedIds;
  }

  // Ensure a live active session is ticking right now for showcase screenshots
  const liveStartMs = Date.now() - 27 * 60_000;
  const liveTask = DEMO_TASK_DEFS[0];

  const projects = DEMO_PROJECTS.map((p) => ({
    id: p.id,
    title: p.title,
    theme: { primary: p.color },
  }));

  const tags = DEMO_TAGS.map((t) => ({
    id: t.id,
    title: t.title,
    color: t.color,
  }));

  const tasks = DEMO_TASK_DEFS.map((t) => {
    const timeSpentOnDay: Record<string, number> = {};
    const m = taskTimeByDay.get(t.id);
    if (m) {
      for (const [d, ms] of m.entries()) timeSpentOnDay[d] = ms;
    }
    return {
      id: t.id,
      title: t.title,
      projectId: t.projectId,
      parentId: t.parentId ?? null,
      tagIds: t.tags,
      timeEstimate: t.estMin * 60_000,
      timeSpent: taskTotalTime.get(t.id) || 0,
      timeSpentOnDay,
      notes: t.note,
      isDone: false,
      doneOn: null,
    };
  });

  const store: MergedStoreData = {
    sessions,
    summaries: {},
    taskTitles,
    projectTitles,
    taskParents,
    taskTags,
    tagTitles,
    dailyGoals,
    completions,
    reschedules,
    recurringEvents,
    recurringTitles,
    pendingRecurring: {},
    planSnapshots,
    deviceBuckets,
    ownDeviceId: DEMO_DEVICES[0].id,
    ownDeviceLabel: DEMO_DEVICES[0].label,
    taskNotes,
    notesStorage: {
      recentBytes: JSON.stringify(taskNotes).length,
      archiveBytes: 0,
      archiveCompressed: false,
      lastRollupDay: todayStr,
    },
    habits,
    deletedHabitIds: ['h_legacy_meditate'],
    deletedSessionKeys: [],
    activeSession: {
      taskId: liveTask.id,
      taskTitle: liveTask.title,
      projectId: liveTask.projectId,
      projectTitle: projectTitles[liveTask.projectId],
      startMs: liveStartMs,
      startTimeSpentMs: 0,
      lastHeartbeatMs: Date.now(),
      dayKey: todayStr,
    },
    deviceCount: DEMO_DEVICES.length,
    pendingRollupCount: 0,
    oldestSessionMonth:
      sessions.length > 0 ? formatDayKey(sessions[0][0] * 1000, 0).slice(0, 7) : null,
  };

  const archivedTasks = completions.map(([completedSec, taskId, projectId, estMs, spentMs, createdSec], idx) => ({
    id: `${taskId}__done_${idx}`,
    title: taskTitles[taskId] || 'Completed task',
    projectId,
    tagIds: taskTags[taskId] || [],
    timeEstimate: estMs,
    timeSpent: spentMs,
    timeSpentOnDay: {},
    created: createdSec * 1000,
    isDone: true,
    doneOn: completedSec * 1000,
    subTaskIds: [],
  }));

  return {
    store,
    spData: {
      tasks: tasks as unknown as SpDataInput['tasks'],
      archivedTasks: archivedTasks as unknown as SpDataInput['archivedTasks'],
      projects: projects as unknown as SpDataInput['projects'],
      tags: tags as unknown as SpDataInput['tags'],
      simpleCounters: habits,
    },
    config: { ...DEFAULT_CONFIG },
    prefs: {
      ...DEFAULT_PREFS,
      activeTab: 'week',
      selectedPeriod: 'week',
      defaultView: 'overview',
      defaultPeriod: 'week',
    },
  };
}
