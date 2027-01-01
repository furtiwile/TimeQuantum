import { deflateSync, inflateSync, strFromU8, strToU8 } from 'fflate';
import { sanitizeStringMap } from '../../domain/config';
import type {
  NotesCompressionEstimate,
  NotesCompressionMode,
  NotesStorageEstimateReport,
  NotesStorageInfo,
  SessionTuple,
} from '../../domain/types';

const DEFLATE_PREFIX = 'deflate1:';
const SECONDS_PER_DAY = 86400;

function bytesToBase64(bytes: Uint8Array): string {
  if (typeof Buffer !== 'undefined') {
    return Buffer.from(bytes).toString('base64');
  }
  const chunkSize = 0x8000;
  const chunks: string[] = [];
  for (let i = 0; i < bytes.length; i += chunkSize) {
    chunks.push(String.fromCharCode(...bytes.subarray(i, i + chunkSize)));
  }
  return btoa(chunks.join(''));
}

function base64ToBytes(b64: string): Uint8Array {
  if (typeof Buffer !== 'undefined') {
    return new Uint8Array(Buffer.from(b64, 'base64'));
  }
  const binary = atob(b64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

/** Filters out empty note entries. */
function filterNonEmptyNotes(notes: Record<string, string>): Record<string, string> {
  const nonEmpty: Record<string, string> = {};
  for (const [id, text] of Object.entries(notes)) {
    if (typeof text === 'string' && text.length > 0) nonEmpty[id] = text;
  }
  return nonEmpty;
}

/** Serializes a task notes dictionary as plain JSON (or empty string when empty). */
export function serializeNotesPlain(notes: Record<string, string>): string {
  const nonEmpty = filterNonEmptyNotes(notes);
  if (Object.keys(nonEmpty).length === 0) return '';
  return JSON.stringify(nonEmpty);
}

/** Compresses any JSON-serializable object into a `deflate1:<base64>` string. */
export function compressJsonPayload(obj: unknown): string {
  const compressed = deflateSync(strToU8(JSON.stringify(obj)), { level: 6 });
  return `${DEFLATE_PREFIX}${bytesToBase64(compressed)}`;
}

/** Decompresses a `deflate1:<base64>` payload (or plain JSON fallback) into an unknown value. */
export function decompressJsonPayload(raw: string | null | undefined): unknown {
  if (!raw || typeof raw !== 'string') return null;
  try {
    if (raw.startsWith(DEFLATE_PREFIX)) {
      return JSON.parse(strFromU8(inflateSync(base64ToBytes(raw.slice(DEFLATE_PREFIX.length)))));
    }
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

/** Compresses a task notes dictionary into a compact `deflate1:<base64>` string. */
export function compressNotesMap(notes: Record<string, string>): string {
  const nonEmpty = filterNonEmptyNotes(notes);
  if (Object.keys(nonEmpty).length === 0) return '';
  return compressJsonPayload(nonEmpty);
}

/** True when a raw persisted notes payload uses DEFLATE compression. */
export function isCompressedNotesPayload(raw: string | null | undefined): boolean {
  return typeof raw === 'string' && raw.startsWith(DEFLATE_PREFIX);
}

function buildLastSeenByTask(sessions: SessionTuple[]): Map<string, number> {
  const lastSeenByTask = new Map<string, number>();
  for (let i = 0; i < sessions.length; i++) {
    const s = sessions[i];
    const endSec = s[0] + s[1];
    const prev = lastSeenByTask.get(s[2]);
    if (prev === undefined || endSec > prev) lastSeenByTask.set(s[2], endSec);
  }
  return lastSeenByTask;
}

/** Splits notes into recent (plain) and archived (compressed) buckets by each task's latest session. */
export function partitionNotesByAge(
  notes: Record<string, string>,
  sessions: SessionTuple[],
  mode: NotesCompressionMode,
  days: number,
  nowSec: number,
  precomputedLastSeen?: Map<string, number>,
): { recent: Record<string, string>; archive: Record<string, string> } {
  const nonEmpty = filterNonEmptyNotes(notes);
  if (mode === 'off') return { recent: nonEmpty, archive: {} };
  if (mode === 'always') return { recent: {}, archive: nonEmpty };

  const lastSeenByTask = precomputedLastSeen ?? buildLastSeenByTask(sessions);

  const cutoffSec = nowSec - Math.max(1, days) * SECONDS_PER_DAY;
  const recent: Record<string, string> = {};
  const archive: Record<string, string> = {};
  for (const [id, text] of Object.entries(nonEmpty)) {
    const lastSeen = lastSeenByTask.get(id);
    if (lastSeen !== undefined && lastSeen >= cutoffSec) {
      recent[id] = text;
    } else {
      archive[id] = text;
    }
  }
  return { recent, archive };
}

/** Returns the UTF-8 encoded byte length of a string. */
export function utf8ByteLength(str: string): number {
  if (!str) return 0;
  if (typeof Buffer !== 'undefined') return Buffer.byteLength(str, 'utf8');
  return strToU8(str).length;
}

/** Computes on-demand storage size estimates for each compression preset. */
export function estimateNotesStorage(
  notes: Record<string, string>,
  sessions: SessionTuple[],
  current: NotesStorageInfo,
  nowSec: number,
): NotesStorageEstimateReport {
  const nonEmpty = filterNonEmptyNotes(notes);
  const currentTotal = current.recentBytes + current.archiveBytes;
  const lastSeenByTask = buildLastSeenByTask(sessions);
  const presets: Array<{ label: string; mode: NotesCompressionMode; days?: number }> = [
    { label: 'Off (all plain)', mode: 'off' },
    { label: 'After 30 days', mode: 'after_days', days: 30 },
    { label: 'After 14 days', mode: 'after_days', days: 14 },
    { label: 'After 7 days', mode: 'after_days', days: 7 },
    { label: 'Always (all compressed)', mode: 'always' },
  ];

  const estimates: NotesCompressionEstimate[] = presets.map((p) => {
    const { recent, archive } = partitionNotesByAge(
      nonEmpty,
      sessions,
      p.mode,
      p.days ?? 7,
      nowSec,
      lastSeenByTask,
    );
    const recentBytes = utf8ByteLength(serializeNotesPlain(recent));
    const archiveBytes = p.mode === 'off' ? 0 : utf8ByteLength(compressNotesMap(archive));
    const totalBytes = recentBytes + archiveBytes;
    return {
      label: p.label,
      mode: p.mode,
      days: p.days,
      recentBytes,
      archiveBytes,
      totalBytes,
      savedBytes: currentTotal - totalBytes,
    };
  });

  return {
    current,
    totalNotesCount: Object.keys(nonEmpty).length,
    estimates,
  };
}

/** Decompresses a `deflate1:<base64>` payload (or plain JSON fallback) into a sanitized map. */
export function decompressNotesMap(raw: string | null | undefined): Record<string, string> {
  return sanitizeStringMap(decompressJsonPayload(raw));
}

/**
 * Deterministically merges task notes across devices or backups.
 * Uses timestamped LWW when `noteUpdatedAt` timestamps are provided (allowing clears to win);
 * falls back to keeping non-empty longer text when timestamps are absent or tied.
 */
export function mergeTaskNotes(
  target: Record<string, string>,
  incoming: Record<string, string>,
  targetUpdatedAt?: Record<string, number>,
  incomingUpdatedAt?: Record<string, number>,
  outUpdatedAt?: Record<string, number>,
): { merged: Record<string, string>; changed: boolean } {
  const merged: Record<string, string> = { ...target };
  if (outUpdatedAt && targetUpdatedAt) {
    Object.assign(outUpdatedAt, targetUpdatedAt);
  }
  let changed = false;
  for (const [id, text] of Object.entries(incoming)) {
    const incTs = incomingUpdatedAt?.[id];
    const curTs = outUpdatedAt?.[id] ?? targetUpdatedAt?.[id];
    const hasIncTs = typeof incTs === 'number' && Number.isFinite(incTs);
    const hasCurTs = typeof curTs === 'number' && Number.isFinite(curTs);

    if (hasIncTs && (!hasCurTs || incTs > curTs)) {
      if (typeof text !== 'string' || text.length === 0) {
        if (id in merged) {
          delete merged[id];
          changed = true;
        }
      } else if (merged[id] !== text) {
        merged[id] = text;
        changed = true;
      }
      if (outUpdatedAt) outUpdatedAt[id] = incTs;
      continue;
    }

    if (hasCurTs && (!hasIncTs || curTs > incTs)) {
      continue;
    }

    if (typeof text !== 'string' || text.length === 0) continue;
    const cur = merged[id];
    if (!cur || text.length > cur.length) {
      merged[id] = text;
      changed = true;
    }
  }
  return { merged, changed };
}

/** Removes notes for task IDs no longer referenced by raw or active sessions. */
export function pruneTaskNotes(
  notes: Record<string, string>,
  usedTaskIds: ReadonlySet<string>,
): { pruned: Record<string, string>; changed: boolean } {
  const pruned: Record<string, string> = {};
  let changed = false;
  for (const [id, text] of Object.entries(notes)) {
    if (usedTaskIds.has(id) && text.length > 0) {
      pruned[id] = text;
    } else {
      changed = true;
    }
  }
  return { pruned, changed };
}
