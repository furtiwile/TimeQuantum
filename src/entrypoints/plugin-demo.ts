import type { PluginAPI as PluginAPIType } from '@super-productivity/plugin-api';
import type { DevicePowerPrefs, HostMessage, HostSnapshot } from '../domain/types';
import { createPowerPreset, normalizeDevicePowerPrefs, normalizePrefs, sessionKey } from '../domain/config';
import { formatDayKey } from '../domain/time';
import { buildBackupPayload } from '../application/storage/backupService';
import { deleteDisabledHabitsFromBlob, deleteHabitFromBlob, restoreHabitInBlob } from '../application/storage/habitStore';
import { buildDemoDataset } from '../application/demo/demoData';
import { estimateNotesStorage } from '../application/storage/compression';
import { mergeSessionsInBlob, splitSessionInBlob } from '../application/tracking/sessionEditor';

declare const PluginAPI: PluginAPIType;

function detectMobileRuntime(): boolean {
  if (typeof window === 'undefined') return false;
  return Boolean(window.matchMedia?.('(pointer: coarse)').matches || window.innerWidth <= 720);
}

const todayStr = formatDayKey(Date.now(), 0);
const dataset = buildDemoDataset(todayStr);
let demoPowerPrefs: DevicePowerPrefs = createPowerPreset(detectMobileRuntime() ? 'balanced' : 'full', detectMobileRuntime());
const demoRegisteredHooks = { actionHook: true, taskEventHooks: true };
let snackShown = false;

function currentSnapshot(): HostSnapshot {
  return {
    config: dataset.config,
    prefs: dataset.prefs,
    powerPrefs: demoPowerPrefs,
    registeredHooks: { ...demoRegisteredHooks },
    dayContext: { todayStr, startOfNextDayDiffMs: 0 },
    store: dataset.store,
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

    if ((msg as { type: string }).type === 'getDemoSpData') {
      return dataset.spData;
    }

    switch (msg.type) {
      case 'getSnapshot':
        return currentSnapshot();

      case 'savePrefs':
        dataset.prefs = normalizePrefs(msg.prefs);
        return { ok: true, prefs: dataset.prefs };

      case 'saveDevicePowerPrefs':
        demoPowerPrefs = normalizeDevicePowerPrefs(msg.powerPrefs, detectMobileRuntime());
        return { ok: true, snapshot: currentSnapshot() };

      case 'exportBackup':
        return buildBackupPayload(dataset.store, Date.now());

      case 'importBackup':
        return { ok: true, addedSessions: 0, snapshot: currentSnapshot() };

      case 'pruneNow':
        return { ok: true, rolledUp: 0, snapshot: currentSnapshot() };

      case 'deleteHabit': {
        const fakeBlob = { habits: dataset.store.habits, deletedHabitIds: dataset.store.deletedHabitIds } as any;
        deleteHabitFromBlob(fakeBlob, msg.habitId);
        dataset.store.deletedHabitIds = fakeBlob.deletedHabitIds;
        return { ok: true, snapshot: currentSnapshot() };
      }

      case 'restoreHabit': {
        const fakeBlob = { habits: dataset.store.habits, deletedHabitIds: dataset.store.deletedHabitIds } as any;
        restoreHabitInBlob(fakeBlob, msg.habitId);
        dataset.store.deletedHabitIds = fakeBlob.deletedHabitIds;
        return { ok: true, snapshot: currentSnapshot() };
      }

      case 'deleteDisabledHabits': {
        const fakeBlob = { habits: dataset.store.habits, deletedHabitIds: dataset.store.deletedHabitIds } as any;
        const removed = deleteDisabledHabitsFromBlob(fakeBlob);
        dataset.store.deletedHabitIds = fakeBlob.deletedHabitIds;
        return { ok: true, removed, snapshot: currentSnapshot() };
      }

      case 'upsertSession': {
        if (msg.originalKey) {
          dataset.store.sessions = dataset.store.sessions.filter((s) => sessionKey(s) !== msg.originalKey);
        }
        dataset.store.sessions.push([msg.startSec, msg.durationSec, msg.taskId, msg.projectId, msg.kind]);
        if (msg.taskId && msg.title) dataset.store.taskTitles[msg.taskId] = msg.title;
        if (msg.projectId && msg.projectTitle) dataset.store.projectTitles[msg.projectId] = msg.projectTitle;
        if (msg.taskId && typeof msg.note === 'string') {
          if (msg.note.length > 0) dataset.store.taskNotes[msg.taskId] = msg.note;
          else delete dataset.store.taskNotes[msg.taskId];
        }
        return { ok: true, snapshot: currentSnapshot() };
      }

      case 'deleteSession': {
        dataset.store.sessions = dataset.store.sessions.filter((s) => sessionKey(s) !== msg.key);
        return { ok: true, snapshot: currentSnapshot() };
      }

      case 'splitSession': {
        const fakeBlob = {
          sessions: dataset.store.sessions,
          taskTitles: dataset.store.taskTitles,
          projectTitles: dataset.store.projectTitles,
          deletedSessionKeys: dataset.store.deletedSessionKeys,
        } as any;
        const ok = splitSessionInBlob(fakeBlob, msg.key, msg.splitAtSec, msg.gapSec ?? 0);
        dataset.store.sessions = fakeBlob.sessions;
        return { ok, snapshot: currentSnapshot() };
      }

      case 'mergeSessions': {
        const fakeBlob = {
          sessions: dataset.store.sessions,
          taskTitles: dataset.store.taskTitles,
          projectTitles: dataset.store.projectTitles,
          deletedSessionKeys: dataset.store.deletedSessionKeys,
        } as any;
        const ok = mergeSessionsInBlob(fakeBlob, msg.keyA, msg.keyB);
        dataset.store.sessions = fakeBlob.sessions;
        return { ok, snapshot: currentSnapshot() };
      }

      case 'editHabit': {
        const h = dataset.store.habits[msg.habitId];
        if (h) {
          if (msg.title) h.title = msg.title;
          h.countOnDay[msg.dayKey] = msg.value;
        }
        return { ok: true, snapshot: currentSnapshot() };
      }

      case 'setDeviceLabel': {
        const trimmed = typeof msg.label === 'string' ? msg.label.trim().slice(0, 32) : '';
        dataset.store.ownDeviceLabel = trimmed;
        const bucket = dataset.store.deviceBuckets.find((b) => b.deviceId === dataset.store.ownDeviceId);
        if (bucket) bucket.label = trimmed || bucket.deviceId;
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
