import type { PluginAPI as PluginAPIType } from '@super-productivity/plugin-api';
import { STORAGE_KEYS } from '../domain/types';
import { createPowerPreset, normalizeDevicePowerPrefs, parseDeviceBlob } from '../domain/config';
import { recoverOrphanedSession } from '../application/tracking/sessionLogger';
import { getOrCreateDeviceId, readLocalMeta, writeLocalMeta } from '../infrastructure/syncedStorage';
import { createPluginLogger } from '../infrastructure/pluginLogger';
import {
  createHostRuntime,
  enqueuePersistOwnBlob,
  ownBlobKey,
  refreshConfig,
  refreshDayContext,
  refreshPrefs,
  refreshProjectTitles,
  seedKnownTaskDueDays,
} from './host/hostState';
import { detectMobileRuntime } from './host/deviceEnv';
import { applyLocalCheckpointIfNewer, syncHeartbeatTimer } from './host/heartbeat';
import { registerActionHookIfNeeded, registerCoreHooks, registerTaskEventHooksIfNeeded } from './host/hooks';
import { runMaintenance } from './host/maintenance';
import { registerMessageRouter } from './host/messageRouter';

declare const PluginAPI: PluginAPIType;

const logger = createPluginLogger('TimeQuantum', PluginAPI.log?.warn?.bind(PluginAPI.log));
const rt = createHostRuntime(PluginAPI, logger);

let resolveReady: (() => void) | null = null;
rt.initPromise = new Promise<void>((resolve) => {
  resolveReady = resolve;
});

PluginAPI.registerHeaderButton({
  label: 'TimeQuantum',
  icon: 'insights',
  onClick: () => PluginAPI.showIndexHtmlAsView(),
});

registerCoreHooks(rt);
registerMessageRouter(rt);

async function init(): Promise<void> {
  const isMobile = detectMobileRuntime();
  const [rawPowerPrefs, storedMaintDay] = await Promise.all([
    readLocalMeta(PluginAPI, STORAGE_KEYS.DEVICE_POWER_PREFS_KEY),
    readLocalMeta(PluginAPI, STORAGE_KEYS.LAST_MAINT_DAY_KEY),
  ]);
  if (rawPowerPrefs) {
    try {
      rt.powerPrefs = normalizeDevicePowerPrefs(JSON.parse(rawPowerPrefs), isMobile);
    } catch {
      rt.powerPrefs = createPowerPreset(isMobile ? 'balanced' : 'full', isMobile);
    }
  } else {
    rt.powerPrefs = createPowerPreset(isMobile ? 'balanced' : 'full', isMobile);
  }
  rt.lastMaintDay = storedMaintDay;

  await Promise.all([refreshConfig(rt), refreshDayContext(rt), refreshProjectTitles(rt), refreshPrefs(rt)]);
  rt.deviceId = await getOrCreateDeviceId(PluginAPI);
  const rawOwnBlob = await PluginAPI.loadSyncedData(ownBlobKey(rt));
  rt.ownBlob = parseDeviceBlob(rawOwnBlob, rt.deviceId);
  rt.lastPersistedBlobStr = rawOwnBlob || '';

  let needsSave = false;
  if (rt.ownBlob.activeSession) {
    await applyLocalCheckpointIfNewer(rt);
    const [tasks, archived] = await Promise.all([
      PluginAPI.getTasks().catch(() => []),
      PluginAPI.getArchivedTasks().catch(() => []),
    ]);
    seedKnownTaskDueDays(rt, tasks);
    const byId = Object.fromEntries([...archived, ...tasks].map((t) => [t.id, t]));
    if (recoverOrphanedSession(rt.ownBlob, byId, rt.config)) {
      needsSave = true;
      if (rt.hasLocalCheckpoint) {
        rt.hasLocalCheckpoint = false;
        await writeLocalMeta(PluginAPI, STORAGE_KEYS.ACTIVE_CHECKPOINT_KEY, '');
      }
    }
  } else if (rt.powerPrefs.enableActionHook || rt.powerPrefs.enableTaskEventHooks) {
    const tasks = await PluginAPI.getTasks().catch(() => []);
    seedKnownTaskDueDays(rt, tasks);
  }

  registerActionHookIfNeeded(rt);
  registerTaskEventHooksIfNeeded(rt);
  rt.initialized = true;
  if (needsSave) await enqueuePersistOwnBlob(rt);
  syncHeartbeatTimer(rt);

  if (!rt.powerPrefs.deferMaintenanceToUiOpen && rt.lastMaintDay !== rt.dayContext.todayStr) {
    await runMaintenance(rt, false);
  }
}

const startInit = () =>
  init()
    .catch((err) => logger.warn('init failed:', err))
    .finally(() => {
      resolveReady?.();
      resolveReady = null;
    });

if (typeof PluginAPI.onReady === 'function') {
  PluginAPI.onReady(startInit);
} else {
  void startInit();
}
