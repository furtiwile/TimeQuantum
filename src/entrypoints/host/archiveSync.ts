import {
  archiveKey,
  compressYearlyArchive,
  extractExpiredToYearlyArchives,
  mergeYearlyArchive,
  parseYearlyArchive,
} from '../../application/storage/yearlyArchive';
import { applyRetentionRollup } from '../../application/storage/retentionService';
import { HostRuntime, invalidateMergedStore, runSelfPersist } from './hostState';

/**
 * Moves expired sessions and telemetry into compressed `ti:archive:<deviceId>:<YYYY>` keys,
 * then updates `MonthlySummary` and prunes the hot `ownBlob`.
 */
export async function archiveExpiredOwnData(rt: HostRuntime, nowMs: number): Promise<number> {
  if (!rt.deviceId) return 0;
  // Snapshot telemetry collections so a failed archive write restores them without data loss
  const prevCompletions = rt.ownBlob.completions ? [...rt.ownBlob.completions] : undefined;
  const prevReschedules = rt.ownBlob.reschedules ? [...rt.ownBlob.reschedules] : undefined;
  const prevRecurringEvents = rt.ownBlob.recurringEvents ? [...rt.ownBlob.recurringEvents] : undefined;
  const prevDailyGoals = rt.ownBlob.dailyGoals ? { ...rt.ownBlob.dailyGoals } : undefined;
  const prevPlanSnapshots = rt.ownBlob.planSnapshots ? { ...rt.ownBlob.planSnapshots } : undefined;

  const expiredByYear = extractExpiredToYearlyArchives(
    rt.ownBlob,
    rt.config,
    nowMs,
    rt.dayContext.startOfNextDayDiffMs,
  );
  let archivedSessions = 0;
  let persistFailed = false;

  for (const [year, deltaArchive] of expiredByYear.entries()) {
    const key = archiveKey(rt.deviceId, year);
    const existingRaw = await rt.api.loadSyncedData(key).catch(() => null);
    const existing = parseYearlyArchive(existingRaw, rt.deviceId, year);
    const merged = mergeYearlyArchive(existing, deltaArchive);
    const payload = compressYearlyArchive(merged);
    let yearFailed = false;
    rt.saveQueue = rt.saveQueue
      .then(() => runSelfPersist(rt, () => rt.api.persistDataSynced(payload, key)))
      .catch((err) => {
        yearFailed = true;
        rt.logger.warn(`yearly archive persist failed (${year}):`, err);
      });
    await rt.saveQueue;
    if (yearFailed) {
      persistFailed = true;
    } else {
      archivedSessions += deltaArchive.sessions.length;
    }
  }

  if (persistFailed) {
    rt.ownBlob.completions = prevCompletions;
    rt.ownBlob.reschedules = prevReschedules;
    rt.ownBlob.recurringEvents = prevRecurringEvents;
    rt.ownBlob.dailyGoals = prevDailyGoals;
    rt.ownBlob.planSnapshots = prevPlanSnapshots;
  }

  // Only roll up and drop expired hot sessions after all yearly archives persist safely
  const rolledUp = persistFailed
    ? 0
    : applyRetentionRollup(rt.ownBlob, rt.config, nowMs, rt.dayContext.startOfNextDayDiffMs);
  if (expiredByYear.size > 0 || rolledUp > 0) {
    invalidateMergedStore(rt);
  }
  return Math.max(archivedSessions, rolledUp);
}
