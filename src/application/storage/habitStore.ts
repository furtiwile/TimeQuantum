import { DeviceBlob, HabitRecord } from '../../domain/types';

/**
 * Idempotently merges long-term habit records, skipping tombstoned `excludedIds`.
 * Uses timestamped LWW when `habitEditUpdatedAt` timestamps are provided so
 * explicit decrements/zeroing win over older higher counts.
 */
export function mergeHabits(
  target: Record<string, HabitRecord>,
  incoming: Record<string, HabitRecord>,
  excludedIds?: ReadonlySet<string>,
  targetUpdatedAt?: Record<string, Record<string, number>>,
  incomingUpdatedAt?: Record<string, Record<string, number>>,
  outUpdatedAt?: Record<string, Record<string, number>>,
): { merged: Record<string, HabitRecord>; changed: boolean } {
  const merged: Record<string, HabitRecord> = {};
  for (const [id, h] of Object.entries(target)) {
    if (excludedIds?.has(id)) continue;
    merged[id] = { id: h.id, title: h.title, type: h.type, isEnabled: h.isEnabled ?? true, countOnDay: { ...h.countOnDay } };
    if (outUpdatedAt && targetUpdatedAt?.[id]) {
      outUpdatedAt[id] = { ...targetUpdatedAt[id] };
    }
  }
  let changed = false;

  for (const [id, inc] of Object.entries(incoming)) {
    if (excludedIds?.has(id)) continue;
    const incDaysTs = incomingUpdatedAt?.[id];
    if (!merged[id]) {
      merged[id] = { id: inc.id, title: inc.title, type: inc.type, isEnabled: inc.isEnabled ?? true, countOnDay: { ...inc.countOnDay } };
      if (outUpdatedAt && incDaysTs) {
        outUpdatedAt[id] = { ...incDaysTs };
      }
      changed = true;
      continue;
    }
    const cur = merged[id];
    const curDaysTs = outUpdatedAt?.[id] ?? targetUpdatedAt?.[id];
    if (inc.title && inc.title !== cur.title) {
      cur.title = inc.title;
      changed = true;
    }
    if (inc.type && inc.type !== cur.type) {
      cur.type = inc.type;
      changed = true;
    }
    if (typeof inc.isEnabled === 'boolean' && inc.isEnabled !== cur.isEnabled) {
      cur.isEnabled = inc.isEnabled;
      changed = true;
    }
    for (const [day, val] of Object.entries(inc.countOnDay)) {
      const incTs = incDaysTs?.[day];
      const curTs = curDaysTs?.[day];
      const hasIncTs = typeof incTs === 'number' && Number.isFinite(incTs);
      const hasCurTs = typeof curTs === 'number' && Number.isFinite(curTs);

      if (hasIncTs && (!hasCurTs || incTs > curTs)) {
        if (cur.countOnDay[day] !== val) {
          cur.countOnDay[day] = val;
          changed = true;
        }
        if (outUpdatedAt) {
          if (!outUpdatedAt[id]) outUpdatedAt[id] = {};
          outUpdatedAt[id][day] = incTs;
        }
        continue;
      }

      if (hasCurTs && (!hasIncTs || curTs > incTs)) {
        continue;
      }

      if ((cur.countOnDay[day] ?? -1) < val) {
        cur.countOnDay[day] = val;
        changed = true;
      }
    }
  }
  return { merged, changed };
}

export type HabitBlobTarget = Pick<DeviceBlob, 'habits' | 'deletedHabitIds' | 'updatedAt'>;

export function deleteHabitFromBlob(blob: HabitBlobTarget, habitId: string): void {
  const set = new Set(blob.deletedHabitIds || []);
  set.add(habitId);
  blob.deletedHabitIds = Array.from(set).sort();
  if (blob.habits && habitId in blob.habits) {
    delete blob.habits[habitId];
  }
  blob.updatedAt = Date.now();
}

export function restoreHabitInBlob(blob: HabitBlobTarget, habitId: string): void {
  blob.deletedHabitIds = (blob.deletedHabitIds || []).filter((id) => id !== habitId);
  blob.updatedAt = Date.now();
}

export function deleteDisabledHabitsFromBlob(blob: HabitBlobTarget): number {
  if (!blob.habits) return 0;
  let removed = 0;
  for (const [id, h] of Object.entries(blob.habits)) {
    if (h.isEnabled === false) {
      deleteHabitFromBlob(blob, id);
      removed += 1;
    }
  }
  return removed;
}
