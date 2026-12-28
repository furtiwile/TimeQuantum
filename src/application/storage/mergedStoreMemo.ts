import type { DeviceBlob, MergedStoreData } from '../../domain/types';

export interface OwnBlobMemoSnapshot {
  ownBlob: DeviceBlob;
  ownUpdatedAt: number;
  ownSessionsLen: number;
  ownFirstSess: unknown;
  ownLastSess: unknown;
  ownCompLen: number;
  ownReschLen: number;
  ownRecLen: number;
  ownDelSessLen: number;
  ownDelHabLen: number;
  ownSumCount: number;
  ownHabCount: number;
  ownTaskTitlesCount: number;
  ownProjTitlesCount: number;
  ownTaskTagsCount: number;
  ownTaskParentsCount: number;
  ownTagTitlesCount: number;
  ownDailyGoalsCount: number;
  ownRecTitlesCount: number;
  ownPendRecCount: number;
  ownPlanSnapCount: number;
  ownNotesRef: Record<string, string>;
  ownNotesEmpty: boolean;
  ownNotesCount: number;
}

export interface MergedMemoEntry extends OwnBlobMemoSnapshot {
  remoteSig: string;
  archiveYearsKey: string;
  includeNotes: boolean;
  notesSig: string;
  retentionMonths: number;
  soonCutoff: string;
  diffMs: number;
  ownDeviceId: string;
  result: MergedStoreData;
}

function objectKeyCount(obj: Record<string, unknown> | undefined): number {
  return obj ? Object.keys(obj).length : 0;
}

/** Captures shallow structural counters for `ownBlob` and `ownNotes` to catch in-place mutations. */
export function captureOwnBlobSnapshot(
  ownBlob: DeviceBlob,
  ownNotes: Record<string, string>,
): OwnBlobMemoSnapshot {
  const ownSessionsLen = ownBlob.sessions.length;
  const ownNotesCount = Object.keys(ownNotes).length;
  return {
    ownBlob,
    ownUpdatedAt: ownBlob.updatedAt,
    ownSessionsLen,
    ownFirstSess: ownSessionsLen > 0 ? ownBlob.sessions[0] : null,
    ownLastSess: ownSessionsLen > 0 ? ownBlob.sessions[ownSessionsLen - 1] : null,
    ownCompLen: ownBlob.completions?.length ?? 0,
    ownReschLen: ownBlob.reschedules?.length ?? 0,
    ownRecLen: ownBlob.recurringEvents?.length ?? 0,
    ownDelSessLen: ownBlob.deletedSessionKeys?.length ?? 0,
    ownDelHabLen: ownBlob.deletedHabitIds?.length ?? 0,
    ownSumCount: objectKeyCount(ownBlob.summaries),
    ownHabCount: objectKeyCount(ownBlob.habits),
    ownTaskTitlesCount: objectKeyCount(ownBlob.taskTitles),
    ownProjTitlesCount: objectKeyCount(ownBlob.projectTitles),
    ownTaskTagsCount: objectKeyCount(ownBlob.taskTags),
    ownTaskParentsCount: objectKeyCount(ownBlob.taskParents),
    ownTagTitlesCount: objectKeyCount(ownBlob.tagTitles),
    ownDailyGoalsCount: objectKeyCount(ownBlob.dailyGoals),
    ownRecTitlesCount: objectKeyCount(ownBlob.recurringTitles),
    ownPendRecCount: objectKeyCount(ownBlob.pendingRecurring),
    ownPlanSnapCount: objectKeyCount(ownBlob.planSnapshots),
    ownNotesRef: ownNotes,
    ownNotesEmpty: ownNotesCount === 0,
    ownNotesCount,
  };
}

export function matchesMergedMemo(
  memo: MergedMemoEntry | null,
  snap: OwnBlobMemoSnapshot,
  remoteSig: string,
  archiveYearsKey: string,
  includeNotes: boolean,
  notesSig: string,
  ownDeviceId: string,
  retentionMonths: number,
  soonCutoff: string,
  diffMs: number,
): memo is MergedMemoEntry {
  return Boolean(
    memo &&
      memo.remoteSig === remoteSig &&
      memo.archiveYearsKey === archiveYearsKey &&
      memo.includeNotes === includeNotes &&
      memo.notesSig === notesSig &&
      memo.ownDeviceId === ownDeviceId &&
      memo.ownBlob === snap.ownBlob &&
      memo.ownUpdatedAt === snap.ownUpdatedAt &&
      memo.ownSessionsLen === snap.ownSessionsLen &&
      memo.ownFirstSess === snap.ownFirstSess &&
      memo.ownLastSess === snap.ownLastSess &&
      memo.ownCompLen === snap.ownCompLen &&
      memo.ownReschLen === snap.ownReschLen &&
      memo.ownRecLen === snap.ownRecLen &&
      memo.ownDelSessLen === snap.ownDelSessLen &&
      memo.ownDelHabLen === snap.ownDelHabLen &&
      memo.ownSumCount === snap.ownSumCount &&
      memo.ownHabCount === snap.ownHabCount &&
      memo.ownTaskTitlesCount === snap.ownTaskTitlesCount &&
      memo.ownProjTitlesCount === snap.ownProjTitlesCount &&
      memo.ownTaskTagsCount === snap.ownTaskTagsCount &&
      memo.ownTaskParentsCount === snap.ownTaskParentsCount &&
      memo.ownTagTitlesCount === snap.ownTagTitlesCount &&
      memo.ownDailyGoalsCount === snap.ownDailyGoalsCount &&
      memo.ownRecTitlesCount === snap.ownRecTitlesCount &&
      memo.ownPendRecCount === snap.ownPendRecCount &&
      memo.ownPlanSnapCount === snap.ownPlanSnapCount &&
      memo.ownNotesEmpty === snap.ownNotesEmpty &&
      memo.ownNotesCount === snap.ownNotesCount &&
      (snap.ownNotesEmpty || memo.ownNotesRef === snap.ownNotesRef) &&
      memo.retentionMonths === retentionMonths &&
      memo.soonCutoff === soonCutoff &&
      memo.diffMs === diffMs,
  );
}
