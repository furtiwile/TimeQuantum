import { SESSION_IDX, SessionTuple, YearlyArchiveBlob } from '../../domain/types';
import { sessionKey } from '../../domain/config';
import { formatMonthKey, subtractMonths } from '../../domain/time';
import {
  archiveKey,
  compressYearlyArchive,
  extractExpiredToYearlyArchives,
  mergeYearlyArchive,
  parseYearlyArchive,
} from '../../application/storage/yearlyArchive';
import {
  computeMonthlySummaryForSessions,
  monthCutoffUpperBoundSec,
  pruneTitleCaches,
} from '../../application/storage/retentionService';
import { combinedOwnNotes, HostRuntime, invalidateMergedStore, runSelfPersist } from './hostState';

function applyAuthoritativeYearSummaries(
  rt: HostRuntime,
  year: string,
  merged: YearlyArchiveBlob,
): void {
  const diffMs = rt.dayContext.startOfNextDayDiffMs;
  const deletedSet = new Set(rt.ownBlob.deletedSessionKeys || []);
  const monthsWithAnyRaw = new Set<string>();
  const liveSessions = merged.sessions.filter((s) => {
    monthsWithAnyRaw.add(formatMonthKey(s[SESSION_IDX.START_SEC] * 1000, diffMs));
    return deletedSet.size === 0 || !deletedSet.has(sessionKey(s));
  });
  const computed = computeMonthlySummaryForSessions(liveSessions, rt.config, diffMs);
  const yearPrefix = `${year}-`;
  const touchedMonths = new Set<string>([...Object.keys(computed), ...monthsWithAnyRaw]);
  for (const month of touchedMonths) {
    if (!month.startsWith(yearPrefix)) continue;
    if (computed[month]) {
      rt.ownBlob.summaries[month] = computed[month];
    } else {
      // Every raw session in this month was deleted by tombstone
      delete rt.ownBlob.summaries[month];
    }
  }
}

/**
 * Recomputes `ownBlob.summaries` for a single archived year from the persisted
 * `YearlyArchiveBlob` filtered by `deletedSessionKeys`.
 */
export async function recomputeArchiveYearSummaries(rt: HostRuntime, year: string): Promise<boolean> {
  if (!rt.deviceId || !/^\d{4}$/.test(year)) return false;
  let updated = false;
  const key = archiveKey(rt.deviceId, year);
  const job = async () => {
    const raw = await rt.api.loadSyncedData(key).catch(() => null);
    if (!raw) return;
    const arch = parseYearlyArchive(raw, rt.deviceId, year);
    applyAuthoritativeYearSummaries(rt, year, arch);
    rt.ownBlob.updatedAt = Date.now();
    updated = true;
    invalidateMergedStore(rt);
  };
  rt.saveQueue = rt.saveQueue.then(job).catch((err) => {
    rt.logger.warn(`archive summary recompute failed (${year}):`, err);
  });
  await rt.saveQueue;
  return updated;
}

/**
 * Moves expired sessions and telemetry into compressed `ti:archive:<deviceId>:<YYYY>` keys,
 * then authoritatively recomputes `MonthlySummary` for each touched year from the merged
 * yearly archive (avoiding double-counting) and prunes expired hot sessions from `ownBlob`.
 */
export async function archiveExpiredOwnData(rt: HostRuntime, nowMs: number): Promise<number> {
  if (!rt.deviceId) return 0;
  // Snapshot telemetry collections so a failed archive write restores them without data loss
  const prevCompletions = rt.ownBlob.completions ? [...rt.ownBlob.completions] : undefined;
  const prevReschedules = rt.ownBlob.reschedules ? [...rt.ownBlob.reschedules] : undefined;
  const prevRecurringEvents = rt.ownBlob.recurringEvents ? [...rt.ownBlob.recurringEvents] : undefined;
  const prevDailyGoals = rt.ownBlob.dailyGoals ? { ...rt.ownBlob.dailyGoals } : undefined;
  const prevPlanSnapshots = rt.ownBlob.planSnapshots ? { ...rt.ownBlob.planSnapshots } : undefined;

  const diffMs = rt.dayContext.startOfNextDayDiffMs;
  const sourceNotes = rt.notesLoaded ? combinedOwnNotes(rt) : undefined;
  const expiredByYear = extractExpiredToYearlyArchives(
    rt.ownBlob,
    rt.config,
    nowMs,
    diffMs,
    sourceNotes,
  );

  if (expiredByYear.size === 0) return 0;

  let archivedSessions = 0;
  let persistFailed = false;
  const succeededYears = new Set<string>();

  for (const [year, deltaArchive] of expiredByYear.entries()) {
    const key = archiveKey(rt.deviceId, year);
    let yearFailed = false;
    rt.saveQueue = rt.saveQueue
      .then(async () => {
        const existingRaw = await rt.api.loadSyncedData(key).catch(() => null);
        const existing = parseYearlyArchive(existingRaw, rt.deviceId, year);
        const merged = mergeYearlyArchive(existing, deltaArchive);
        const payload = compressYearlyArchive(merged);
        await runSelfPersist(rt, () => rt.api.persistDataSynced(payload, key));
        applyAuthoritativeYearSummaries(rt, year, merged);
      })
      .catch((err) => {
        yearFailed = true;
        rt.logger.warn(`yearly archive persist failed (${year}):`, err);
      });
    await rt.saveQueue;
    if (yearFailed) {
      persistFailed = true;
    } else {
      succeededYears.add(year);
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

  // Drop expired hot sessions only for years whose yearly archive persisted safely
  let droppedHot = 0;
  if (succeededYears.size > 0) {
    const cutoffMonth = subtractMonths(formatMonthKey(nowMs, diffMs), rt.config.retentionMonths);
    const cutoffUpperSec = monthCutoffUpperBoundSec(cutoffMonth, diffMs);
    const kept: SessionTuple[] = [];
    for (let i = 0; i < rt.ownBlob.sessions.length; i++) {
      const s = rt.ownBlob.sessions[i];
      const startSec = s[SESSION_IDX.START_SEC];
      if (startSec < cutoffUpperSec) {
        const month = formatMonthKey(startSec * 1000, diffMs);
        if (month < cutoffMonth && succeededYears.has(month.slice(0, 4))) {
          droppedHot += 1;
          continue;
        }
      }
      kept.push(s);
    }
    if (droppedHot > 0) {
      rt.ownBlob.sessions = kept;
      pruneTitleCaches(rt.ownBlob);
    }
    rt.ownBlob.updatedAt = nowMs;
    invalidateMergedStore(rt);
  }
  return Math.max(archivedSessions, droppedHot);
}
