import type { PluginAPI as PluginAPIType } from '@super-productivity/plugin-api';
import { HostMessage, STORAGE_KEYS } from '../../domain/types';
import { normalizeDevicePowerPrefs, normalizePrefs } from '../../domain/config';
import { archiveExpiredOwnData } from './archiveSync';
import { buildBackupPayload, mergeBackupIntoBlob } from '../../application/storage/backupService';
import { deleteDisabledHabitsFromBlob, deleteHabitFromBlob, restoreHabitInBlob } from '../../application/storage/habitStore';
import { estimateNotesStorage, mergeTaskNotes } from '../../application/storage/compression';
import {
  applyHabitEditToBlob,
  deleteSessionFromBlob,
  mergeSessionsInBlob,
  splitSessionInBlob,
  upsertManualSession,
} from '../../application/tracking/sessionEditor';
import { writeLocalMeta } from '../../infrastructure/syncedStorage';
import { detectMobileRuntime } from './deviceEnv';
import { syncHeartbeatTimer } from './heartbeat';
import { registerActionHookIfNeeded, registerTaskEventHooksIfNeeded } from './hooks';
import {
  combinedOwnNotes,
  currentNotesStorageInfo,
  enqueuePersistOwnBlob,
  HostRuntime,
  invalidateMergedStore,
  runSelfPersist,
} from './hostState';
import { buildHostSnapshot, syncHabitsSnapshot } from './maintenance';
import { enqueuePersistArchiveNotes, enqueuePersistRecentNotes, ensureNotesLoaded, runNotesRollup } from './notesSync';

export function registerMessageRouter(rt: HostRuntime): void {
  if (typeof rt.api.onMessage !== 'function') return;

  rt.api.onMessage(async (rawMsg: unknown) => {
    if (rt.initPromise) await rt.initPromise;
    const msg = rawMsg as HostMessage | null;
    if (!msg || typeof msg !== 'object' || typeof msg.type !== 'string') {
      return { ok: false, error: 'Invalid message' };
    }

    switch (msg.type) {
      case 'getSnapshot':
        return buildHostSnapshot(
          rt,
          Boolean(msg.isBackground),
          msg.includeAllArchives ? 'all' : msg.includeArchiveYears || [],
        );

      case 'savePrefs':
        rt.prefs = normalizePrefs(msg.prefs);
        await runSelfPersist(rt, () => rt.api.persistDataSynced(JSON.stringify(rt.prefs), STORAGE_KEYS.PREFS_KEY));
        return { ok: true, prefs: rt.prefs };

      case 'saveDevicePowerPrefs': {
        rt.powerPrefs = normalizeDevicePowerPrefs(msg.powerPrefs, detectMobileRuntime());
        await writeLocalMeta(rt.api, STORAGE_KEYS.DEVICE_POWER_PREFS_KEY, JSON.stringify(rt.powerPrefs));
        registerActionHookIfNeeded(rt);
        registerTaskEventHooksIfNeeded(rt);
        syncHeartbeatTimer(rt);
        invalidateMergedStore(rt);
        return { ok: true, snapshot: await buildHostSnapshot(rt, true) };
      }

      case 'exportBackup': {
        const snap = await buildHostSnapshot(rt, false, 'all');
        return buildBackupPayload(snap.store, Date.now(), rt.prefs);
      }

      case 'importBackup': {
        const result = mergeBackupIntoBlob(rt.ownBlob, msg.payload);
        await archiveExpiredOwnData(rt, Date.now());
        let notesChanged = false;
        if (msg.payload.taskNotes) {
          await ensureNotesLoaded(rt);
          const merged = mergeTaskNotes(combinedOwnNotes(rt), msg.payload.taskNotes);
          if (merged.changed) {
            rt.ownRecentNotes = merged.merged;
            rt.ownArchiveNotes = {};
            notesChanged = true;
          }
        }
        if (msg.restorePrefs && msg.payload.prefs) {
          rt.prefs = normalizePrefs(msg.payload.prefs);
          await runSelfPersist(rt, () => rt.api.persistDataSynced(JSON.stringify(rt.prefs), STORAGE_KEYS.PREFS_KEY));
        }
        await enqueuePersistOwnBlob(rt, true);
        if (notesChanged) await runNotesRollup(rt, true);
        return { ok: true, addedSessions: result.addedSessions, snapshot: await buildHostSnapshot(rt) };
      }

      case 'pruneNow': {
        const rolledUp = await archiveExpiredOwnData(rt, Date.now());
        if (rolledUp > 0) await enqueuePersistOwnBlob(rt, true);
        await runNotesRollup(rt, true);
        return { ok: true, rolledUp, snapshot: await buildHostSnapshot(rt) };
      }

      case 'deleteHabit': {
        deleteHabitFromBlob(rt.ownBlob, msg.habitId);
        await enqueuePersistOwnBlob(rt, true);
        return { ok: true, snapshot: await buildHostSnapshot(rt, true) };
      }

      case 'restoreHabit': {
        restoreHabitInBlob(rt.ownBlob, msg.habitId);
        await syncHabitsSnapshot(rt);
        await enqueuePersistOwnBlob(rt, true);
        return { ok: true, snapshot: await buildHostSnapshot(rt) };
      }

      case 'deleteDisabledHabits': {
        const removed = deleteDisabledHabitsFromBlob(rt.ownBlob);
        if (removed > 0) await enqueuePersistOwnBlob(rt, true);
        return { ok: true, removed, snapshot: await buildHostSnapshot(rt, true) };
      }

      case 'upsertSession': {
        upsertManualSession(rt.ownBlob, {
          originalKey: msg.originalKey,
          startSec: msg.startSec,
          durationSec: msg.durationSec,
          taskId: msg.taskId,
          title: msg.title,
          projectId: msg.projectId,
          projectTitle: msg.projectTitle,
          kind: msg.kind,
        });
        await enqueuePersistOwnBlob(rt, true);
        if (msg.taskId && typeof msg.note === 'string') {
          await ensureNotesLoaded(rt);
          if (msg.note.length > 0) {
            rt.ownRecentNotes[msg.taskId] = msg.note;
            await enqueuePersistRecentNotes(rt);
          } else {
            delete rt.ownRecentNotes[msg.taskId];
            if (msg.taskId in rt.ownArchiveNotes) {
              delete rt.ownArchiveNotes[msg.taskId];
              await enqueuePersistArchiveNotes(rt);
            }
            await enqueuePersistRecentNotes(rt);
          }
        }
        return { ok: true, snapshot: await buildHostSnapshot(rt, true) };
      }

      case 'deleteSession': {
        deleteSessionFromBlob(rt.ownBlob, msg.key);
        await enqueuePersistOwnBlob(rt, true);
        return { ok: true, snapshot: await buildHostSnapshot(rt, true) };
      }

      case 'splitSession': {
        const mergedSessions = rt.cachedMergedStore?.sessions ?? (await buildHostSnapshot(rt, true)).store.sessions;
        const ok = splitSessionInBlob(rt.ownBlob, msg.key, msg.splitAtSec, msg.gapSec ?? 0, mergedSessions);
        if (ok) await enqueuePersistOwnBlob(rt, true);
        return { ok, snapshot: await buildHostSnapshot(rt, true) };
      }

      case 'mergeSessions': {
        const mergedSessions = rt.cachedMergedStore?.sessions ?? (await buildHostSnapshot(rt, true)).store.sessions;
        const ok = mergeSessionsInBlob(rt.ownBlob, msg.keyA, msg.keyB, mergedSessions);
        if (ok) await enqueuePersistOwnBlob(rt, true);
        return { ok, snapshot: await buildHostSnapshot(rt, true) };
      }

      case 'editHabit': {
        applyHabitEditToBlob(rt.ownBlob, {
          habitId: msg.habitId,
          title: msg.title,
          dayKey: msg.dayKey,
          value: msg.value,
        });
        await enqueuePersistOwnBlob(rt, true);
        const extApi = rt.api as PluginAPIType & {
          setSimpleCounterDate?: (id: string, date: string, value: number) => Promise<void>;
          updateSimpleCounter?: (id: string, updates: { title?: string }) => Promise<void>;
        };
        if (typeof extApi.setSimpleCounterDate === 'function') {
          try {
            await extApi.setSimpleCounterDate(msg.habitId, msg.dayKey, msg.value);
          } catch (err) {
            rt.logger.warn('setSimpleCounterDate failed:', err);
          }
        } else if (msg.dayKey === rt.dayContext.todayStr && typeof rt.api.setCounter === 'function') {
          try {
            await rt.api.setCounter(msg.habitId, msg.value);
          } catch (err) {
            rt.logger.warn('setCounter failed:', err);
          }
        }
        if (msg.title && typeof extApi.updateSimpleCounter === 'function') {
          try {
            await extApi.updateSimpleCounter(msg.habitId, { title: msg.title });
          } catch (err) {
            rt.logger.warn('updateSimpleCounter failed:', err);
          }
        }
        return { ok: true, snapshot: await buildHostSnapshot(rt, true) };
      }

      case 'estimateNotesStorage': {
        await ensureNotesLoaded(rt);
        const report = estimateNotesStorage(
          combinedOwnNotes(rt),
          rt.ownBlob.sessions,
          currentNotesStorageInfo(rt),
          Math.floor(Date.now() / 1000),
        );
        return { ok: true, report };
      }

      case 'applyNotesCompression': {
        await ensureNotesLoaded(rt);
        rt.prefs = normalizePrefs({
          ...rt.prefs,
          notesCompressionMode: msg.mode,
          notesCompressionDays: msg.days,
        });
        await runSelfPersist(rt, () => rt.api.persistDataSynced(JSON.stringify(rt.prefs), STORAGE_KEYS.PREFS_KEY));
        await runNotesRollup(rt, true);
        return { ok: true, snapshot: await buildHostSnapshot(rt) };
      }

      case 'setDeviceLabel': {
        rt.ownBlob.deviceLabel = typeof msg.label === 'string' ? msg.label.trim().slice(0, 32) : '';
        rt.ownBlob.updatedAt = Date.now();
        await enqueuePersistOwnBlob(rt, true);
        return { ok: true, snapshot: await buildHostSnapshot(rt, true) };
      }

      case 'getDemoSpData':
        return { ok: false, error: 'Demo data unavailable outside demo mode' };

      default:
        return { ok: false, error: 'Unknown message type' };
    }
  });
}
