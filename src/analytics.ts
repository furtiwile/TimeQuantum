/**
 * Pure analytics engine for TimeQuantum.
 *
 * Combines real-time logged session tuples with Super Productivity's built-in
 * daily totals (`timeSpentOnDay`, `breakTime`, `breakNr`, `workStart`, `workEnd`).
 * Every function here is deterministic and side-effect-free for easy unit testing.
 */
import {
  GroupByMode,
  MergedStoreData,
  PluginConfig,
  SESSION_IDX,
  SESSION_KIND,
  SessionTuple,
  ViewTab,
} from './types';
import {
  BREAK_BUCKET_EDGES_SEC,
  SESSION_BUCKET_EDGES_SEC,
  bucketIndex,
  formatDayKey,
} from './storage';

// ---------------------------------------------------------------------------
// Input & output types
// ---------------------------------------------------------------------------

export interface TaskLike {
  id: string;
  title: string;
  projectId?: string | null;
  tagIds?: string[];
  subTaskIds?: string[];
  timeEstimate?: number;
  timeSpent?: number;
  timeSpentOnDay?: Record<string, number>;
  isDone?: boolean;
  doneOn?: number | null;
}

export interface ProjectLike {
  id: string;
  title: string;
  theme?: { primary?: string };
  workStart?: Record<string, number>;
  workEnd?: Record<string, number>;
  breakTime?: Record<string, number>;
  breakNr?: Record<string, number>;
}

export interface TagLike {
  id: string;
  title: string;
  color?: string | null;
}

export interface SpDataInput {
  tasks: TaskLike[];
  archivedTasks: TaskLike[];
  projects: ProjectLike[];
  tags: TagLike[];
  workContextWorkStart?: Record<string, number>;
  workContextWorkEnd?: Record<string, number>;
  workContextBreakTime?: Record<string, number>;
  workContextBreakNr?: Record<string, number>;
}

export interface AnalyticsQuery {
  tab: ViewTab;
  anchorDay: string; // 'YYYY-MM-DD'
  groupBy: GroupByMode;
  selectedProjectId: string;
  selectedTagId: string;
  startOfNextDayDiffMs: number;
  nowMs: number;
}

export interface GanttSegment {
  dayKey: string;
  rowIndex: number;
  startMin: number; // minutes from logical day start (0..1440)
  endMin: number;
  durationSec: number;
  kind: 'work' | 'break' | 'idle' | 'live';
  label: string;
  projectId: string;
  color: string;
  taskId: string;
}

export interface GanttData {
  rows: string[];
  segments: GanttSegment[];
  minMinute: number;
  maxMinute: number;
  isLive: boolean;
}

export interface DailyBarSeries {
  id: string;
  name: string;
  color: string;
  valuesMin: number[];
}

export interface DailyBarsData {
  days: string[];
  series: DailyBarSeries[];
  goalMinutes: number;
  dailyOnlyDays: string[];
}

export interface HistogramData {
  title: string;
  labels: string[];
  counts: number[];
  unit: string;
}

export interface HourHeatmapData {
  days: string[];
  hours: number[];
  cells: Array<[number, number, number]>; // [hourIdx, dayIdx, minutes]
  maxMinutes: number;
}

export interface EstimateAccuracyItem {
  id: string;
  label: string;
  estimatedMin: number;
  actualMin: number;
  variancePct: number;
}

export interface EstimateAccuracyData {
  items: EstimateAccuracyItem[];
  overallVariancePct: number;
}

export interface MonthCalendarData {
  month: string; // 'YYYY-MM'
  cells: Array<[string, number]>; // [YYYY-MM-DD, minutes]
  maxMinutes: number;
}

export interface ActivityLogEntry {
  dayKey: string;
  startSec: number;
  endSec: number;
  durationSec: number;
  title: string;
  projectName: string;
  projectColor: string;
  kind: 'work' | 'break' | 'idle' | 'live';
}

export interface FocusTrendData {
  labels: string[];
  deepWorkPct: number[];
  avgSessionMin: number[];
  switchesPerHr: number[];
}

export interface TopTaskItem {
  id: string;
  label: string;
  color: string;
  totalMin: number;
  pctOfTotal: number;
  sessionCount: number;
  avgSessionMin: number;
}

export interface TopTasksData {
  items: TopTaskItem[];
  totalMin: number;
}

export interface FatigueCurveData {
  hours: number[];
  avgSessionMinByHour: Array<number | null>;
  sessionCountByHour: number[];
  avgBreakAfterDeepMin: number | null;
  avgBreakAfterShallowMin: number | null;
}

export interface FocusRatioData {
  deepWorkMin: number;
  shallowWorkMin: number;
  breakMin: number;
  idleMin: number;
}

export interface WorkdayDriftData {
  labels: string[];
  startMin: number[];
  endMin: number[];
  spanMin: number[];
}

export interface YearOverviewData {
  year: string;
  months: string[];
  monthTotalsMin: number[];
  calendarCells: Array<[string, number]>;
  maxDayMin: number;
}

export interface CalloutItem {
  level: 'info' | 'success' | 'warning';
  text: string;
}

export interface PeriodComparisonData {
  currentWorkSec: number;
  previousWorkSec: number;
  workDeltaPct: number | null;
  currentBreakSec: number;
  previousBreakSec: number;
  currentAvgDailyMin: number;
  previousAvgDailyMin: number;
  activeDays: number;
  totalDays: number;
  onlyActiveDaysUsed: boolean;
  minActiveDayMinutes: number;
}

export interface WorkdaySpanData {
  avgStartMin: number | null;
  avgEndMin: number | null;
  avgSpanMin: number | null;
  startStdDevMin: number | null;
  consistencyScore: number | null; // 0..100
  eveningSpilloverSec: number;
  daysSampled: number;
}

export interface AnalyticsResult {
  rangeDays: string[];
  previousRangeDays: string[];
  hasDailyOnlyDays: boolean;
  dailyOnlyDayCount: number;
  hasSessionData: boolean;
  totals: {
    workSec: number;
    breakSec: number;
    breakCount: number;
    avgBreakSec: number;
    sessionCount: number;
    avgSessionSec: number;
    avgDailyMin: number;
    activeDays: number;
    totalDays: number;
  };
  insights: {
    taskSwitches: number;
    projectSwitches: number;
    switchesPerHour: number;
    longestSessionSec: number;
    deepWorkSec: number;
    deepWorkPct: number;
    callouts: CalloutItem[];
    periodComparison: PeriodComparisonData;
    workdaySpan: WorkdaySpanData;
    completedTasksCount: number;
    markdownReport: string;
  };
  charts: {
    gantt: GanttData;
    dailyBars: DailyBarsData;
    sessionHistogram: HistogramData;
    breakHistogram: HistogramData;
    hourHeatmap: HourHeatmapData;
    estimateAccuracy: EstimateAccuracyData;
    monthCalendar: MonthCalendarData;
    focusTrend: FocusTrendData;
    topTasks: TopTasksData;
    fatigueCurve: FatigueCurveData;
    focusRatio: FocusRatioData;
    workdayDrift: WorkdayDriftData;
    yearOverview: YearOverviewData;
  };
  activityLog: ActivityLogEntry[];
}

export interface DerivedBreak {
  startSec: number;
  durationSec: number;
  dayKey: string;
  explicit: boolean;
}

// ---------------------------------------------------------------------------
// Constants & small date/color helpers
// ---------------------------------------------------------------------------

export const SESSION_BUCKET_LABELS = ['<5m', '5–15m', '15–25m', '25–45m', '45–60m', '60–90m', '90m+'];
export const BREAK_BUCKET_LABELS = ['<2m', '2–5m', '5–15m', '15–30m', '30–60m', '60m+'];

const EVENING_SPILLOVER_MINUTE = 19 * 60; // 19:00 local logical time
const FRAGMENTED_SESSION_SEC = 15 * 60;
const LONG_STRETCH_SEC = 120 * 60;
const PEAK_WINDOW_MIN_SEC = 30 * 60;

const FALLBACK_PALETTE = [
  '#3b82f6', '#10b981', '#f59e0b', '#8b5cf6', '#ec4899',
  '#06b6d4', '#f97316', '#84cc16', '#6366f1', '#14b8a6',
];

function colorForKey(key: string, explicit?: string | null): string {
  if (explicit && /^#[0-9a-f]{3,8}$/i.test(explicit)) return explicit;
  let hash = 0;
  for (let i = 0; i < key.length; i++) {
    hash = ((hash << 5) - hash + key.charCodeAt(i)) | 0;
  }
  return FALLBACK_PALETTE[Math.abs(hash) % FALLBACK_PALETTE.length];
}

export function parseDayKey(dayKey: string): Date {
  const [y, m, d] = dayKey.split('-').map(Number);
  return new Date(y, m - 1, d, 0, 0, 0, 0);
}

export function addDays(dayKey: string, delta: number): string {
  const d = parseDayKey(dayKey);
  d.setDate(d.getDate() + delta);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

export function formatClockFromMinutes(min: number): string {
  const wrapped = ((Math.round(min) % 1440) + 1440) % 1440;
  const h = Math.floor(wrapped / 60);
  const m = wrapped % 60;
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
}

function minuteOfLogicalDay(epochMs: number, dayKey: string): number {
  const midnightMs = parseDayKey(dayKey).getTime();
  return (epochMs - midnightMs) / 60000;
}

function average(values: number[]): number | null {
  return values.length > 0 ? values.reduce((sum, v) => sum + v, 0) / values.length : null;
}

function stdDev(values: number[]): number {
  const mean = average(values);
  if (mean === null || values.length < 2) return 0;
  const variance = values.reduce((acc, v) => acc + (v - mean) ** 2, 0) / values.length;
  return Math.sqrt(variance);
}

export function getRangeDays(tab: ViewTab, anchorDay: string): { current: string[]; previous: string[] } {
  if (tab === 'today') {
    return { current: [anchorDay], previous: [addDays(anchorDay, -1)] };
  }
  if (tab === 'week') {
    const current: string[] = [];
    const previous: string[] = [];
    for (let i = 6; i >= 0; i--) current.push(addDays(anchorDay, -i));
    for (let i = 13; i >= 7; i--) previous.push(addDays(anchorDay, -i));
    return { current, previous };
  }

  const [y, m] = anchorDay.split('-').map(Number);
  const monthDays = (year: number, month1Based: number): string[] => {
    const count = new Date(year, month1Based, 0).getDate();
    const out: string[] = [];
    for (let d = 1; d <= count; d++) {
      out.push(`${year}-${String(month1Based).padStart(2, '0')}-${String(d).padStart(2, '0')}`);
    }
    return out;
  };
  if (tab === 'year') {
    const yearDays = (year: number): string[] => {
      const out: string[] = [];
      for (let mo = 1; mo <= 12; mo++) {
        out.push(...monthDays(year, mo));
      }
      return out;
    };
    return { current: yearDays(y), previous: yearDays(y - 1) };
  }
  const prev = new Date(y, m - 2, 1);
  return {
    current: monthDays(y, m),
    previous: monthDays(prev.getFullYear(), prev.getMonth() + 1),
  };
}

// ---------------------------------------------------------------------------
// Task deduplication, filtering & hybrid break derivation
// ---------------------------------------------------------------------------

/**
 * Deduplicates tasks across active + archived lists and returns leaf tasks only
 * so parent tasks that aggregate subtask times are never double-counted.
 */
export function getLeafTasks(tasks: TaskLike[], archivedTasks: TaskLike[]): {
  allById: Map<string, TaskLike>;
  leafTasks: TaskLike[];
} {
  const allById = new Map<string, TaskLike>();
  for (const t of archivedTasks) allById.set(t.id, t);
  for (const t of tasks) allById.set(t.id, t);

  const leafTasks = Array.from(allById.values()).filter(
    (t) => !t.subTaskIds || t.subTaskIds.length === 0,
  );
  return { allById, leafTasks };
}

/**
 * Combines explicit break tuples (kind=1) with implicit gaps between consecutive
 * work sessions on the same logical workday (<= maxBreakGapMinutes), avoiding
 * double-counting any gap that overlaps an explicit break.
 */
export function deriveHybridBreaks(
  sessions: SessionTuple[],
  maxBreakGapMinutes: number,
  startOfNextDayDiffMs: number,
): DerivedBreak[] {
  const maxGapSec = maxBreakGapMinutes * 60;
  const explicit: DerivedBreak[] = [];
  const work: SessionTuple[] = [];

  for (const s of sessions) {
    if (s[SESSION_IDX.KIND] === SESSION_KIND.BREAK) {
      explicit.push({
        startSec: s[SESSION_IDX.START_SEC],
        durationSec: s[SESSION_IDX.DURATION_SEC],
        dayKey: formatDayKey(s[SESSION_IDX.START_SEC] * 1000, startOfNextDayDiffMs),
        explicit: true,
      });
    } else if (s[SESSION_IDX.KIND] === SESSION_KIND.WORK) {
      work.push(s);
    }
  }

  const overlapsExplicit = (startSec: number, endSec: number): boolean =>
    explicit.some((eb) => startSec < eb.startSec + eb.durationSec && endSec > eb.startSec);

  work.sort((a, b) => a[SESSION_IDX.START_SEC] - b[SESSION_IDX.START_SEC]);
  const derived: DerivedBreak[] = [...explicit];

  for (let i = 1; i < work.length; i++) {
    const prev = work[i - 1];
    const curr = work[i];
    const prevEnd = prev[SESSION_IDX.START_SEC] + prev[SESSION_IDX.DURATION_SEC];
    const gap = curr[SESSION_IDX.START_SEC] - prevEnd;
    if (gap <= 0 || gap > maxGapSec) continue;

    const prevDay = formatDayKey(prev[SESSION_IDX.START_SEC] * 1000, startOfNextDayDiffMs);
    const currDay = formatDayKey(curr[SESSION_IDX.START_SEC] * 1000, startOfNextDayDiffMs);
    if (prevDay === currDay && !overlapsExplicit(prevEnd, curr[SESSION_IDX.START_SEC])) {
      derived.push({ startSec: prevEnd, durationSec: gap, dayKey: currDay, explicit: false });
    }
  }

  return derived.sort((a, b) => a.startSec - b.startSec);
}

interface LookupContext {
  store: MergedStoreData;
  sp: SpDataInput;
  config: PluginConfig;
  query: AnalyticsQuery;
  allById: Map<string, TaskLike>;
  leafTasks: TaskLike[];
  projectById: Map<string, ProjectLike>;
  tagById: Map<string, TagLike>;
}

function matchesFilters(taskId: string, projectId: string, ctx: LookupContext): boolean {
  if (ctx.query.selectedProjectId !== 'all') {
    const effectiveProject = projectId || ctx.allById.get(taskId)?.projectId || '';
    if (effectiveProject !== ctx.query.selectedProjectId) return false;
  }
  if (ctx.query.selectedTagId !== 'all') {
    const task = ctx.allById.get(taskId);
    if (!task?.tagIds?.includes(ctx.query.selectedTagId)) return false;
  }
  return true;
}

// ---------------------------------------------------------------------------
// Focused computation helpers
// ---------------------------------------------------------------------------

function collectSpDailyMeta(sp: SpDataInput, daysSet: Set<string>) {
  const breakSecByDay: Record<string, number> = {};
  const breakNrByDay: Record<string, number> = {};
  const workStartByDay: Record<string, number> = {};
  const workEndByDay: Record<string, number> = {};

  const merge = (
    src: Record<string, number> | undefined,
    dst: Record<string, number>,
    mode: 'sum' | 'min' | 'max',
  ) => {
    if (!src) return;
    for (const [d, v] of Object.entries(src)) {
      if (!daysSet.has(d) || typeof v !== 'number' || !Number.isFinite(v)) continue;
      if (dst[d] === undefined) dst[d] = v;
      else if (mode === 'sum') dst[d] += v;
      else if (mode === 'min') dst[d] = Math.min(dst[d], v);
      else dst[d] = Math.max(dst[d], v);
    }
  };

  merge(sp.workContextBreakTime, breakSecByDay, 'sum');
  merge(sp.workContextBreakNr, breakNrByDay, 'sum');
  merge(sp.workContextWorkStart, workStartByDay, 'min');
  merge(sp.workContextWorkEnd, workEndByDay, 'max');

  for (const p of sp.projects) {
    merge(p.breakTime, breakSecByDay, 'sum');
    merge(p.breakNr, breakNrByDay, 'sum');
    merge(p.workStart, workStartByDay, 'min');
    merge(p.workEnd, workEndByDay, 'max');
  }

  return { breakSecByDay, breakNrByDay, workStartByDay, workEndByDay };
}

function sumPeriodWorkSec(
  days: string[],
  sessionWorkByDay: Map<string, number>,
  ctx: LookupContext,
): { workSecByDay: Map<string, number>; dailyOnlyDays: string[] } {
  const workSecByDay = new Map<string, number>();
  const dailyOnlyDays: string[] = [];

  for (const day of days) {
    const sessSec = sessionWorkByDay.get(day) || 0;
    let spSec = 0;
    for (const t of ctx.leafTasks) {
      const ms = t.timeSpentOnDay?.[day];
      if (!ms || ms <= 0 || !matchesFilters(t.id, t.projectId || '', ctx)) continue;
      spSec += Math.round(ms / 1000);
    }

    if (sessSec > 0) {
      workSecByDay.set(day, Math.max(sessSec, spSec));
    } else if (spSec > 0) {
      workSecByDay.set(day, spSec);
      dailyOnlyDays.push(day);
    } else {
      workSecByDay.set(day, 0);
    }
  }

  return { workSecByDay, dailyOnlyDays };
}

function computeActiveAverage(days: string[], workSecByDay: Map<string, number>, config: PluginConfig) {
  const minSec = config.minActiveDayMinutes * 60;
  let totalSec = 0;
  let activeDays = 0;
  for (const d of days) {
    const sec = workSecByDay.get(d) || 0;
    totalSec += sec;
    if (sec >= minSec) activeDays += 1;
  }
  const denom = config.onlyActiveDaysInAverages ? activeDays : days.length;
  return { activeDays, avgDailyMin: denom > 0 ? Math.round(totalSec / 60 / denom) : 0 };
}

function computeSessionMetrics(sortedWork: SessionTuple[], config: PluginConfig, diffMs: number) {
  const buckets = new Array(SESSION_BUCKET_EDGES_SEC.length + 1).fill(0);
  const deepThresholdSec = config.deepWorkThresholdMinutes * 60;

  let deepWorkSec = 0;
  let longestSessionSec = 0;
  let taskSwitches = 0;
  let projectSwitches = 0;
  let prev: SessionTuple | null = null;
  let prevDay = '';

  for (const s of sortedWork) {
    const dur = s[SESSION_IDX.DURATION_SEC];
    buckets[bucketIndex(dur, SESSION_BUCKET_EDGES_SEC)] += 1;
    if (dur >= deepThresholdSec) deepWorkSec += dur;
    if (dur > longestSessionSec) longestSessionSec = dur;

    const d = formatDayKey(s[SESSION_IDX.START_SEC] * 1000, diffMs);
    if (prev && prevDay === d) {
      if (prev[SESSION_IDX.TASK_ID] !== s[SESSION_IDX.TASK_ID]) taskSwitches += 1;
      if (prev[SESSION_IDX.PROJECT_ID] !== s[SESSION_IDX.PROJECT_ID]) projectSwitches += 1;
    }
    prev = s;
    prevDay = d;
  }

  const totalSec = sortedWork.reduce((acc, s) => acc + s[SESSION_IDX.DURATION_SEC], 0);
  return {
    buckets,
    deepWorkSec,
    longestSessionSec,
    taskSwitches,
    projectSwitches,
    totalSec,
    avgSessionSec: sortedWork.length > 0 ? Math.round(totalSec / sortedWork.length) : 0,
    deepWorkPct: totalSec > 0 ? Math.round((deepWorkSec / totalSec) * 100) : 0,
    switchesPerHour: totalSec > 0 ? Number(((taskSwitches / totalSec) * 3600).toFixed(1)) : 0,
  };
}

function buildGanttData(
  rangeDays: string[],
  filteredSessions: SessionTuple[],
  breaksInRange: DerivedBreak[],
  activeMatches: boolean,
  ctx: LookupContext,
): GanttData {
  const rows =
    ctx.query.tab === 'month' || ctx.query.tab === 'year'
      ? getRangeDays('week', ctx.query.anchorDay).current
      : rangeDays;
  const rowByDay = new Map(rows.map((d, i) => [d, i]));
  const diffMs = ctx.query.startOfNextDayDiffMs;
  const offsetMin = Math.round(diffMs / 60000);
  const dayMinBound = offsetMin;
  const dayMaxBound = 1440 + offsetMin;
  const segments: GanttSegment[] = [];
  let minMinute = dayMaxBound;
  let maxMinute = dayMinBound;

  const pushClamped = (
    dayKey: string,
    rowIndex: number,
    startMs: number,
    endMs: number,
    kind: GanttSegment['kind'],
    label: string,
    projectId: string,
    color: string,
    taskId: string,
  ) => {
    const startMin = Math.max(dayMinBound, Math.min(dayMaxBound, minuteOfLogicalDay(startMs, dayKey)));
    const endMin = Math.max(dayMinBound, Math.min(dayMaxBound, minuteOfLogicalDay(endMs, dayKey)));
    if (endMin <= startMin) return;
    minMinute = Math.min(minMinute, startMin);
    maxMinute = Math.max(maxMinute, endMin);
    segments.push({
      dayKey,
      rowIndex,
      startMin,
      endMin,
      durationSec: Math.round((endMin - startMin) * 60),
      kind,
      label,
      projectId,
      color,
      taskId,
    });
  };

  for (const s of filteredSessions) {
    const [startSec, durSec, taskId, projId, kind] = s;
    const dKey = formatDayKey(startSec * 1000, diffMs);
    const rowIdx = rowByDay.get(dKey);
    if (rowIdx === undefined) continue;

    if (kind === SESSION_KIND.WORK) {
      const title = ctx.allById.get(taskId)?.title || ctx.store.taskTitles[taskId] || '(Deleted task)';
      const color =
        ctx.query.groupBy === 'task'
          ? colorForKey(taskId || title)
          : colorForKey(projId || '__none__', ctx.projectById.get(projId)?.theme?.primary);
      pushClamped(dKey, rowIdx, startSec * 1000, (startSec + durSec) * 1000, 'work', title, projId, color, taskId);
    } else if (kind === SESSION_KIND.IDLE_DISCARDED) {
      pushClamped(dKey, rowIdx, startSec * 1000, (startSec + durSec) * 1000, 'idle', 'Idle (discarded)', projId, '#9ca3af', taskId);
    }
  }

  for (const b of breaksInRange) {
    const rowIdx = rowByDay.get(b.dayKey);
    if (rowIdx === undefined) continue;
    pushClamped(
      b.dayKey,
      rowIdx,
      b.startSec * 1000,
      (b.startSec + b.durationSec) * 1000,
      'break',
      b.explicit ? 'Break' : 'Pause / Break',
      '',
      '#94a3b8',
      '',
    );
  }

  const active = ctx.store.activeSession;
  if (active && activeMatches) {
    const rowIdx = rowByDay.get(ctx.query.anchorDay);
    if (rowIdx !== undefined) {
      const title = `${active.taskTitle || ctx.allById.get(active.taskId)?.title || 'Active task'} (live)`;
      const color = colorForKey(active.projectId || '__none__', ctx.projectById.get(active.projectId)?.theme?.primary);
      pushClamped(ctx.query.anchorDay, rowIdx, active.startMs, ctx.query.nowMs, 'live', title, active.projectId, color, active.taskId);
    }
  }

  if (segments.length === 0) {
    minMinute = 8 * 60;
    maxMinute = 18 * 60;
  } else {
    minMinute = Math.max(dayMinBound, Math.floor(minMinute / 60) * 60 - 30);
    maxMinute = Math.min(dayMaxBound, Math.ceil(maxMinute / 60) * 60 + 30);
  }

  return { rows, segments, minMinute, maxMinute, isLive: activeMatches };
}

function buildDailyBars(
  rangeDays: string[],
  dailyOnlyDays: string[],
  sortedWork: SessionTuple[],
  sessionWorkByDay: Map<string, number>,
  ctx: LookupContext,
): DailyBarsData {
  const seriesMap = new Map<string, DailyBarSeries>();

  const addMinutes = (dayIdx: number, taskId: string, projectId: string, minutes: number) => {
    const ensure = (id: string, name: string, color: string): DailyBarSeries => {
      let s = seriesMap.get(id);
      if (!s) {
        s = { id, name, color, valuesMin: new Array(rangeDays.length).fill(0) };
        seriesMap.set(id, s);
      }
      return s;
    };

    if (ctx.query.groupBy === 'project') {
      const pid = projectId || '__none__';
      const proj = ctx.projectById.get(pid);
      const name = proj?.title || ctx.store.projectTitles[pid] || (pid === '__none__' ? 'No Project' : 'Deleted Project');
      ensure(pid, name, colorForKey(pid, proj?.theme?.primary)).valuesMin[dayIdx] += minutes;
      return;
    }

    if (ctx.query.groupBy === 'task') {
      const name = ctx.allById.get(taskId)?.title || ctx.store.taskTitles[taskId] || '(Deleted task)';
      ensure(taskId || name, name, colorForKey(taskId || name)).valuesMin[dayIdx] += minutes;
      return;
    }

    const tagIds = ctx.allById.get(taskId)?.tagIds;
    const keys = tagIds?.length ? tagIds : ['__untagged__'];
    const share = minutes / keys.length;
    for (const tid of keys) {
      const tag = ctx.tagById.get(tid);
      const name = tag?.title || (tid === '__untagged__' ? 'Untagged' : 'Deleted Tag');
      ensure(tid, name, colorForKey(tid, tag?.color)).valuesMin[dayIdx] += share;
    }
  };

  rangeDays.forEach((day, dayIdx) => {
    if ((sessionWorkByDay.get(day) || 0) > 0) {
      for (const s of sortedWork) {
        if (formatDayKey(s[SESSION_IDX.START_SEC] * 1000, ctx.query.startOfNextDayDiffMs) !== day) continue;
        addMinutes(dayIdx, s[SESSION_IDX.TASK_ID], s[SESSION_IDX.PROJECT_ID], s[SESSION_IDX.DURATION_SEC] / 60);
      }
      return;
    }

    for (const t of ctx.leafTasks) {
      const ms = t.timeSpentOnDay?.[day];
      if (!ms || ms <= 0 || !matchesFilters(t.id, t.projectId || '', ctx)) continue;
      addMinutes(dayIdx, t.id, t.projectId || '', ms / 60000);
    }
  });

  const series = Array.from(seriesMap.values()).map((s) => ({
    ...s,
    valuesMin: s.valuesMin.map((v) => Math.round(v)),
  }));

  return { days: rangeDays, series, goalMinutes: ctx.config.dailyGoalMinutes, dailyOnlyDays };
}

function buildHourHeatmap(rangeDays: string[], sortedWork: SessionTuple[], ctx: LookupContext): HourHeatmapData {
  const isGroupedByDow = ctx.query.tab === 'month' || ctx.query.tab === 'year';
  const days = isGroupedByDow ? ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'] : rangeDays;
  const buckets = new Map<string, number>();
  let maxMinutes = 0;

  for (const s of sortedWork) {
    const dt = new Date(s[SESSION_IDX.START_SEC] * 1000);
    const hour = dt.getHours();
    const rowKey = isGroupedByDow
      ? String((dt.getDay() + 6) % 7) // Mon=0..Sun=6
      : formatDayKey(s[SESSION_IDX.START_SEC] * 1000, ctx.query.startOfNextDayDiffMs);
    const k = `${rowKey}|${hour}`;
    const next = (buckets.get(k) || 0) + s[SESSION_IDX.DURATION_SEC] / 60;
    buckets.set(k, next);
    if (next > maxMinutes) maxMinutes = next;
  }

  const cells: Array<[number, number, number]> = [];
  days.forEach((day, rowIdx) => {
    const rowKey = isGroupedByDow ? String(rowIdx) : day;
    for (let hour = 0; hour < 24; hour++) {
      const val = Math.round(buckets.get(`${rowKey}|${hour}`) || 0);
      if (val > 0) cells.push([hour, rowIdx, val]);
    }
  });

  return {
    days,
    hours: Array.from({ length: 24 }, (_, i) => i),
    cells,
    maxMinutes: Math.max(15, Math.round(maxMinutes)),
  };
}

function buildEstimateAccuracy(rangeDays: string[], ctx: LookupContext): EstimateAccuracyData {
  const accMap = new Map<string, { id: string; label: string; estMs: number; actMs: number }>();

  for (const t of ctx.leafTasks) {
    if (!t.timeEstimate || t.timeEstimate <= 0 || !matchesFilters(t.id, t.projectId || '', ctx)) continue;
    const spentInRangeMs = rangeDays.reduce((sum, d) => sum + (t.timeSpentOnDay?.[d] || 0), 0);
    if (spentInRangeMs <= 0) continue;

    const key = ctx.query.groupBy === 'project' ? (t.projectId || '__none__') : t.id;
    const label =
      ctx.query.groupBy === 'project'
        ? ctx.projectById.get(key)?.title || ctx.store.projectTitles[key] || 'No Project'
        : t.title;
    const cur = accMap.get(key) || { id: key, label, estMs: 0, actMs: 0 };
    cur.estMs += t.timeEstimate;
    cur.actMs += t.timeSpent || spentInRangeMs;
    accMap.set(key, cur);
  }

  const items: EstimateAccuracyItem[] = Array.from(accMap.values())
    .map((x) => {
      const estimatedMin = Math.round(x.estMs / 60000);
      const actualMin = Math.round(x.actMs / 60000);
      const variancePct = estimatedMin > 0 ? Math.round(((actualMin - estimatedMin) / estimatedMin) * 100) : 0;
      return { id: x.id, label: x.label, estimatedMin, actualMin, variancePct };
    })
    .sort((a, b) => b.actualMin - a.actualMin)
    .slice(0, 10);

  const sumEst = items.reduce((a, x) => a + x.estimatedMin, 0);
  const sumAct = items.reduce((a, x) => a + x.actualMin, 0);
  return {
    items,
    overallVariancePct: sumEst > 0 ? Math.round(((sumAct - sumEst) / sumEst) * 100) : 0,
  };
}

function buildWorkdaySpan(
  rangeDays: string[],
  workSecByDay: Map<string, number>,
  sortedWork: SessionTuple[],
  spMeta: ReturnType<typeof collectSpDailyMeta>,
  ctx: LookupContext,
): WorkdaySpanData {
  const startMins: number[] = [];
  const endMins: number[] = [];
  const spanMins: number[] = [];
  let eveningSpilloverSec = 0;
  const minActiveSec = ctx.config.minActiveDayMinutes * 60;
  const diffMs = ctx.query.startOfNextDayDiffMs;

  for (const d of rangeDays) {
    if (ctx.config.onlyActiveDaysInAverages && (workSecByDay.get(d) || 0) < minActiveSec) continue;

    const daySessions = sortedWork.filter((s) => formatDayKey(s[SESSION_IDX.START_SEC] * 1000, diffMs) === d);
    let sMin: number | null = null;
    let eMin: number | null = null;

    if (daySessions.length > 0) {
      sMin = minuteOfLogicalDay(daySessions[0][SESSION_IDX.START_SEC] * 1000, d);
      const last = daySessions[daySessions.length - 1];
      eMin = minuteOfLogicalDay((last[SESSION_IDX.START_SEC] + last[SESSION_IDX.DURATION_SEC]) * 1000, d);

      for (const s of daySessions) {
        const sStart = minuteOfLogicalDay(s[SESSION_IDX.START_SEC] * 1000, d);
        const sEnd = minuteOfLogicalDay((s[SESSION_IDX.START_SEC] + s[SESSION_IDX.DURATION_SEC]) * 1000, d);
        if (sEnd > EVENING_SPILLOVER_MINUTE) {
          eveningSpilloverSec += Math.round((sEnd - Math.max(sStart, EVENING_SPILLOVER_MINUTE)) * 60);
        }
      }
    } else if (spMeta.workStartByDay[d] && spMeta.workEndByDay[d]) {
      sMin = minuteOfLogicalDay(spMeta.workStartByDay[d], d);
      eMin = minuteOfLogicalDay(spMeta.workEndByDay[d], d);
    }

    if (sMin !== null && eMin !== null && eMin >= sMin) {
      startMins.push(sMin);
      endMins.push(eMin);
      spanMins.push(eMin - sMin);
    }
  }

  const startStd = startMins.length >= 2 ? stdDev(startMins) : null;
  return {
    avgStartMin: average(startMins),
    avgEndMin: average(endMins),
    avgSpanMin: average(spanMins),
    startStdDevMin: startStd !== null ? Math.round(startStd) : null,
    consistencyScore: startStd !== null ? Math.max(0, Math.min(100, Math.round(100 - startStd / 1.8))) : null,
    eveningSpilloverSec,
    daysSampled: startMins.length,
  };
}

function buildCallouts(
  sortedWork: SessionTuple[],
  metrics: ReturnType<typeof computeSessionMetrics>,
  dailyOnlyCount: number,
  config: PluginConfig,
): CalloutItem[] {
  const callouts: CalloutItem[] = [];

  if (sortedWork.length >= 4) {
    const shortCount = sortedWork.filter((s) => s[SESSION_IDX.DURATION_SEC] < FRAGMENTED_SESSION_SEC).length;
    const fragPct = Math.round((shortCount / sortedWork.length) * 100);
    if (fragPct >= 50) {
      callouts.push({
        level: 'warning',
        text: `Fragmented focus: ${fragPct}% of logged sessions were under 15 minutes. Try batching small tasks.`,
      });
    } else if (metrics.deepWorkPct >= 60) {
      callouts.push({
        level: 'success',
        text: `Strong deep work: ${metrics.deepWorkPct}% of your tracked time was in sessions of ${config.deepWorkThresholdMinutes}m+.`,
      });
    }
  }

  if (metrics.longestSessionSec >= LONG_STRETCH_SEC) {
    callouts.push({
      level: 'warning',
      text: `Long stretch without a break: your longest uninterrupted session hit ${Math.round(metrics.longestSessionSec / 60)} min.`,
    });
  }

  if (metrics.switchesPerHour >= 4 && sortedWork.length >= 4) {
    callouts.push({
      level: 'warning',
      text: `High context switching: ${metrics.switchesPerHour} task switches/hour.`,
    });
  }

  // Find the highest-output 3-hour window
  const hourAgg = new Array(24).fill(0);
  for (const s of sortedWork) {
    hourAgg[new Date(s[SESSION_IDX.START_SEC] * 1000).getHours()] += s[SESSION_IDX.DURATION_SEC];
  }
  let bestStart = -1;
  let bestSum = 0;
  for (let h = 0; h <= 21; h++) {
    const sum3 = hourAgg[h] + hourAgg[h + 1] + hourAgg[h + 2];
    if (sum3 > bestSum) {
      bestSum = sum3;
      bestStart = h;
    }
  }
  if (bestStart >= 0 && bestSum >= PEAK_WINDOW_MIN_SEC) {
    callouts.push({
      level: 'info',
      text: `Peak focus window: ${String(bestStart).padStart(2, '0')}:00–${String(bestStart + 3).padStart(2, '0')}:00 (${Math.round(bestSum / 60)} min logged).`,
    });
  }

  if (callouts.length === 0 && dailyOnlyCount > 0 && sortedWork.length === 0) {
    callouts.push({
      level: 'info',
      text: 'Showing retroactive daily totals from Super Productivity. Session-level insights appear as you track tasks with this plugin enabled.',
    });
  }

  return callouts;
}

function buildActivityLog(
  sessionsInRange: SessionTuple[],
  breaksInRange: DerivedBreak[],
  activeMatches: boolean,
  ctx: LookupContext,
): ActivityLogEntry[] {
  const diffMs = ctx.query.startOfNextDayDiffMs;
  const entries: ActivityLogEntry[] = [];

  for (const [startSec, durSec, taskId, projId, kind] of sessionsInRange) {
    if (kind === SESSION_KIND.WORK) {
      const title = ctx.allById.get(taskId)?.title || ctx.store.taskTitles[taskId] || '(Deleted task)';
      const proj = ctx.projectById.get(projId);
      const projectName = proj?.title || ctx.store.projectTitles[projId] || (projId ? 'Deleted Project' : '—');
      const projectColor = projId ? colorForKey(projId, proj?.theme?.primary) : '#94a3b8';
      entries.push({
        dayKey: formatDayKey(startSec * 1000, diffMs),
        startSec,
        endSec: startSec + durSec,
        durationSec: durSec,
        title,
        projectName,
        projectColor,
        kind: 'work',
      });
    } else if (kind === SESSION_KIND.IDLE_DISCARDED) {
      const title = ctx.allById.get(taskId)?.title || ctx.store.taskTitles[taskId] || 'Idle';
      entries.push({
        dayKey: formatDayKey(startSec * 1000, diffMs),
        startSec,
        endSec: startSec + durSec,
        durationSec: durSec,
        title: `${title} (idle discarded)`,
        projectName: '—',
        projectColor: '#9ca3af',
        kind: 'idle',
      });
    }
  }

  for (const b of breaksInRange) {
    entries.push({
      dayKey: b.dayKey,
      startSec: b.startSec,
      endSec: b.startSec + b.durationSec,
      durationSec: b.durationSec,
      title: b.explicit ? 'Break' : 'Pause / Break',
      projectName: '—',
      projectColor: '#94a3b8',
      kind: 'break',
    });
  }

  const active = ctx.store.activeSession;
  if (active && activeMatches) {
    const startSec = Math.floor(active.startMs / 1000);
    const endSec = Math.floor(ctx.query.nowMs / 1000);
    const durSec = Math.max(0, endSec - startSec);
    const proj = ctx.projectById.get(active.projectId);
    entries.push({
      dayKey: ctx.query.anchorDay,
      startSec,
      endSec,
      durationSec: durSec,
      title: active.taskTitle || ctx.allById.get(active.taskId)?.title || 'Active task',
      projectName: proj?.title || ctx.store.projectTitles[active.projectId] || (active.projectId ? 'Project' : '—'),
      projectColor: active.projectId ? colorForKey(active.projectId, proj?.theme?.primary) : '#10b981',
      kind: 'live',
    });
  }

  // Newest first, matching the chronological activity breakdown layout
  return entries.sort((a, b) => b.startSec - a.startSec);
}

function buildFocusTrend(
  rangeDays: string[],
  sortedWork: SessionTuple[],
  config: PluginConfig,
  diffMs: number,
  isYear: boolean,
): FocusTrendData {
  const bucketKeys = isYear
    ? Array.from(new Set(rangeDays.map((d) => d.slice(0, 7))))
    : rangeDays;
  const labels = bucketKeys.map((k) => k.slice(5));

  const grouped = new Map<string, SessionTuple[]>();
  for (const s of sortedWork) {
    const dKey = formatDayKey(s[SESSION_IDX.START_SEC] * 1000, diffMs);
    const key = isYear ? dKey.slice(0, 7) : dKey;
    const list = grouped.get(key) || [];
    list.push(s);
    grouped.set(key, list);
  }

  const deepWorkPct: number[] = [];
  const avgSessionMin: number[] = [];
  const switchesPerHr: number[] = [];

  for (const key of bucketKeys) {
    const list = grouped.get(key) || [];
    if (list.length === 0) {
      deepWorkPct.push(0);
      avgSessionMin.push(0);
      switchesPerHr.push(0);
      continue;
    }
    const m = computeSessionMetrics(list, config, diffMs);
    deepWorkPct.push(m.deepWorkPct);
    avgSessionMin.push(Math.round(m.avgSessionSec / 60));
    switchesPerHr.push(m.switchesPerHour);
  }

  return { labels, deepWorkPct, avgSessionMin, switchesPerHr };
}

function buildTopTasks(
  rangeDays: string[],
  sortedWork: SessionTuple[],
  sessionWorkByDay: Map<string, number>,
  ctx: LookupContext,
): TopTasksData {
  const agg = new Map<string, { id: string; label: string; color: string; totalSec: number; sessionCount: number }>();

  const addEntry = (taskId: string, projectId: string, sec: number, count: number) => {
    const addTo = (id: string, label: string, color: string, s: number, c: number) => {
      const cur = agg.get(id) || { id, label, color, totalSec: 0, sessionCount: 0 };
      cur.totalSec += s;
      cur.sessionCount += c;
      agg.set(id, cur);
    };

    if (ctx.query.groupBy === 'project') {
      const pid = projectId || '__none__';
      const proj = ctx.projectById.get(pid);
      const name = proj?.title || ctx.store.projectTitles[pid] || (pid === '__none__' ? 'No Project' : 'Deleted Project');
      addTo(pid, name, colorForKey(pid, proj?.theme?.primary), sec, count);
      return;
    }

    if (ctx.query.groupBy === 'tag') {
      const tagIds = ctx.allById.get(taskId)?.tagIds;
      const keys = tagIds?.length ? tagIds : ['__untagged__'];
      const shareSec = sec / keys.length;
      for (const tid of keys) {
        const tag = ctx.tagById.get(tid);
        const name = tag?.title || (tid === '__untagged__' ? 'Untagged' : 'Deleted Tag');
        addTo(tid, name, colorForKey(tid, tag?.color), shareSec, count);
      }
      return;
    }

    const name = ctx.allById.get(taskId)?.title || ctx.store.taskTitles[taskId] || '(Deleted task)';
    addTo(taskId || name, name, colorForKey(taskId || name), sec, count);
  };

  for (const day of rangeDays) {
    if ((sessionWorkByDay.get(day) || 0) > 0) {
      for (const s of sortedWork) {
        if (formatDayKey(s[SESSION_IDX.START_SEC] * 1000, ctx.query.startOfNextDayDiffMs) !== day) continue;
        addEntry(s[SESSION_IDX.TASK_ID], s[SESSION_IDX.PROJECT_ID], s[SESSION_IDX.DURATION_SEC], 1);
      }
      continue;
    }
    for (const t of ctx.leafTasks) {
      const ms = t.timeSpentOnDay?.[day];
      if (!ms || ms <= 0 || !matchesFilters(t.id, t.projectId || '', ctx)) continue;
      addEntry(t.id, t.projectId || '', Math.round(ms / 1000), 0);
    }
  }

  const totalSec = Array.from(agg.values()).reduce((sum, x) => sum + x.totalSec, 0);
  const items: TopTaskItem[] = Array.from(agg.values())
    .sort((a, b) => b.totalSec - a.totalSec)
    .slice(0, 10)
    .map((x) => ({
      id: x.id,
      label: x.label,
      color: x.color,
      totalMin: Math.round(x.totalSec / 60),
      pctOfTotal: totalSec > 0 ? Math.round((x.totalSec / totalSec) * 100) : 0,
      sessionCount: x.sessionCount,
      avgSessionMin: x.sessionCount > 0 ? Math.round(x.totalSec / 60 / x.sessionCount) : 0,
    }));

  return { items, totalMin: Math.round(totalSec / 60) };
}

function buildFatigueCurve(
  sortedWork: SessionTuple[],
  breaksInRange: DerivedBreak[],
  deepThresholdSec: number,
): FatigueCurveData {
  const sumSec = new Array(24).fill(0);
  const counts = new Array(24).fill(0);

  for (const s of sortedWork) {
    const h = new Date(s[SESSION_IDX.START_SEC] * 1000).getHours();
    sumSec[h] += s[SESSION_IDX.DURATION_SEC];
    counts[h] += 1;
  }

  const avgSessionMinByHour = sumSec.map((sec, h) =>
    counts[h] > 0 ? Math.round(sec / 60 / counts[h]) : null,
  );

  // Compare break duration immediately following deep vs. shallow sessions
  const breaksAfterDeep: number[] = [];
  const breaksAfterShallow: number[] = [];
  for (const b of breaksInRange) {
    const prevWork = sortedWork.find((s) => {
      const endSec = s[SESSION_IDX.START_SEC] + s[SESSION_IDX.DURATION_SEC];
      return Math.abs(endSec - b.startSec) <= 5;
    });
    if (!prevWork) continue;
    const min = b.durationSec / 60;
    if (prevWork[SESSION_IDX.DURATION_SEC] >= deepThresholdSec) breaksAfterDeep.push(min);
    else breaksAfterShallow.push(min);
  }

  const avgDeep = average(breaksAfterDeep);
  const avgShallow = average(breaksAfterShallow);
  return {
    hours: Array.from({ length: 24 }, (_, i) => i),
    avgSessionMinByHour,
    sessionCountByHour: counts,
    avgBreakAfterDeepMin: avgDeep !== null ? Math.round(avgDeep) : null,
    avgBreakAfterShallowMin: avgShallow !== null ? Math.round(avgShallow) : null,
  };
}

function buildFocusRatio(
  sortedWork: SessionTuple[],
  totalBreakSec: number,
  sessionsInRange: SessionTuple[],
  deepThresholdSec: number,
): FocusRatioData {
  let deepSec = 0;
  let shallowSec = 0;
  for (const s of sortedWork) {
    const dur = s[SESSION_IDX.DURATION_SEC];
    if (dur >= deepThresholdSec) deepSec += dur;
    else shallowSec += dur;
  }
  const idleSec = sessionsInRange
    .filter((s) => s[SESSION_IDX.KIND] === SESSION_KIND.IDLE_DISCARDED)
    .reduce((sum, s) => sum + s[SESSION_IDX.DURATION_SEC], 0);

  return {
    deepWorkMin: Math.round(deepSec / 60),
    shallowWorkMin: Math.round(shallowSec / 60),
    breakMin: Math.round(totalBreakSec / 60),
    idleMin: Math.round(idleSec / 60),
  };
}

function buildWorkdayDrift(
  rangeDays: string[],
  sortedWork: SessionTuple[],
  spMeta: ReturnType<typeof collectSpDailyMeta>,
  diffMs: number,
): WorkdayDriftData {
  const labels: string[] = [];
  const startMin: number[] = [];
  const endMin: number[] = [];
  const spanMin: number[] = [];

  const targetDays = rangeDays.length > 31 ? rangeDays.slice(-31) : rangeDays;
  for (const d of targetDays) {
    const daySessions = sortedWork.filter((s) => formatDayKey(s[SESSION_IDX.START_SEC] * 1000, diffMs) === d);
    let sMin: number | null = null;
    let eMin: number | null = null;

    if (daySessions.length > 0) {
      sMin = minuteOfLogicalDay(daySessions[0][SESSION_IDX.START_SEC] * 1000, d);
      const last = daySessions[daySessions.length - 1];
      eMin = minuteOfLogicalDay((last[SESSION_IDX.START_SEC] + last[SESSION_IDX.DURATION_SEC]) * 1000, d);
    } else if (spMeta.workStartByDay[d] && spMeta.workEndByDay[d]) {
      sMin = minuteOfLogicalDay(spMeta.workStartByDay[d], d);
      eMin = minuteOfLogicalDay(spMeta.workEndByDay[d], d);
    }

    if (sMin !== null && eMin !== null && eMin >= sMin) {
      const offsetMin = Math.round(diffMs / 60000);
      const clampedStart = Math.max(offsetMin, Math.min(1440 + offsetMin, Math.round(sMin)));
      const clampedEnd = Math.max(clampedStart, Math.min(1440 + offsetMin, Math.round(eMin)));
      labels.push(d.slice(5));
      startMin.push(clampedStart);
      endMin.push(clampedEnd);
      spanMin.push(clampedEnd - clampedStart);
    }
  }

  return { labels, startMin, endMin, spanMin };
}

function buildYearOverview(
  year: string,
  store: MergedStoreData,
  sessionWorkByDay: Map<string, number>,
  ctx: LookupContext,
): YearOverviewData {
  const yearDays = getRangeDays('year', `${year}-01-01`).current;
  const yearWork = sumPeriodWorkSec(yearDays, sessionWorkByDay, ctx);
  const monthMap = new Map<string, number>();
  const calendarCells: Array<[string, number]> = [];
  let maxDayMin = 60;

  for (const d of yearDays) {
    const mins = Math.round((yearWork.workSecByDay.get(d) || 0) / 60);
    calendarCells.push([d, mins]);
    if (mins > maxDayMin) maxDayMin = mins;
    const m = d.slice(0, 7);
    monthMap.set(m, (monthMap.get(m) || 0) + mins);
  }

  const months: string[] = [];
  const monthTotalsMin: number[] = [];
  for (let m = 1; m <= 12; m++) {
    const key = `${year}-${String(m).padStart(2, '0')}`;
    const fromDaily = monthMap.get(key) || 0;
    const fromSummary = Math.round((store.summaries[key]?.workSec || 0) / 60);
    months.push(key);
    monthTotalsMin.push(Math.max(fromDaily, fromSummary));
  }

  return { year, months, monthTotalsMin, calendarCells, maxDayMin };
}

function buildMarkdownReport(params: {
  tab: ViewTab;
  rangeDays: string[];
  totalWorkSec: number;
  avgDailyMin: number;
  activeDays: number;
  totalBreakSec: number;
  breakCount: number;
  deepWorkPct: number;
  taskSwitches: number;
  estimateVariancePct: number;
  estimateCount: number;
  completedTasksCount: number;
  topItems: TopTaskItem[];
}): string {
  const fmt = (min: number) => {
    const r = Math.round(min);
    const h = Math.floor(r / 60);
    const m = r % 60;
    return h <= 0 ? `${m}m` : m === 0 ? `${h}h` : `${h}h ${m}m`;
  };
  const label =
    params.tab === 'today'
      ? params.rangeDays[0]
      : params.tab === 'year'
        ? params.rangeDays[0].slice(0, 4)
        : params.tab === 'month'
          ? params.rangeDays[0].slice(0, 7)
          : `${params.rangeDays[0]} → ${params.rangeDays[params.rangeDays.length - 1]}`;

  const lines = [
    `## TimeQuantum Report — ${label}`,
    '',
    `- **Total Focus:** ${fmt(params.totalWorkSec / 60)}`,
    `- **Avg Daily Focus:** ${fmt(params.avgDailyMin)} (${params.activeDays} active day${params.activeDays === 1 ? '' : 's'})`,
    `- **Breaks:** ${fmt(params.totalBreakSec / 60)} across ${params.breakCount} break${params.breakCount === 1 ? '' : 's'}`,
    `- **Deep Work:** ${params.deepWorkPct}%`,
    `- **Context Switches:** ${params.taskSwitches}`,
    `- **Tasks Completed:** ${params.completedTasksCount}`,
  ];

  if (params.estimateCount > 0) {
    const sign = params.estimateVariancePct > 0 ? '+' : '';
    lines.push(`- **Estimate Variance:** ${sign}${params.estimateVariancePct}%`);
  }

  if (params.topItems.length > 0) {
    lines.push('', '### Top Breakdown');
    for (const item of params.topItems.slice(0, 5)) {
      lines.push(`- ${item.label}: **${fmt(item.totalMin)}** (${item.pctOfTotal}%)`);
    }
  }

  return lines.join('\n');
}

// ---------------------------------------------------------------------------
// Public entry point
// ---------------------------------------------------------------------------

export function computeAnalytics(
  store: MergedStoreData,
  sp: SpDataInput,
  config: PluginConfig,
  query: AnalyticsQuery,
): AnalyticsResult {
  const { allById, leafTasks } = getLeafTasks(sp.tasks, sp.archivedTasks);
  const ctx: LookupContext = {
    store,
    sp,
    config,
    query,
    allById,
    leafTasks,
    projectById: new Map(sp.projects.map((p) => [p.id, p])),
    tagById: new Map(sp.tags.map((t) => [t.id, t])),
  };

  const { current: rangeDays, previous: previousRangeDays } = getRangeDays(query.tab, query.anchorDay);
  const rangeSet = new Set(rangeDays);
  const prevSet = new Set(previousRangeDays);
  const allDaysSet = new Set([...rangeDays, ...previousRangeDays]);
  const diffMs = query.startOfNextDayDiffMs;

  const filteredSessions = store.sessions.filter(
    (s) => s[SESSION_IDX.KIND] === SESSION_KIND.BREAK || matchesFilters(s[SESSION_IDX.TASK_ID], s[SESSION_IDX.PROJECT_ID], ctx),
  );
  const sessionsInRange = filteredSessions.filter((s) => rangeSet.has(formatDayKey(s[SESSION_IDX.START_SEC] * 1000, diffMs)));
  const sessionsInPrev = filteredSessions.filter((s) => prevSet.has(formatDayKey(s[SESSION_IDX.START_SEC] * 1000, diffMs)));
  const sortedWork = sessionsInRange
    .filter((s) => s[SESSION_IDX.KIND] === SESSION_KIND.WORK)
    .sort((a, b) => a[SESSION_IDX.START_SEC] - b[SESSION_IDX.START_SEC]);

  const sessionWorkByDay = new Map<string, number>();
  for (const s of filteredSessions) {
    if (s[SESSION_IDX.KIND] !== SESSION_KIND.WORK) continue;
    const d = formatDayKey(s[SESSION_IDX.START_SEC] * 1000, diffMs);
    if (allDaysSet.has(d)) {
      sessionWorkByDay.set(d, (sessionWorkByDay.get(d) || 0) + s[SESSION_IDX.DURATION_SEC]);
    }
  }

  const curPeriod = sumPeriodWorkSec(rangeDays, sessionWorkByDay, ctx);
  const prevPeriod = sumPeriodWorkSec(previousRangeDays, sessionWorkByDay, ctx);
  const spMeta = collectSpDailyMeta(sp, allDaysSet);

  // Breaks: derived hybrid breaks + SP breakTime fallback on daily-only days
  const breaksInRange = deriveHybridBreaks(sessionsInRange, config.maxBreakGapMinutes, diffMs);
  const breaksInPrev = deriveHybridBreaks(sessionsInPrev, config.maxBreakGapMinutes, diffMs);
  const breakBuckets = new Array(BREAK_BUCKET_EDGES_SEC.length + 1).fill(0);
  let totalBreakSec = 0;
  let totalBreakCount = 0;

  for (const b of breaksInRange) {
    totalBreakSec += b.durationSec;
    totalBreakCount += 1;
    breakBuckets[bucketIndex(b.durationSec, BREAK_BUCKET_EDGES_SEC)] += 1;
  }
  for (const d of curPeriod.dailyOnlyDays) {
    const ms = spMeta.breakSecByDay[d] || 0;
    if (ms > 0) {
      totalBreakSec += Math.round(ms / 1000);
      totalBreakCount += Math.max(1, spMeta.breakNrByDay[d] || 0);
    }
  }
  const prevBreakSec =
    breaksInPrev.reduce((sum, b) => sum + b.durationSec, 0) +
    prevPeriod.dailyOnlyDays.reduce((sum, d) => sum + Math.round((spMeta.breakSecByDay[d] || 0) / 1000), 0);

  // Session metrics (+ rolled-up monthly summary fallback when no raw sessions exist)
  const metrics = computeSessionMetrics(sortedWork, config, diffMs);
  const monthKey = query.anchorDay.slice(0, 7);
  if (query.tab === 'month' && sortedWork.length === 0 && store.summaries[monthKey]) {
    const sum = store.summaries[monthKey];
    for (let i = 0; i < metrics.buckets.length; i++) metrics.buckets[i] += sum.sessionBuckets?.[i] || 0;
    for (let i = 0; i < breakBuckets.length; i++) breakBuckets[i] += sum.breakBuckets?.[i] || 0;
    metrics.deepWorkSec = sum.deepWorkSec || 0;
    metrics.taskSwitches = sum.contextSwitches || 0;
  }

  const totalWorkSec = rangeDays.reduce((sum, d) => sum + (curPeriod.workSecByDay.get(d) || 0), 0);
  const prevWorkSec = previousRangeDays.reduce((sum, d) => sum + (prevPeriod.workSecByDay.get(d) || 0), 0);

  const active = store.activeSession;
  const activeMatches = Boolean(
    active &&
    query.anchorDay === formatDayKey(query.nowMs, diffMs) &&
    rangeSet.has(query.anchorDay) &&
    matchesFilters(active.taskId, active.projectId, ctx),
  );
  const liveElapsedSec = activeMatches && active ? Math.max(0, Math.round((query.nowMs - active.startMs) / 1000)) : 0;

  const curAvg = computeActiveAverage(rangeDays, curPeriod.workSecByDay, config);
  const prevAvg = computeActiveAverage(previousRangeDays, prevPeriod.workSecByDay, config);

  const monthDays = getRangeDays('month', query.anchorDay).current;
  const calWork = sumPeriodWorkSec(monthDays, sessionWorkByDay, ctx);
  const calCells: Array<[string, number]> = monthDays.map((d) => [d, Math.round((calWork.workSecByDay.get(d) || 0) / 60)]);
  const calMaxMin = calCells.reduce((max, [, m]) => Math.max(max, m), 60);

  const deepThresholdSec = config.deepWorkThresholdMinutes * 60;
  const estimateAccuracy = buildEstimateAccuracy(rangeDays, ctx);
  const topTasks = buildTopTasks(rangeDays, sortedWork, sessionWorkByDay, ctx);
  const completedTasksCount = leafTasks.filter((t) => {
    if (!t.doneOn || !matchesFilters(t.id, t.projectId || '', ctx)) return false;
    return rangeSet.has(formatDayKey(t.doneOn, diffMs));
  }).length;
  const markdownReport = buildMarkdownReport({
    tab: query.tab,
    rangeDays,
    totalWorkSec: totalWorkSec + liveElapsedSec,
    avgDailyMin: curAvg.avgDailyMin,
    activeDays: curAvg.activeDays,
    totalBreakSec,
    breakCount: totalBreakCount,
    deepWorkPct: metrics.deepWorkPct,
    taskSwitches: metrics.taskSwitches,
    estimateVariancePct: estimateAccuracy.overallVariancePct,
    estimateCount: estimateAccuracy.items.length,
    completedTasksCount,
    topItems: topTasks.items,
  });

  return {
    rangeDays,
    previousRangeDays,
    hasDailyOnlyDays: curPeriod.dailyOnlyDays.length > 0,
    dailyOnlyDayCount: curPeriod.dailyOnlyDays.length,
    hasSessionData: sortedWork.length > 0 || activeMatches,
    totals: {
      workSec: totalWorkSec + liveElapsedSec,
      breakSec: totalBreakSec,
      breakCount: totalBreakCount,
      avgBreakSec: totalBreakCount > 0 ? Math.round(totalBreakSec / totalBreakCount) : 0,
      sessionCount: sortedWork.length,
      avgSessionSec: metrics.avgSessionSec,
      avgDailyMin: curAvg.avgDailyMin,
      activeDays: curAvg.activeDays,
      totalDays: rangeDays.length,
    },
    insights: {
      taskSwitches: metrics.taskSwitches,
      projectSwitches: metrics.projectSwitches,
      switchesPerHour: metrics.switchesPerHour,
      longestSessionSec: metrics.longestSessionSec,
      deepWorkSec: metrics.deepWorkSec,
      deepWorkPct: metrics.deepWorkPct,
      callouts: buildCallouts(sortedWork, metrics, curPeriod.dailyOnlyDays.length, config),
      periodComparison: {
        currentWorkSec: totalWorkSec,
        previousWorkSec: prevWorkSec,
        workDeltaPct: prevWorkSec > 0 ? Math.round(((totalWorkSec - prevWorkSec) / prevWorkSec) * 100) : null,
        currentBreakSec: totalBreakSec,
        previousBreakSec: prevBreakSec,
        currentAvgDailyMin: curAvg.avgDailyMin,
        previousAvgDailyMin: prevAvg.avgDailyMin,
        activeDays: curAvg.activeDays,
        totalDays: rangeDays.length,
        onlyActiveDaysUsed: config.onlyActiveDaysInAverages,
        minActiveDayMinutes: config.minActiveDayMinutes,
      },
      workdaySpan: buildWorkdaySpan(rangeDays, curPeriod.workSecByDay, sortedWork, spMeta, ctx),
      completedTasksCount,
      markdownReport,
    },
    charts: {
      gantt: buildGanttData(rangeDays, filteredSessions, breaksInRange, activeMatches, ctx),
      dailyBars: buildDailyBars(rangeDays, curPeriod.dailyOnlyDays, sortedWork, sessionWorkByDay, ctx),
      sessionHistogram: {
        title: 'Session Length Distribution',
        labels: SESSION_BUCKET_LABELS,
        counts: metrics.buckets,
        unit: 'sessions',
      },
      breakHistogram: {
        title: 'Break Length Distribution',
        labels: BREAK_BUCKET_LABELS,
        counts: breakBuckets,
        unit: 'breaks',
      },
      hourHeatmap: buildHourHeatmap(rangeDays, sortedWork, ctx),
      estimateAccuracy,
      monthCalendar: { month: monthKey, cells: calCells, maxMinutes: calMaxMin },
      focusTrend: buildFocusTrend(rangeDays, sortedWork, config, diffMs, query.tab === 'year'),
      topTasks,
      fatigueCurve: buildFatigueCurve(sortedWork, breaksInRange, deepThresholdSec),
      focusRatio: buildFocusRatio(sortedWork, totalBreakSec, sessionsInRange, deepThresholdSec),
      workdayDrift: buildWorkdayDrift(rangeDays, sortedWork, spMeta, diffMs),
      yearOverview: buildYearOverview(query.anchorDay.slice(0, 4), store, sessionWorkByDay, ctx),
    },
    activityLog: buildActivityLog(sessionsInRange, breaksInRange, activeMatches, ctx),
  };
}
