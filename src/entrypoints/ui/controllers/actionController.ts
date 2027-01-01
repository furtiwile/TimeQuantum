import {
  SESSION_IDX,
  type GroupByMode,
  type HostMessage,
  type HostSnapshot,
  type RangePeriod,
  type ViewTab,
  type WorkModeFilter,
} from '../../../domain/types';
import type {
  ActivityLogEntry,
  ChartHandle,
  GanttSegment,
  HabitAnalyticsItem,
  ThemeProvider,
} from '../../../domain/interfaces';
import {
  formatClockTime,
  formatDisplayDate,
  formatDurationMinutes,
  parseDayKey,
} from '../../../domain/time';
import { sliceSessionsByTimeRange } from '../../../application/analytics/indexing';
import { sendHostMessage } from '../core/hostClient';
import { syncTopBarMode, syncToolbarUi } from '../components/toolbar';
import { scheduleUndoableDelete } from '../components/undoToast';
import { structuralSignatureFromResult, updateGroupByInPlace } from '../views/chartsView';
import type { HabitsViewActions } from '../views/habitsView';
import { openActivityEditorDialog } from '../dialogs/activityEditorDialog';
import { openHabitEditorDialog } from '../dialogs/habitEditorDialog';
import { openNotesDialog } from '../dialogs/notesDialog';
import type { UiStore } from '../state/uiStore';

export type NotifyFn = (msg: string, type: 'SUCCESS' | 'WARNING' | 'ERROR') => void;

export interface ActionControllerDeps {
  store: UiStore;
  mountedChartMap: Map<string, ChartHandle<any>>;
  getTheme: ThemeProvider;
  notify: NotifyFn;
  applyAnalyticsUpdate: (shouldPopulateFilters?: boolean) => void;
  fetchAllData: (isBackgroundRefresh?: boolean) => Promise<void>;
  sendMessage?: <T = unknown>(message: HostMessage) => Promise<T>;
}

export interface ActionController {
  habitActions: HabitsViewActions;
  savePrefs(): Promise<void>;
  handleHostAction(msg: HostMessage, successMsg: string): Promise<boolean>;
  handleChangeGroupBy(mode: GroupByMode): void;
  handleSelectOverview(): void;
  handleSelectTab(clicked: ViewTab): void;
  handleProjectFilterChange(val: string): void;
  handleTagFilterChange(val: string): void;
  handleWorkModeChange(mode: WorkModeFilter): void;
  handleAddActivityEntry(): void;
  handleEditActivityEntry(entry: ActivityLogEntry): void;
  handleMergeSessions(keyA: string, keyB: string): void;
  handleOpenActivityNotes(entry: ActivityLogEntry): void;
  handleGanttSegmentClick(seg: GanttSegment, nativeEvent?: MouseEvent): void;
  handleGanttEmptySlotClick(dayKey: string, clickedMin: number): void;
}

function actionErrorPrefix(msg: HostMessage): string {
  return msg.type.toLowerCase().includes('session') ? 'Session action failed' : 'Habit action failed';
}

/** Handles user actions: session CRUD, undoable deletes, habit actions, filters, tabs, and preference persistence. */
export function createActionController({
  store,
  mountedChartMap,
  getTheme,
  notify,
  applyAnalyticsUpdate,
  fetchAllData,
  sendMessage = sendHostMessage,
}: ActionControllerDeps): ActionController {
  const savePrefs = async (): Promise<void> => {
    const snap = store.getSnapshot();
    if (!snap) return;
    try {
      await sendMessage({ type: 'savePrefs', prefs: snap.prefs });
    } catch (err) {
      notify(`Failed to save preferences: ${String(err)}`, 'ERROR');
    }
  };

  const handleHostAction = async (msg: HostMessage, successMsg: string): Promise<boolean> => {
    try {
      const res = await sendMessage<{ ok?: boolean; error?: string; snapshot?: HostSnapshot }>(msg);
      if (res && typeof res === 'object' && 'ok' in res && !res.ok) {
        if (res.snapshot) {
          store.setSnapshot(res.snapshot);
          store.invalidateAnalyticsCache();
          applyAnalyticsUpdate(false);
        }
        notify(res.error || 'Action could not be completed.', 'WARNING');
        return false;
      }
      if (res?.snapshot) {
        store.setSnapshot(res.snapshot);
      }
      store.invalidateAnalyticsCache();
      applyAnalyticsUpdate(false);
      notify(successMsg, 'SUCCESS');
      return true;
    } catch (err) {
      notify(`${actionErrorPrefix(msg)}: ${String(err)}`, 'ERROR');
      return false;
    }
  };

  const queueDeleteSession = (key: string, label: string): void => {
    const snap = store.getSnapshot();
    if (!snap) return;
    store.addPendingDelete(key);
    store.invalidateAnalyticsCache();
    applyAnalyticsUpdate(false);
    scheduleUndoableDelete(
      `Deleted "${label}"`,
      () => {
        void handleHostAction({ type: 'deleteSession', key }, `Deleted "${label}".`).then((ok) => {
          store.removePendingDelete(key);
          if (!ok) {
            store.invalidateAnalyticsCache();
            applyAnalyticsUpdate(false);
            void fetchAllData(true);
          }
        });
      },
      () => {
        store.removePendingDelete(key);
        store.invalidateAnalyticsCache();
        applyAnalyticsUpdate(false);
        notify(`Restored "${label}".`, 'SUCCESS');
      },
    );
  };

  const handleChangeGroupBy = (mode: GroupByMode): void => {
    const snap = store.getSnapshot();
    const spData = store.getSpData();
    if (!snap || !spData) return;
    snap.prefs.groupBy = mode;
    const anchorDay = store.getAnchorDay();
    syncToolbarUi(snap, anchorDay);
    syncTopBarMode(snap.prefs.topBarMode || 'sticky');
    const nextRes = store.computeCurrentAnalytics();
    const toggles = store.effectiveToggles(snap);
    const nextSig = nextRes ? structuralSignatureFromResult(snap, anchorDay, nextRes, toggles) : '';
    if (nextRes && mountedChartMap.has('breakdownDonut') && nextSig === store.getLastStructuralSignature()) {
      store.setLastResult(nextRes);
      updateGroupByInPlace(mountedChartMap, nextRes, mode, getTheme);
    } else {
      applyAnalyticsUpdate(false);
    }
    void savePrefs();
  };

  const habitActions: HabitsViewActions = {
    onHabitAction: (msg: HostMessage, successMsg: string) => void handleHostAction(msg, successMsg),
    onEditHabit: (habit: HabitAnalyticsItem, dayKey?: string) => {
      const snap = store.getSnapshot();
      if (!snap) return;
      openHabitEditorDialog({
        snapshot: snap,
        spData: store.getSpData(),
        habit,
        defaultDayKey: dayKey || snap.dayContext.todayStr,
        onSave: (msg, successMsg) => void handleHostAction(msg, successMsg),
      });
    },
    onOpenHabitsTab: () => {
      const snap = store.getSnapshot();
      if (!snap) return;
      snap.prefs.activeTab = 'habits';
      applyAnalyticsUpdate(false);
      void savePrefs();
    },
  };

  const handleEditActivityEntry = (entry: ActivityLogEntry): void => {
    const snap = store.getSnapshot();
    if (!snap) return;
    const allowSplitMerge = snap.prefs.toggles.showFeatureSessionSplitMerge;
    openActivityEditorDialog({
      snapshot: snap,
      spData: store.getSpData(),
      defaultDayKey: entry.dayKey,
      entry,
      existingNote: entry.taskId ? store.resolveTaskNote(entry.taskId) : '',
      onSave: (msg, successMsg) => void handleHostAction(msg, successMsg),
      onDelete: (key) => queueDeleteSession(key, entry.title || 'Activity entry'),
      onSplit: allowSplitMerge
        ? (key, splitAtSec) =>
            void handleHostAction({ type: 'splitSession', key, splitAtSec }, 'Split session into two.')
        : undefined,
      onOpenNotes: (payload) => openNotesDialog(payload, notify),
    });
  };

  const openGanttNotes = (seg: GanttSegment): void => {
    if (!seg.hasNotes || !seg.taskId) return;
    const noteText = store.resolveTaskNote(seg.taskId);
    if (!noteText) return;
    const endText = seg.kind === 'live' ? 'now' : formatClockTime(seg.endSec);
    const durSec = Number.isFinite(seg.rawDurationSec) ? seg.rawDurationSec : seg.durationSec;
    const projPart = seg.projectName && seg.projectName !== '—' ? ` · ${seg.projectName}` : '';
    const meta = `${formatDisplayDate(seg.dayKey)} · ${formatClockTime(seg.startSec)}–${endText} (${formatDurationMinutes(durSec / 60)})${projPart}`;
    openNotesDialog({ title: seg.label, parentTitle: seg.parentTitle, meta, noteText }, notify);
  };

  return {
    habitActions,
    savePrefs,
    handleHostAction,
    handleChangeGroupBy,
    handleSelectOverview: () => {
      const snap = store.getSnapshot();
      if (!snap) return;
      snap.prefs.activeTab = snap.prefs.selectedPeriod || 'today';
      applyAnalyticsUpdate(false);
      void savePrefs();
    },
    handleSelectTab: (clicked: ViewTab) => {
      const snap = store.getSnapshot();
      if (!snap) return;
      if (clicked === 'activity' || clicked === 'habits') {
        snap.prefs.activeTab = clicked;
      } else {
        snap.prefs.selectedPeriod = clicked as RangePeriod;
        if (snap.prefs.activeTab !== 'activity' && snap.prefs.activeTab !== 'habits') {
          snap.prefs.activeTab = clicked;
        }
      }
      applyAnalyticsUpdate(false);
      void savePrefs();
    },
    handleProjectFilterChange: (val: string) => {
      const snap = store.getSnapshot();
      if (!snap) return;
      snap.prefs.selectedProjectId = val;
      applyAnalyticsUpdate(false);
      void savePrefs();
    },
    handleTagFilterChange: (val: string) => {
      const snap = store.getSnapshot();
      if (!snap) return;
      snap.prefs.selectedTagId = val;
      applyAnalyticsUpdate(false);
      void savePrefs();
    },
    handleWorkModeChange: (mode: WorkModeFilter) => {
      const snap = store.getSnapshot();
      if (!snap) return;
      snap.prefs.selectedWorkMode = mode;
      applyAnalyticsUpdate(false);
      void savePrefs();
    },
    handleAddActivityEntry: () => {
      const snap = store.getSnapshot();
      if (!snap) return;
      openActivityEditorDialog({
        snapshot: snap,
        spData: store.getSpData(),
        defaultDayKey: store.getAnchorDay() || snap.dayContext.todayStr,
        onSave: (msg, successMsg) => void handleHostAction(msg, successMsg),
        onDelete: (key) => queueDeleteSession(key, 'Activity entry'),
        onOpenNotes: (payload) => openNotesDialog(payload, notify),
      });
    },
    handleEditActivityEntry,
    handleMergeSessions: (keyA: string, keyB: string) => {
      void handleHostAction({ type: 'mergeSessions', keyA, keyB }, 'Merged adjacent sessions.');
    },
    handleOpenActivityNotes: (entry: ActivityLogEntry) => {
      const noteText = store.resolveTaskNote(entry.taskId);
      if (!noteText) return;
      const endText = entry.kind === 'live' ? 'now' : formatClockTime(entry.endSec);
      const meta = `${formatDisplayDate(entry.dayKey)} · ${formatClockTime(entry.startSec)}–${endText} (${formatDurationMinutes(entry.durationSec / 60)}) · ${entry.projectName}`;
      openNotesDialog({ title: entry.title, parentTitle: entry.parentTitle, meta, noteText }, notify);
    },
    handleGanttSegmentClick: (seg: GanttSegment, nativeEvent?: MouseEvent) => {
      const snap = store.getSnapshot();
      if (!snap) return;
      if (nativeEvent?.shiftKey && seg.hasNotes && seg.taskId) {
        openGanttNotes(seg);
        return;
      }
      if (seg.kind === 'live') {
        if (seg.hasNotes && seg.taskId) openGanttNotes(seg);
        return;
      }
      const projName =
        seg.projectName ||
        (seg.projectId ? snap.store.projectTitles?.[seg.projectId] || seg.projectId : '—');
      const entry: ActivityLogEntry = {
        dayKey: seg.dayKey,
        startSec: seg.startSec,
        endSec: seg.endSec,
        durationSec: seg.rawDurationSec,
        taskId: seg.taskId,
        projectId: seg.projectId,
        sessionKey: seg.sessionKey,
        title: seg.label,
        parentTitle: seg.parentTitle,
        hasNotes: Boolean(seg.hasNotes),
        isNonWork: seg.isNonWork,
        projectName: projName,
        projectColor: seg.color,
        kind: seg.kind,
      };
      handleEditActivityEntry(entry);
    },
    handleGanttEmptySlotClick: (dayKey: string, clickedMin: number) => {
      const snap = store.getSnapshot();
      if (!snap || !/^\d{4}-\d{2}-\d{2}$/.test(dayKey) || !Number.isFinite(clickedMin)) return;
      const dayCutoffMs = Math.max(0, snap.dayContext.startOfNextDayDiffMs || 0);
      const wholeMin = Math.floor(clickedMin);
      const baseDt = parseDayKey(dayKey);
      const dayOffset = Math.floor(wholeMin / 1440);
      const remMin = wholeMin - dayOffset * 1440;
      baseDt.setDate(baseDt.getDate() + dayOffset);
      baseDt.setHours(Math.floor(remMin / 60), remMin % 60, 0, 0);
      const clickedSec = Math.floor(baseDt.getTime() / 1000);
      const snappedStart = Math.floor(clickedSec / 300) * 300;

      const dayStartDt = parseDayKey(dayKey);
      const dayStartSec = Math.floor((dayStartDt.getTime() + dayCutoffMs) / 1000);
      const nextDayDt = parseDayKey(dayKey);
      nextDayDt.setDate(nextDayDt.getDate() + 1);
      const dayEndSec = Math.floor((nextDayDt.getTime() + dayCutoffMs) / 1000);

      let prevEndSec = dayStartSec;
      let nextStartSec = dayEndSec;
      const considerOccupied = (sStart: number, sEnd: number): void => {
        if (sEnd <= dayStartSec || sStart >= dayEndSec) return;
        if (sEnd <= clickedSec && sEnd > prevEndSec) prevEndSec = sEnd;
        if (sStart >= clickedSec && sStart < nextStartSec) nextStartSec = sStart;
        if (sStart < clickedSec && sEnd > clickedSec) {
          prevEndSec = Math.max(prevEndSec, sEnd);
          nextStartSec = Math.min(nextStartSec, sStart);
        }
      };

      const nearbySessions = sliceSessionsByTimeRange(snap.store.sessions, dayStartSec - 86_400, dayEndSec);
      for (const tuple of nearbySessions) {
        const sStart = tuple[SESSION_IDX.START_SEC];
        const sDur = tuple[SESSION_IDX.DURATION_SEC];
        if (!Number.isFinite(sStart) || !Number.isFinite(sDur) || sDur <= 0) continue;
        considerOccupied(sStart, sStart + sDur);
      }

      const active = snap.store.activeSession;
      if (active && dayKey === snap.dayContext.todayStr && Number.isFinite(active.startMs)) {
        const aStart = Math.floor(active.startMs / 1000);
        const aEnd = Math.max(aStart, Math.floor(Date.now() / 1000));
        considerOccupied(aStart, aEnd);
      }

      const gapSec = nextStartSec - prevEndSec;
      let initialStartSec: number;
      let initialEndSec: number;
      if (gapSec >= 1800) {
        initialStartSec = Math.max(prevEndSec, Math.min(snappedStart, nextStartSec - 1800));
        initialEndSec = initialStartSec + 1800;
      } else if (gapSec >= 60) {
        initialStartSec = prevEndSec;
        initialEndSec = nextStartSec;
      } else {
        initialStartSec = snappedStart;
        initialEndSec = snappedStart + 1800;
      }

      openActivityEditorDialog({
        snapshot: snap,
        spData: store.getSpData(),
        defaultDayKey: dayKey,
        initialStartSec,
        initialEndSec,
        onSave: (msg, successMsg) => void handleHostAction(msg, successMsg),
        onDelete: (key) => queueDeleteSession(key, 'Activity entry'),
        onOpenNotes: (payload) => openNotesDialog(payload, notify),
      });
    },
  };
}
