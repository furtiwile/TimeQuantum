import { DEFAULT_CONFIG, DEFAULT_PREFS, type HostSnapshot, type VisualToggles } from '../../../domain/types';
import type { AnalyticsResult, SpDataInput } from '../../../domain/interfaces';
import { resolveEffectiveToggles } from '../../../domain/config';
import { hashValue64 } from '../../../domain/hash';
import { addDays, getRangeDays } from '../../../domain/time';
import { computeAnalytics } from '../../../application/analyticsService';

const ANALYTICS_CACHE_MAX = 24;

export interface UiStore {
  getSnapshot(): HostSnapshot | null;
  setSnapshot(next: HostSnapshot | null): void;
  getSpData(): SpDataInput | null;
  setSpData(next: SpDataInput | null): void;
  getAnchorDay(): string;
  setAnchorDay(dayKey: string): void;
  getLastResult(): AnalyticsResult | null;
  setLastResult(res: AnalyticsResult | null): void;
  getLastStructuralSignature(): string;
  setLastStructuralSignature(sig: string): void;
  getLastFilterOptionsSig(): string;
  setLastFilterOptionsSig(sig: string): void;
  hasAppliedBootDefaults(): boolean;
  markBootDefaultsApplied(): void;
  effectiveToggles(snap?: HostSnapshot | null): VisualToggles;
  addPendingDelete(key: string): void;
  removePendingDelete(key: string): void;
  applyPendingDeletes(snap: HostSnapshot): HostSnapshot;
  getRequestedArchiveYears(): string[];
  collectNeededArchiveYears(): string[];
  unmarkArchiveYears(years: ReadonlyArray<string>): void;
  isArchiveFetchInFlight(): boolean;
  setArchiveFetchInFlight(inFlight: boolean): void;
  invalidateAnalyticsCache(): void;
  computeCurrentAnalytics(nowMs?: number): AnalyticsResult | null;
  resolveTaskNote(taskId: string): string;
}

/** Pure, DOM-free UI state container with LRU analytics cache, pending deletes, and archive tracking. */
export function createUiStore(): UiStore {
  let rawSnapshot: HostSnapshot | null = null;
  let snapshot: HostSnapshot | null = null;
  let spData: SpDataInput | null = null;
  let anchorDay = '';
  let lastResult: AnalyticsResult | null = null;
  let lastStructuralSignature = '';
  let lastFilterOptionsSig = '';
  let bootDefaultsApplied = false;
  let analyticsCacheRevision = 0;
  let archiveFetchInFlight = false;

  const analyticsCache = new Map<string, AnalyticsResult>();
  const pendingDeletedSessionKeys = new Set<string>();
  const requestedArchiveYears = new Set<string>();
  let taskNoteIndex: Map<string, string> | null = null;

  const ensureTaskNoteIndex = (): Map<string, string> => {
    if (taskNoteIndex) return taskNoteIndex;
    const map = new Map<string, string>();
    // Store fallback lowest priority; archived beats store; active beats archived.
    // Explicit plugin edits (noteUpdatedAt) override SP task notes immediately.
    const noteUpdatedAt = (snapshot?.store as { noteUpdatedAt?: Record<string, number> } | undefined)?.noteUpdatedAt;
    for (const [id, note] of Object.entries(snapshot?.store.taskNotes || {})) {
      if (note) map.set(id, note);
    }
    for (const t of spData?.archivedTasks || []) {
      if (typeof t.notes === 'string' && t.notes.length > 0 && !noteUpdatedAt?.[t.id]) {
        map.set(t.id, t.notes);
      }
    }
    for (const t of spData?.tasks || []) {
      if (typeof t.notes === 'string' && t.notes.length > 0 && !noteUpdatedAt?.[t.id]) {
        map.set(t.id, t.notes);
      }
    }
    taskNoteIndex = map;
    return map;
  };

  const applyPendingDeletes = (snap: HostSnapshot): HostSnapshot => {
    if (pendingDeletedSessionKeys.size === 0) return snap;
    return {
      ...snap,
      store: {
        ...snap.store,
        sessions: snap.store.sessions.filter(
          (s) => !pendingDeletedSessionKeys.has(`${s[0]}:${s[1]}:${s[2]}:${s[4]}`),
        ),
      },
    };
  };

  const effectiveToggles = (snap: HostSnapshot | null = snapshot): VisualToggles => {
    if (!snap) return DEFAULT_PREFS.toggles;
    return resolveEffectiveToggles((snap.prefs || DEFAULT_PREFS).toggles, snap.powerPrefs);
  };

  return {
    getSnapshot: () => snapshot,
    setSnapshot: (next) => {
      rawSnapshot = next;
      snapshot = next ? applyPendingDeletes(next) : null;
      taskNoteIndex = null;
    },
    getSpData: () => spData,
    setSpData: (next) => {
      spData = next;
      taskNoteIndex = null;
    },
    getAnchorDay: () => anchorDay,
    setAnchorDay: (dayKey) => {
      anchorDay = dayKey;
    },
    getLastResult: () => lastResult,
    setLastResult: (res) => {
      lastResult = res;
    },
    getLastStructuralSignature: () => lastStructuralSignature,
    setLastStructuralSignature: (sig) => {
      lastStructuralSignature = sig;
    },
    getLastFilterOptionsSig: () => lastFilterOptionsSig,
    setLastFilterOptionsSig: (sig) => {
      lastFilterOptionsSig = sig;
    },
    hasAppliedBootDefaults: () => bootDefaultsApplied,
    markBootDefaultsApplied: () => {
      bootDefaultsApplied = true;
    },
    effectiveToggles,
    addPendingDelete: (key) => {
      pendingDeletedSessionKeys.add(key);
      if (rawSnapshot) {
        snapshot = applyPendingDeletes(rawSnapshot);
      }
    },
    removePendingDelete: (key) => {
      pendingDeletedSessionKeys.delete(key);
      if (rawSnapshot) {
        snapshot = applyPendingDeletes(rawSnapshot);
      }
    },
    applyPendingDeletes,
    getRequestedArchiveYears: () => Array.from(requestedArchiveYears),
    collectNeededArchiveYears: () => {
      if (!snapshot || !anchorDay || archiveFetchInFlight || !/^\d{4}-\d{2}-\d{2}$/.test(anchorDay)) return [];
      const info = snapshot.store.archiveInfo;
      if (!info || info.years.length === 0) return [];
      const available = new Set(info.years);
      const loaded = new Set(info.loadedYears);
      const anchorYear = anchorDay.slice(0, 4);
      const needed = [anchorYear, addDays(anchorDay, -84).slice(0, 4)];
      const tab = snapshot.prefs.activeTab;
      const effectivePeriod = tab === 'activity' || tab === 'habits' ? snapshot.prefs.selectedPeriod : tab;
      if (effectivePeriod === 'year') {
        const y = Number(anchorYear);
        if (Number.isFinite(y) && y > 0) needed.push(String(y - 1));
      }
      let missing = false;
      for (const y of needed) {
        if (available.has(y) && !loaded.has(y)) {
          requestedArchiveYears.add(y);
          missing = true;
        }
      }
      return missing ? Array.from(requestedArchiveYears) : [];
    },
    unmarkArchiveYears: (years) => {
      for (const y of years) requestedArchiveYears.delete(y);
    },
    isArchiveFetchInFlight: () => archiveFetchInFlight,
    setArchiveFetchInFlight: (inFlight) => {
      archiveFetchInFlight = inFlight;
    },
    invalidateAnalyticsCache: () => {
      analyticsCacheRevision += 1;
      analyticsCache.clear();
    },
    computeCurrentAnalytics: (nowMs = Date.now()) => {
      if (!snapshot || !spData) return null;
      const prefs = snapshot.prefs || DEFAULT_PREFS;
      const toggles = effectiveToggles(snapshot);
      const workOpts = {
        selectedWorkMode: prefs.selectedWorkMode || 'all',
        workingTagIds: prefs.workingTagIds || [],
        nonWorkingTagIds: prefs.nonWorkingTagIds || [],
        workingProjectIds: prefs.workingProjectIds || [],
        nonWorkingProjectIds: prefs.nonWorkingProjectIds || [],
        defaultWorkClassification: prefs.defaultWorkClassification || 'working',
        workTagConflictRule: prefs.workTagConflictRule || 'working_wins',
        nonWorkGanttStyle: prefs.nonWorkGanttStyle || 'stripes',
      };
      const effectivePeriod =
        prefs.activeTab === 'activity' || prefs.activeTab === 'habits'
          ? prefs.selectedPeriod || 'today'
          : prefs.activeTab;
      const includeLiveBucket =
        Boolean(snapshot.store.activeSession) &&
        prefs.activeTab !== 'habits' &&
        getRangeDays(effectivePeriod, anchorDay).current.includes(snapshot.dayContext.todayStr);
      const cacheKey = hashValue64([
        analyticsCacheRevision,
        prefs.activeTab,
        prefs.selectedPeriod || 'today',
        anchorDay,
        prefs.groupBy,
        prefs.selectedProjectId,
        prefs.selectedTagId,
        workOpts,
        snapshot.config || DEFAULT_CONFIG,
        snapshot.dayContext.startOfNextDayDiffMs,
        includeLiveBucket ? Math.floor(nowMs / 15_000) : 0,
        toggles,
      ]);
      const cached = analyticsCache.get(cacheKey);
      if (cached) {
        analyticsCache.delete(cacheKey);
        analyticsCache.set(cacheKey, cached);
        return cached;
      }
      const result = computeAnalytics(snapshot.store, spData, snapshot.config || DEFAULT_CONFIG, {
        tab: prefs.activeTab,
        period: prefs.selectedPeriod || 'today',
        anchorDay,
        groupBy: prefs.groupBy,
        selectedProjectId: prefs.selectedProjectId,
        selectedTagId: prefs.selectedTagId,
        ...workOpts,
        startOfNextDayDiffMs: snapshot.dayContext.startOfNextDayDiffMs,
        nowMs,
        toggles,
      });
      if (analyticsCache.size >= ANALYTICS_CACHE_MAX) {
        const oldest = analyticsCache.keys().next().value;
        if (oldest !== undefined) analyticsCache.delete(oldest);
      }
      analyticsCache.set(cacheKey, result);
      return result;
    },
    resolveTaskNote: (taskId) => ensureTaskNoteIndex().get(taskId) || '',
  };
}
