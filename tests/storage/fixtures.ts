import type { DeviceStoragePort } from '../../src/domain/interfaces';

export function createMemoryBackend(
  initial: Record<string, string> = {},
): DeviceStoragePort & { map: Map<string, string>; secrets: Map<string, string> } {
  const map = new Map<string, string>(Object.entries(initial));
  const secrets = new Map<string, string>();
  return {
    map,
    secrets,
    persistDataSynced: async (dataStr, key) => {
      map.set(key || '__default__', dataStr);
    },
    loadSyncedData: async (key) => map.get(key || '__default__') ?? null,
    listSyncedDataKeys: async (prefix = '') =>
      Array.from(map.keys())
        .filter((k) => k.startsWith(prefix))
        .sort(),
    getSecret: async (key) => secrets.get(key) ?? null,
    setSecret: async (key, val) => {
      secrets.set(key, val);
    },
  };
}
