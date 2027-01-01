import { PluginConfig, SESSION_IDX, SessionTuple, VisualToggles } from '../../domain/types';
import type { CalloutItem, TaskLike } from '../../domain/interfaces';
import { formatDurationMinutes, getLocalHourInfo } from '../../domain/time';
import { computeSessionMetrics } from './shared';

const FRAGMENTED_SESSION_SEC = 15 * 60;
const LONG_STRETCH_SEC = 120 * 60;
const PEAK_WINDOW_MIN_SEC = 30 * 60;

export function buildCallouts(
  sortedWork: SessionTuple[],
  metrics: ReturnType<typeof computeSessionMetrics>,
  dailyOnlyCount: number,
  config: PluginConfig,
  taskTitles: Record<string, string> = {},
  toggles?: Partial<VisualToggles>,
  allById?: Map<string, TaskLike>,
  diffMs = 0,
): CalloutItem[] {
  const show = (k: keyof VisualToggles): boolean => toggles?.[k] ?? true;
  const callouts: CalloutItem[] = [];

  const needFrag = show('showCalloutFragmentedFocus') && sortedWork.length >= 4;
  const needPeak = show('showCalloutPeakWindow');
  const deepThresholdSec = config.deepWorkThresholdMinutes * 60;
  const needDeep = show('showCalloutBestDeepWindow');
  const needInterrupted = show('showCalloutInterruptedTask');
  const needHour = needPeak || needDeep;

  let shortCount = 0;
  const hourAgg = needPeak ? new Array<number>(24).fill(0) : null;
  const deepHourAgg = needDeep ? new Array<number>(24).fill(0) : null;
  const shortByTask = needInterrupted ? new Map<string, number>() : null;

  if (needFrag || needHour || needInterrupted) {
    for (let i = 0; i < sortedWork.length; i++) {
      const s = sortedWork[i];
      const dur = s[SESSION_IDX.DURATION_SEC];
      if (needFrag && dur < FRAGMENTED_SESSION_SEC) shortCount += 1;
      if (needHour) {
        let cursorMs = s[SESSION_IDX.START_SEC] * 1000;
        const endMs = cursorMs + dur * 1000;
        const isDeep = dur >= deepThresholdSec;
        while (cursorMs < endMs) {
          const info = getLocalHourInfo(cursorMs, diffMs);
          const sliceEnd = Math.min(endMs, info.hourEndMs);
          const sliceSec = (sliceEnd - cursorMs) / 1000;
          if (sliceSec > 0) {
            if (hourAgg) hourAgg[info.hour] += sliceSec;
            if (deepHourAgg && isDeep) deepHourAgg[info.hour] += sliceSec;
          }
          cursorMs = sliceEnd > cursorMs ? sliceEnd : cursorMs + 3_600_000;
        }
      }
      if (shortByTask && dur < 600 && s[SESSION_IDX.TASK_ID]) {
        const tid = s[SESSION_IDX.TASK_ID];
        shortByTask.set(tid, (shortByTask.get(tid) || 0) + 1);
      }
    }
  }

  if (needFrag) {
    const fragPct = Math.round((shortCount / sortedWork.length) * 100);
    if (fragPct >= 50) {
      callouts.push({ level: 'warning', text: `Fragmented focus: ${fragPct}% of logged sessions were under 15 minutes. Try batching small tasks.` });
    } else if (metrics.deepWorkPct >= 60) {
      callouts.push({ level: 'success', text: `Strong deep work: ${metrics.deepWorkPct}% of your tracked time was in sessions of ${config.deepWorkThresholdMinutes}m+.` });
    }
  }

  if (show('showCalloutLongStretch') && metrics.longestSessionSec >= LONG_STRETCH_SEC) {
    callouts.push({ level: 'warning', text: `Long stretch without a break: your longest uninterrupted session hit ${Math.round(metrics.longestSessionSec / 60)} min.` });
  }

  if (show('showCalloutHighSwitching') && metrics.switchesPerHour >= 4 && sortedWork.length >= 4) {
    callouts.push({ level: 'warning', text: `High context switching: ${metrics.switchesPerHour} task switches/hour.` });
  }

  if (hourAgg) {
    let bestStart = -1;
    let bestSum = 0;
    for (let h = 0; h <= 21; h++) {
      const sum3 = hourAgg[h] + hourAgg[h + 1] + hourAgg[h + 2];
      if (sum3 > bestSum) {
        bestSum = sum3;
        bestStart = h;
      }
    }
    if (bestStart >= 0 && bestSum >= PEAK_WINDOW_MIN_SEC) {
      callouts.push({
        level: 'info',
        text: `Peak focus window: ${String(bestStart).padStart(2, '0')}:00–${String(bestStart + 3).padStart(2, '0')}:00 (${Math.round(bestSum / 60)} min logged).`,
      });
    }
  }

  if (deepHourAgg) {
    let bestDeepStart = -1;
    let bestDeepSum = 0;
    for (let h = 0; h <= 21; h++) {
      const sum3 = deepHourAgg[h] + deepHourAgg[h + 1] + deepHourAgg[h + 2];
      if (sum3 > bestDeepSum) {
        bestDeepSum = sum3;
        bestDeepStart = h;
      }
    }
    if (bestDeepStart >= 0 && bestDeepSum >= deepThresholdSec) {
      callouts.push({
        level: 'success',
        text: `Best deep-work window: ${String(bestDeepStart).padStart(2, '0')}:00–${String(bestDeepStart + 3).padStart(2, '0')}:00 (${formatDurationMinutes(bestDeepSum / 60)} in uninterrupted blocks).`,
      });
    }
  }

  if (shortByTask) {
    let worstTaskId = '';
    let worstShortCount = 0;
    for (const [taskId, count] of shortByTask.entries()) {
      if (count > worstShortCount) {
        worstShortCount = count;
        worstTaskId = taskId;
      }
    }
    if (worstTaskId && worstShortCount >= 3) {
      const label = allById?.get(worstTaskId)?.title || taskTitles[worstTaskId] || worstTaskId;
      callouts.push({
        level: 'warning',
        text: `Interrupted task: "${label}" had ${worstShortCount} short (<10m) sessions — try blocking dedicated time or splitting it.`,
      });
    }
  }

  if (callouts.length === 0 && dailyOnlyCount > 0 && sortedWork.length === 0) {
    callouts.push({
      level: 'info',
      text: 'Showing retroactive daily totals from Super Productivity. Session-level insights appear as you track tasks with this plugin enabled.',
    });
  }

  return callouts;
}
