import type { PluginAPI as PluginAPIType } from '@super-productivity/plugin-api';
import type { DevicePowerPrefs, HostMessage, HostSnapshot, LocalBackupReceipt } from '../domain/types';
import { createPowerPreset, normalizeDevicePowerPrefs, normalizePrefs, sessionKey } from '../domain/config';
import { formatDayKey } from '../domain/time';
import {
  buildBackupPayload,
  computeStoreBackupHash,
  summarizeBackupPreview,
  verifyBackupIntegrity,
} from '../application/storage/backupService';
import {
  HabitBlobTarget,
  deleteDisabledHabitsFromBlob,
  deleteHabitFromBlob,
  restoreHabitInBlob,
} from '../application/storage/habitStore';
import { buildDemoDataset } from '../application/demo/demoData';
import { estimateNotesStorage } from '../application/storage/compression';
import { insertSessionSorted } from '../application/tracking/sessionLogger';
import {
  SessionBlobTarget,
  applyHabitEditToBlob,
  deleteSessionFromBlob,
  mergeSessionsInBlob,
  splitSessionInBlob,
  upsertManualSession,
} from '../application/tracking/sessionEditor';
import { detectMobileRuntime } from './host/deviceEnv';

declare const PluginAPI: PluginAPIType;

const todayStr = formatDayKey(Date.now(), 0);
const dataset = buildDemoDataset(todayStr);
const initialDemoHabits = Object.fromEntries(
  Object.entries(dataset.store.habits).map(([id, h]) => [id, { ...h, countOnDay: { ...h.countOnDay } }]),
);
const isMobile = detectMobileRuntime();
let demoPowerPrefs: DevicePowerPrefs = createPowerPreset(isMobile ? 'balanced' : 'full', isMobile);
let demoLastBackupReceipt: LocalBackupReceipt | null = null;
let demoBackupHistory: LocalBackupReceipt[] = [];
const demoRegisteredHooks = { actionHook: true, taskEventHooks: true };
let snackShown = false;

function toHabitTarget(): HabitBlobTarget {
  return {
    habits: dataset.store.habits,
    deletedHabitIds: dataset.store.deletedHabitIds,
    updatedAt: Date.now(),
  };
}

function toSessionTarget(): SessionBlobTarget {
  return {
    sessions: dataset.store.sessions,
    taskTitles: dataset.store.taskTitles,
    projectTitles: dataset.store.projectTitles,
    deletedSessionKeys: dataset.store.deletedSessionKeys,
    updatedAt: Date.now(),
  };
}

function syncDemoDeviceBucketsAfterMutation(prevKeys: Set<string>, nextSessions: typeof dataset.store.sessions): void {
  const nextKeys = new Set(nextSessions.map(sessionKey));
  const removedKeys = new Set<string>();
  for (const k of prevKeys) {
    if (!nextKeys.has(k)) removedKeys.add(k);
  }
  const addedTuples = nextSessions.filter((s) => !prevKeys.has(sessionKey(s)));
  for (const bucket of dataset.store.deviceBuckets) {
    if (removedKeys.size > 0) {
      bucket.sessions = bucket.sessions.filter((s) => !removedKeys.has(sessionKey(s)));
    }
    if (bucket.deviceId === dataset.store.ownDeviceId) {
      for (const tuple of addedTuples) insertSessionSorted(bucket.sessions, tuple);
    }
  }
}

function currentSnapshot(): HostSnapshot {
  const currentDataHash = computeStoreBackupHash(dataset.store);
  const currentSessionCount = dataset.store.sessions.length;
  const currentNoteCount = Object.keys(dataset.store.taskNotes || {}).length;
  const currentHabitCount = Object.keys(dataset.store.habits || {}).length;
  const last = demoLastBackupReceipt;
  const hasChanges = !last || last.dataHash !== currentDataHash;
  const daysSince = last ? Math.max(0, Math.floor((Date.now() - last.exportedAtMs) / 86_400_000)) : null;
  const reminderDays = demoPowerPrefs.backupReminderDays ?? 30;
  return {
    config: dataset.config,
    prefs: dataset.prefs,
    powerPrefs: demoPowerPrefs,
    registeredHooks: { ...demoRegisteredHooks },
    dayContext: { todayStr, startOfNextDayDiffMs: 0 },
    store: dataset.store,
    backupStatus: {
      lastReceipt: last,
      history: demoBackupHistory,
      currentDataHash,
      currentSessionCount,
      currentNoteCount,
      currentHabitCount,
      deltaSessions: last ? currentSessionCount - last.sessionCount : currentSessionCount,
      deltaNotes: last ? currentNoteCount - last.noteCount : currentNoteCount,
      deltaHabits: last ? currentHabitCount - last.habitCount : currentHabitCount,
      hasChangesSinceBackup: hasChanges,
      daysSinceLastBackup: daysSince,
      reminderDays,
      isOverdue: reminderDays > 0 && hasChanges && (daysSince === null || daysSince >= reminderDays),
      lastAutoBackupMonth: null,
    },
  };
}

PluginAPI.registerHeaderButton({
  label: 'TimeQuantum (Demo)',
  icon: 'insights',
  onClick: () => {
    if (!snackShown) {
      snackShown = true;
      PluginAPI.showSnack({
        msg: 'Demo mode active — sample 1-year dataset, nothing is saved to Super Productivity.',
        type: 'INFO',
        ico: 'science',
      });
    }
    PluginAPI.showIndexHtmlAsView();
  },
});

if (typeof PluginAPI.onMessage === 'function') {
  PluginAPI.onMessage(async (rawMsg: unknown) => {
    const msg = rawMsg as HostMessage | null;
    if (!msg || typeof msg !== 'object' || typeof msg.type !== 'string') {
      return { ok: false, error: 'Invalid message' };
    }

    switch (msg.type) {
      case 'getDemoSpData':
        return dataset.spData;

      case 'getSnapshot':
        return currentSnapshot();

      case 'savePrefs':
        dataset.prefs = normalizePrefs(msg.prefs);
        return { ok: true, prefs: dataset.prefs };

      case 'saveDevicePowerPrefs':
        demoPowerPrefs = normalizeDevicePowerPrefs(msg.powerPrefs, isMobile);
        return { ok: true, snapshot: currentSnapshot() };

      case 'exportBackup':
        return buildBackupPayload(dataset.store, Date.now(), dataset.prefs, msg.options, dataset.store.ownDeviceId, 0);

      case 'recordLocalBackup':
        demoBackupHistory = [msg.receipt, ...demoBackupHistory].slice(0, 5);
        if (msg.receipt.scope === 'full') demoLastBackupReceipt = msg.receipt;
        return { ok: true, snapshot: currentSnapshot() };

      case 'verifyBackup':
        return {
          ok: true,
          preview: summarizeBackupPreview(msg.payload, dataset.store.sessions, 0),
          integrity: verifyBackupIntegrity(msg.payload),
        };

      case 'importBackup':
        return { ok: true, addedSessions: 0, snapshot: currentSnapshot() };

      case 'pruneNow':
        return { ok: true, rolledUp: 0, snapshot: currentSnapshot() };

      case 'deleteHabit': {
        const target = toHabitTarget();
        deleteHabitFromBlob(target, msg.habitId);
        dataset.store.deletedHabitIds = target.deletedHabitIds || [];
        return { ok: true, snapshot: currentSnapshot() };
      }

      case 'restoreHabit': {
        const target = toHabitTarget();
        restoreHabitInBlob(target, msg.habitId);
        if (!dataset.store.habits[msg.habitId] && initialDemoHabits[msg.habitId]) {
          dataset.store.habits[msg.habitId] = {
            ...initialDemoHabits[msg.habitId],
            countOnDay: { ...initialDemoHabits[msg.habitId].countOnDay },
          };
        }
        dataset.store.deletedHabitIds = target.deletedHabitIds || [];
        return { ok: true, snapshot: currentSnapshot() };
      }

      case 'deleteDisabledHabits': {
        const target = toHabitTarget();
        const removed = deleteDisabledHabitsFromBlob(target);
        dataset.store.deletedHabitIds = target.deletedHabitIds || [];
        return { ok: true, removed, snapshot: currentSnapshot() };
      }

      case 'upsertSession': {
        const prevKeys = new Set(dataset.store.sessions.map(sessionKey));
        const target = toSessionTarget();
        upsertManualSession(target, {
          originalKey: msg.originalKey,
          startSec: msg.startSec,
          durationSec: msg.durationSec,
          taskId: msg.taskId,
          title: msg.title,
          projectId: msg.projectId,
          projectTitle: msg.projectTitle,
          kind: msg.kind,
        });
        dataset.store.sessions = target.sessions;
        dataset.store.deletedSessionKeys = target.deletedSessionKeys || [];
        syncDemoDeviceBucketsAfterMutation(prevKeys, target.sessions);
        if (msg.taskId && typeof msg.note === 'string') {
          if (msg.note.length > 0) dataset.store.taskNotes[msg.taskId] = msg.note;
          else delete dataset.store.taskNotes[msg.taskId];
        }
        return { ok: true, snapshot: currentSnapshot() };
      }

      case 'deleteSession': {
        const prevKeys = new Set(dataset.store.sessions.map(sessionKey));
        const target = toSessionTarget();
        deleteSessionFromBlob(target, msg.key);
        dataset.store.sessions = target.sessions;
        dataset.store.deletedSessionKeys = target.deletedSessionKeys || [];
        syncDemoDeviceBucketsAfterMutation(prevKeys, target.sessions);
        return { ok: true, snapshot: currentSnapshot() };
      }

      case 'splitSession': {
        const prevKeys = new Set(dataset.store.sessions.map(sessionKey));
        const target = toSessionTarget();
        const ok = splitSessionInBlob(target, msg.key, msg.splitAtSec, msg.gapSec ?? 0, undefined, {
          taskTitles: dataset.store.taskTitles,
          projectTitles: dataset.store.projectTitles,
        });
        dataset.store.sessions = target.sessions;
        dataset.store.deletedSessionKeys = target.deletedSessionKeys || [];
        if (ok) syncDemoDeviceBucketsAfterMutation(prevKeys, target.sessions);
        return { ok, snapshot: currentSnapshot() };
      }

      case 'mergeSessions': {
        const prevKeys = new Set(dataset.store.sessions.map(sessionKey));
        const target = toSessionTarget();
        const ok = mergeSessionsInBlob(target, msg.keyA, msg.keyB, undefined, {
          taskTitles: dataset.store.taskTitles,
          projectTitles: dataset.store.projectTitles,
        });
        dataset.store.sessions = target.sessions;
        dataset.store.deletedSessionKeys = target.deletedSessionKeys || [];
        if (ok) syncDemoDeviceBucketsAfterMutation(prevKeys, target.sessions);
        return { ok, snapshot: currentSnapshot() };
      }

      case 'editHabit': {
        applyHabitEditToBlob(
          { habits: dataset.store.habits, updatedAt: Date.now() },
          { habitId: msg.habitId, title: msg.title, dayKey: msg.dayKey, value: msg.value },
        );
        return { ok: true, snapshot: currentSnapshot() };
      }

      case 'setDeviceLabel': {
        const trimmed = typeof msg.label === 'string' ? msg.label.trim().slice(0, 32) : '';
        dataset.store.ownDeviceLabel = trimmed;
        const bucket = dataset.store.deviceBuckets.find((b) => b.deviceId === dataset.store.ownDeviceId);
        if (bucket) bucket.label = trimmed || bucket.deviceId.slice(0, 8);
        return { ok: true, snapshot: currentSnapshot() };
      }

      case 'estimateNotesStorage': {
        const report = estimateNotesStorage(
          dataset.store.taskNotes,
          dataset.store.sessions,
          dataset.store.notesStorage || { recentBytes: 0, archiveBytes: 0, archiveCompressed: false, lastRollupDay: todayStr },
          Math.floor(Date.now() / 1000),
        );
        return { ok: true, report };
      }

      case 'applyNotesCompression': {
        dataset.prefs = normalizePrefs({
          ...dataset.prefs,
          notesCompressionMode: msg.mode,
          notesCompressionDays: msg.days,
        });
        return { ok: true, snapshot: currentSnapshot() };
      }

      default:
        return { ok: false, error: 'Unknown message type' };
    }
  });
}

if (typeof PluginAPI.onReady === 'function') {
  PluginAPI.onReady(() => {
    PluginAPI.log?.info?.('[TimeQuantum Demo] Ready (in-memory 1-year sample dataset)');
  });
}
