import { deflateSync, inflateSync, strFromU8, strToU8 } from 'fflate';
import { sanitizeStringMap } from '../domain/config';

const DEFLATE_PREFIX = 'deflate1:';

function bytesToBase64(bytes: Uint8Array): string {
  if (typeof Buffer !== 'undefined') {
    return Buffer.from(bytes).toString('base64');
  }
  let binary = '';
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary);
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

/** Compresses a task notes dictionary into a compact `deflate1:<base64>` string. */
export function compressNotesMap(notes: Record<string, string>): string {
  const nonEmpty: Record<string, string> = {};
  for (const [id, text] of Object.entries(notes)) {
    if (typeof text === 'string' && text.length > 0) nonEmpty[id] = text;
  }
  if (Object.keys(nonEmpty).length === 0) return '';
  const compressed = deflateSync(strToU8(JSON.stringify(nonEmpty)), { level: 6 });
  return `${DEFLATE_PREFIX}${bytesToBase64(compressed)}`;
}

/** Decompresses a `deflate1:<base64>` payload (or plain JSON fallback) into a sanitized map. */
export function decompressNotesMap(raw: string | null | undefined): Record<string, string> {
  if (!raw || typeof raw !== 'string') return {};
  try {
    if (raw.startsWith(DEFLATE_PREFIX)) {
      const json = strFromU8(inflateSync(base64ToBytes(raw.slice(DEFLATE_PREFIX.length))));
      return sanitizeStringMap(JSON.parse(json));
    }
    return sanitizeStringMap(JSON.parse(raw));
  } catch {
    return {};
  }
}

/** Deterministically merges task notes across devices or backups, keeping non-empty longer text on conflict. */
export function mergeTaskNotes(
  target: Record<string, string>,
  incoming: Record<string, string>,
): { merged: Record<string, string>; changed: boolean } {
  const merged: Record<string, string> = { ...target };
  let changed = false;
  for (const [id, text] of Object.entries(incoming)) {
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
