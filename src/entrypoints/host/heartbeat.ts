import { STORAGE_KEYS } from '../../domain/types';
import { touchHeartbeat } from '../../application/tracking/sessionLogger';
import { readLocalMeta, writeLocalMeta } from '../../infrastructure/syncedStorage';
import { enqueuePersistOwnBlob, HostRuntime } from './hostState';

export function detectMobileRuntime(): boolean {
  if (typeof window === 'undefined') return false;
  return Boolean(window.matchMedia?.('(pointer: coarse)').matches || window.innerWidth <= 720);
}

export async function persistLocalCheckpoint(rt: HostRuntime): Promise<void> {
  if (!rt.ownBlob.activeSession) {
    await writeLocalMeta(rt.api, STORAGE_KEYS.ACTIVE_CHECKPOINT_KEY, '');
    return;
  }
  await writeLocalMeta(rt.api, STORAGE_KEYS.ACTIVE_CHECKPOINT_KEY, JSON.stringify(rt.ownBlob.activeSession));
}

export function stopHeartbeatTimer(rt: HostRuntime): void {
  if (rt.heartbeatTimer !== null) {
    clearInterval(rt.heartbeatTimer);
    rt.heartbeatTimer = null;
    rt.activeHeartbeatIntervalMs = 0;
  }
}

export function syncHeartbeatTimer(rt: HostRuntime): void {
  const intervalMs = rt.powerPrefs.heartbeatMinutes * 60 * 1000;
  const shouldRun = rt.initialized && Boolean(rt.ownBlob.activeSession) && intervalMs > 0;
  if (rt.heartbeatTimer !== null && (!shouldRun || rt.activeHeartbeatIntervalMs !== intervalMs)) {
    stopHeartbeatTimer(rt);
  }
  if (!rt.ownBlob.activeSession && rt.initialized && rt.powerPrefs.localOnlyHeartbeat) {
    void writeLocalMeta(rt.api, STORAGE_KEYS.ACTIVE_CHECKPOINT_KEY, '');
  }
  if (shouldRun && rt.heartbeatTimer === null) {
    rt.activeHeartbeatIntervalMs = intervalMs;
    rt.heartbeatTimer = setInterval(() => {
      if (touchHeartbeat(rt.ownBlob, Date.now())) {
        if (rt.powerPrefs.localOnlyHeartbeat) {
          void persistLocalCheckpoint(rt);
        } else {
          void enqueuePersistOwnBlob(rt);
        }
      } else {
        syncHeartbeatTimer(rt);
      }
    }, intervalMs);
  }
}

export async function applyLocalCheckpointIfNewer(rt: HostRuntime): Promise<void> {
  if (!rt.ownBlob.activeSession) return;
  const rawCheckpoint = await readLocalMeta(rt.api, STORAGE_KEYS.ACTIVE_CHECKPOINT_KEY);
  if (!rawCheckpoint) return;
  try {
    const cp = JSON.parse(rawCheckpoint) as { taskId?: string; lastHeartbeatMs?: number };
    if (
      cp.taskId === rt.ownBlob.activeSession.taskId &&
      typeof cp.lastHeartbeatMs === 'number' &&
      cp.lastHeartbeatMs > rt.ownBlob.activeSession.lastHeartbeatMs
    ) {
      rt.ownBlob.activeSession.lastHeartbeatMs = cp.lastHeartbeatMs;
    }
  } catch {
    // Ignore malformed local checkpoint
  }
}
