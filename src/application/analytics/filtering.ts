import { WorkClassification } from '../../domain/types';
import { WORK_STATUS_COLORS, colorForKey } from '../../domain/config';
import type { GroupBucket, LookupContext } from './shared';

/** Resolves live SP project ID when a session tuple has an empty projectId. */
export function resolveProjectId(taskId: string, projectId: string, ctx: LookupContext): string {
  return projectId || ctx.allById.get(taskId)?.projectId || '';
}

/** Resolves live SP tag IDs first, falling back to frozen `store.taskTags` when absent. */
export function resolveTaskTagIds(taskId: string, ctx: LookupContext): string[] {
  const live = ctx.allById.get(taskId);
  if (live && Array.isArray(live.tagIds)) return live.tagIds;
  return ctx.store.taskTags?.[taskId] || [];
}

/** Classifies a task using 2-tier precedence: Tags > Projects > Default. */
export function classifyTaskWorkStatus(
  taskId: string,
  projectId: string,
  ctx: LookupContext,
): WorkClassification {
  const fallback = ctx.query.defaultWorkClassification || 'working';
  if (
    ctx.workingTagSet.size === 0 &&
    ctx.nonWorkingTagSet.size === 0 &&
    ctx.workingProjectSet.size === 0 &&
    ctx.nonWorkingProjectSet.size === 0
  ) {
    return fallback;
  }

  const cacheKey = ctx.statusCache ? (projectId === '' ? taskId : `${taskId}\0${projectId}`) : '';
  if (ctx.statusCache) {
    const cached = ctx.statusCache.get(cacheKey);
    if (cached !== undefined) return cached;
  }

  let result: WorkClassification = fallback;
  let decided = false;

  if (ctx.workingTagSet.size > 0 || ctx.nonWorkingTagSet.size > 0) {
    const tagIds = resolveTaskTagIds(taskId, ctx);
    let hasWorking = false;
    let hasNonWorking = false;
    for (let i = 0; i < tagIds.length; i++) {
      const tid = tagIds[i];
      if (ctx.workingTagSet.has(tid)) hasWorking = true;
      if (ctx.nonWorkingTagSet.has(tid)) hasNonWorking = true;
      if (hasWorking && hasNonWorking) break;
    }
    if (hasWorking && hasNonWorking) {
      result = (ctx.query.workTagConflictRule || 'working_wins') === 'non_working_wins'
        ? 'non_working'
        : 'working';
      decided = true;
    } else if (hasWorking) {
      result = 'working';
      decided = true;
    } else if (hasNonWorking) {
      result = 'non_working';
      decided = true;
    }
  }

  if (!decided) {
    const effectiveProject = resolveProjectId(taskId, projectId, ctx);
    if (effectiveProject) {
      if (ctx.workingProjectSet.has(effectiveProject)) result = 'working';
      else if (ctx.nonWorkingProjectSet.has(effectiveProject)) result = 'non_working';
    }
  }

  if (ctx.statusCache) ctx.statusCache.set(cacheKey, result);
  return result;
}

export function matchesFilters(taskId: string, projectId: string, ctx: LookupContext): boolean {
  const workMode = ctx.query.selectedWorkMode || 'all';
  const hasProjFilter = ctx.query.selectedProjectId !== 'all';
  const hasTagFilter = ctx.query.selectedTagId !== 'all';
  if (workMode === 'all' && !hasProjFilter && !hasTagFilter) {
    return true;
  }
  // Avoid duplicating workMode results in filterCache when statusCache already memoizes them
  if (workMode !== 'all' && !hasProjFilter && !hasTagFilter) {
    return classifyTaskWorkStatus(taskId, projectId, ctx) === workMode;
  }

  const cacheKey = ctx.filterCache ? `${taskId}\0${projectId}` : '';
  if (ctx.filterCache) {
    const cached = ctx.filterCache.get(cacheKey);
    if (cached !== undefined) return cached;
  }

  let matched = true;
  if (workMode !== 'all') {
    if (classifyTaskWorkStatus(taskId, projectId, ctx) !== workMode) matched = false;
  }
  if (matched && hasProjFilter) {
    if (resolveProjectId(taskId, projectId, ctx) !== ctx.query.selectedProjectId) matched = false;
  }
  if (matched && hasTagFilter) {
    if (!resolveTaskTagIds(taskId, ctx).includes(ctx.query.selectedTagId)) matched = false;
  }

  if (ctx.filterCache) ctx.filterCache.set(cacheKey, matched);
  return matched;
}

/** Resolves the grouping ID and display label for a task (merges recurring instances when enabled). */
export function resolveTaskGroup(taskId: string, ctx: LookupContext): { id: string; label: string } {
  const task = ctx.allById.get(taskId);
  const title = task?.title || ctx.store.taskTitles[taskId] || '(Deleted task)';
  const repeatCfgId = task?.repeatCfgId || ctx.store.taskRepeatCfgIds?.[taskId];
  if (ctx.config.groupRecurringTasks && repeatCfgId) {
    return {
      id: `repeat:${repeatCfgId}`,
      label: ctx.store.recurringTitles[repeatCfgId] || title,
    };
  }
  return { id: taskId || title, label: title };
}

/** Resolves display buckets for project, task, tag, or work_status grouping. */
export function resolveGroupBuckets(
  taskId: string,
  projectId: string,
  ctx: LookupContext,
): GroupBucket[] {
  const cacheKey = ctx.bucketCache ? `${taskId}\0${projectId}` : '';
  if (ctx.bucketCache) {
    const cached = ctx.bucketCache.get(cacheKey);
    if (cached !== undefined) return cached;
  }

  let out: GroupBucket[];
  if (ctx.query.groupBy === 'work_status') {
    const status = classifyTaskWorkStatus(taskId, projectId, ctx);
    out = status === 'non_working'
      ? [{ id: 'non_working', label: 'Non-Working', color: WORK_STATUS_COLORS.non_working, weight: 1 }]
      : [{ id: 'working', label: 'Working', color: WORK_STATUS_COLORS.working, weight: 1 }];
  } else if (ctx.query.groupBy === 'project') {
    const pid = resolveProjectId(taskId, projectId, ctx) || '__none__';
    const proj = ctx.projectById.get(pid);
    const label = proj?.title || ctx.store.projectTitles[pid] || (pid === '__none__' ? 'No Project' : 'Deleted Project');
    out = [{ id: pid, label, color: colorForKey(pid, proj?.theme?.primary), weight: 1 }];
  } else if (ctx.query.groupBy === 'task') {
    const { id, label } = resolveTaskGroup(taskId, ctx);
    out = [{ id, label, color: colorForKey(id), weight: 1 }];
  } else {
    const tagIds = resolveTaskTagIds(taskId, ctx);
    const keys = tagIds.length ? tagIds : ['__untagged__'];
    const weight = 1 / keys.length;
    out = keys.map((tid) => {
      const tag = ctx.tagById.get(tid);
      const label = tag?.title || ctx.store.tagTitles?.[tid] || (tid === '__untagged__' ? 'Untagged' : 'Deleted Tag');
      return { id: tid, label, color: colorForKey(tid, tag?.color), weight };
    });
  }

  if (ctx.bucketCache) ctx.bucketCache.set(cacheKey, out);
  return out;
}
