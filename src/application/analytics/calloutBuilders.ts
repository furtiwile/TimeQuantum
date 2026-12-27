import { PluginConfig, SESSION_IDX, SessionTuple, VisualToggles } from '../../domain/types';
import type { CalloutItem, TaskLike } from '../../domain/interfaces';
import { formatDurationMinutes } from '../../domain/time';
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
): CalloutItem[] {
  const show = (k: keyof VisualToggles): boolean => toggles?.[k] ?? true;
  const callouts: CalloutItem[] = [];

  if (show('showCalloutFragmentedFocus') && sortedWork.length >= 4) {
    const shortCount = sortedWork.filter((s) => s[SESSION_IDX.DURATION_SEC] < FRAGMENTED_SESSION_SEC).length;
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

  if (show('showCalloutPeakWindow')) {
    const hourAgg = new Array(24).fill(0);
    for (const s of sortedWork) {
      hourAgg[new Date(s[SESSION_IDX.START_SEC] * 1000).getHours()] += s[SESSION_IDX.DURATION_SEC];
    }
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

  const deepThresholdSec = config.deepWorkThresholdMinutes * 60;
  const needDeep = show('showCalloutBestDeepWindow');
  const needInterrupted = show('showCalloutInterruptedTask');
  if (needDeep || needInterrupted) {
    const deepHourAgg = new Array(24).fill(0);
    const shortByTask = new Map<string, number>();
    for (const s of sortedWork) {
      if (needDeep && s[SESSION_IDX.DURATION_SEC] >= deepThresholdSec) {
        deepHourAgg[new Date(s[SESSION_IDX.START_SEC] * 1000).getHours()] += s[SESSION_IDX.DURATION_SEC];
      }
      if (needInterrupted && s[SESSION_IDX.DURATION_SEC] < 600 && s[SESSION_IDX.TASK_ID]) {
        shortByTask.set(s[SESSION_IDX.TASK_ID], (shortByTask.get(s[SESSION_IDX.TASK_ID]) || 0) + 1);
      }
    }
    if (needDeep) {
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
    if (needInterrupted) {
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
  }

  if (callouts.length === 0 && dailyOnlyCount > 0 && sortedWork.length === 0) {
    callouts.push({
      level: 'info',
      text: 'Showing retroactive daily totals from Super Productivity. Session-level insights appear as you track tasks with this plugin enabled.',
    });
  }

  return callouts;
}
