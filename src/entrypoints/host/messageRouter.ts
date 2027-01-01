import type { PluginAPI as PluginAPIType } from '@super-productivity/plugin-api';
import { HostMessage, STORAGE_KEYS } from '../../domain/types';
import { normalizeDevicePowerPrefs, normalizePrefs } from '../../domain/config';
import { formatMonthKey } from '../../domain/time';
import { archiveExpiredOwnData, recomputeArchiveYearSummaries } from './archiveSync';
import {
  buildBackupPayload,
  mergeBackupIntoBlob,
  summarizeBackupPreview,
  verifyBackupIntegrity,
} from '../../application/storage/backupService';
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
  invalidateOwnNotesCache,
  invalidateRemoteStore,
  recordBackupReceipt,
  runSelfPersist,
} from './hostState';
import { buildHostSnapshot, syncHabitsSnapshot } from './maintenance';
import { enqueuePersistArchiveNotes, enqueuePersistRecentNotes, ensureNotesLoaded, runNotesRollup } from './notesSync';

function yearFromSessionKey(key: string | undefined, diffMs: number): string | null {
  if (!key) return null;
  const colon = key.indexOf(':');
  if (colon <= 0) return null;
  const sec = Number(key.slice(0, colon));
  if (!Number.isFinite(sec)) return null;
  return formatMonthKey(sec * 1000, diffMs).slice(0, 4);
}

async function recomputeIfArchivedYears(
  rt: HostRuntime,
  years: Array<string | null>,
): Promise<void> {
  const archiveYears = rt.cachedMergedStore?.archiveInfo?.years;
  if (!archiveYears || archiveYears.length === 0) return;
  const seen = new Set<string>();
  for (const y of years) {
    if (!y || seen.has(y) || !archiveYears.includes(y)) continue;
    seen.add(y);
    await recomputeArchiveYearSummaries(rt, y);
  }
}

export function registerMessageRouter(rt: HostRuntime): void {
  if (typeof rt.api.onMessage !== 'function') return;

  rt.api.onMessage(async (rawMsg: unknown) => {
    if (rt.initPromise) await rt.initPromise;
    const msg = rawMsg as HostMessage | null;
    if (!msg || typeof msg !== 'object' || typeof msg.type !== 'string') {
      return { ok: false, error: 'Invalid message' };
    }

    switch (msg.type) {
      case 'getSnapshot': {
        const requestedYears = msg.includeAllArchives
          ? 'all'
          : msg.includeArchiveYears && msg.includeArchiveYears.length > 0
            ? msg.includeArchiveYears
            : undefined;
        return buildHostSnapshot(rt, Boolean(msg.isBackground), requestedYears);
      }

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
        invalidateRemoteStore(rt);
        return { ok: true, snapshot: await buildHostSnapshot(rt, true) };
      }

      case 'exportBackup': {
        const snap = await buildHostSnapshot(rt, false, 'all');
        return buildBackupPayload(
          snap.store,
          Date.now(),
          rt.prefs,
          msg.options,
          rt.deviceId,
          rt.dayContext.startOfNextDayDiffMs,
        );
      }

      case 'recordLocalBackup': {
        await recordBackupReceipt(rt, msg.receipt);
        return { ok: true, snapshot: await buildHostSnapshot(rt, true) };
      }

      case 'verifyBackup': {
        const snap = await buildHostSnapshot(rt, true, 'all');
        const preview = summarizeBackupPreview(
          msg.payload,
          snap.store.sessions,
          rt.dayContext.startOfNextDayDiffMs,
        );
        const integrity = verifyBackupIntegrity(msg.payload);
        return { ok: true, preview, integrity };
      }

      case 'importBackup': {
        const result = mergeBackupIntoBlob(rt.ownBlob, msg.payload, rt.dayContext.startOfNextDayDiffMs);
        if (rt.powerPrefs.syncNotesOnDevice) await ensureNotesLoaded(rt);
        await archiveExpiredOwnData(rt, Date.now());
        let notesChanged = false;
        if (msg.payload.taskNotes) {
          await ensureNotesLoaded(rt);
          const merged = mergeTaskNotes(combinedOwnNotes(rt), msg.payload.taskNotes);
          if (merged.changed) {
            rt.ownRecentNotes = merged.merged;
            rt.ownArchiveNotes = {};
            invalidateOwnNotesCache(rt);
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
        if (rt.powerPrefs.syncNotesOnDevice) await ensureNotesLoaded(rt);
        const rolledUp = await archiveExpiredOwnData(rt, Date.now());
        if (rolledUp > 0) await enqueuePersistOwnBlob(rt, true);
        if (rt.powerPrefs.syncNotesOnDevice || rt.notesLoaded) {
          await runNotesRollup(rt, true);
        }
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
        const diffMs = rt.dayContext.startOfNextDayDiffMs;
        await recomputeIfArchivedYears(rt, [
          yearFromSessionKey(msg.originalKey, diffMs),
          formatMonthKey(msg.startSec * 1000, diffMs).slice(0, 4),
        ]);
        if (msg.taskId && msg.note !== undefined) {
          await ensureNotesLoaded(rt);
          const nowSec = Math.floor(Date.now() / 1000);
          if (!rt.ownBlob.noteUpdatedAt) rt.ownBlob.noteUpdatedAt = {};
          rt.ownBlob.noteUpdatedAt[msg.taskId] = nowSec;
          rt.ownBlob.updatedAt = Date.now();
          let archiveDirty = false;
          if (msg.taskId in rt.ownArchiveNotes) {
            delete rt.ownArchiveNotes[msg.taskId];
            archiveDirty = true;
          }
          if (msg.note.length > 0) {
            rt.ownRecentNotes[msg.taskId] = msg.note;
          } else {
            delete rt.ownRecentNotes[msg.taskId];
          }
          invalidateOwnNotesCache(rt);
          await enqueuePersistOwnBlob(rt, true);
          if (archiveDirty) await enqueuePersistArchiveNotes(rt);
          await enqueuePersistRecentNotes(rt);
          if (!msg.taskId.startsWith('manual_') && typeof rt.api.updateTask === 'function') {
            try {
              await rt.api.updateTask(msg.taskId, { notes: msg.note });
            } catch (err) {
              rt.logger.warn('updateTask notes failed:', err);
            }
          }
        } else {
          await enqueuePersistOwnBlob(rt, true);
        }
        return { ok: true, snapshot: await buildHostSnapshot(rt, true) };
      }

      case 'deleteSession': {
        deleteSessionFromBlob(rt.ownBlob, msg.key);
        await recomputeIfArchivedYears(rt, [yearFromSessionKey(msg.key, rt.dayContext.startOfNextDayDiffMs)]);
        await enqueuePersistOwnBlob(rt, true);
        return { ok: true, snapshot: await buildHostSnapshot(rt, true) };
      }

      case 'splitSession': {
        const mergedStore = rt.cachedMergedStore ?? (await buildHostSnapshot(rt, true)).store;
        const ok = splitSessionInBlob(rt.ownBlob, msg.key, msg.splitAtSec, msg.gapSec ?? 0, mergedStore.sessions, {
          taskTitles: mergedStore.taskTitles,
          projectTitles: mergedStore.projectTitles,
        });
        if (ok) {
          await recomputeIfArchivedYears(rt, [yearFromSessionKey(msg.key, rt.dayContext.startOfNextDayDiffMs)]);
          await enqueuePersistOwnBlob(rt, true);
        }
        return { ok, snapshot: await buildHostSnapshot(rt, true) };
      }

      case 'mergeSessions': {
        const mergedStore = rt.cachedMergedStore ?? (await buildHostSnapshot(rt, true)).store;
        const ok = mergeSessionsInBlob(rt.ownBlob, msg.keyA, msg.keyB, mergedStore.sessions, {
          taskTitles: mergedStore.taskTitles,
          projectTitles: mergedStore.projectTitles,
        });
        if (ok) {
          const diffMs = rt.dayContext.startOfNextDayDiffMs;
          await recomputeIfArchivedYears(rt, [
            yearFromSessionKey(msg.keyA, diffMs),
            yearFromSessionKey(msg.keyB, diffMs),
          ]);
          await enqueuePersistOwnBlob(rt, true);
        }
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
