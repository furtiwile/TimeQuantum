import type {
  GroupByMode,
  HostMessage,
  HostSnapshot,
  RangePeriod,
  ViewTab,
  WorkModeFilter,
} from '../../../domain/types';
import type {
  ActivityLogEntry,
  ChartHandle,
  GanttSegment,
  HabitAnalyticsItem,
  ThemeProvider,
} from '../../../domain/interfaces';
import {
  formatClockFromMinutes,
  formatClockTime,
  formatDisplayDate,
  formatDurationMinutes,
} from '../../../domain/time';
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
  handleGanttSegmentClick(seg: GanttSegment): void;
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
      const res = await sendMessage<{ ok: boolean; snapshot: HostSnapshot }>(msg);
      store.setSnapshot(res.snapshot);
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
    store.setSnapshot(snap);
    store.invalidateAnalyticsCache();
    applyAnalyticsUpdate(false);
    scheduleUndoableDelete(
      `Deleted "${label}"`,
      () => {
        void handleHostAction({ type: 'deleteSession', key }, `Deleted "${label}".`).then((ok) => {
          store.removePendingDelete(key);
          if (!ok) void fetchAllData(true);
        });
      },
      () => {
        store.removePendingDelete(key);
        void fetchAllData(true);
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
      });
    },
    handleEditActivityEntry: (entry: ActivityLogEntry) => {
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
      });
    },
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
    handleGanttSegmentClick: (seg: GanttSegment) => {
      if (!seg.hasNotes || !seg.taskId) return;
      const noteText = store.resolveTaskNote(seg.taskId);
      if (!noteText) return;
      const meta = `${formatDisplayDate(seg.dayKey)} · ${formatClockFromMinutes(seg.startMin)}–${formatClockFromMinutes(seg.endMin)} (${formatDurationMinutes(seg.durationSec / 60)})`;
      openNotesDialog({ title: seg.label, parentTitle: seg.parentTitle, meta, noteText }, notify);
    },
  };
}
