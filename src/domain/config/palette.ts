const FALLBACK_PALETTE = [
  '#3b82f6', '#10b981', '#f59e0b', '#8b5cf6', '#ec4899',
  '#06b6d4', '#f97316', '#84cc16', '#6366f1', '#14b8a6',
];

export function bucketIndex(durationSec: number, edges: number[]): number {
  for (let i = 0; i < edges.length; i++) {
    if (durationSec < edges[i]) return i;
  }
  return edges.length;
}

export const WORK_STATUS_COLORS = {
  working: '#3b82f6',
  non_working: '#8b5cf6',
} as const;

export function colorForKey(key: string, explicit?: string | null): string {
  if (explicit && /^#(?:[0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})$/i.test(explicit)) return explicit;
  let hash = 0;
  for (let i = 0; i < key.length; i++) {
    hash = ((hash << 5) - hash + key.charCodeAt(i)) | 0;
  }
  return FALLBACK_PALETTE[(hash >>> 0) % FALLBACK_PALETTE.length];
}
