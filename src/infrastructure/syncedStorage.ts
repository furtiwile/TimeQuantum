import { STORAGE_KEYS } from '../domain/types';
import type {
  KeyDiscoveryPort,
  SecretStorePort,
  SyncedStoragePort,
} from '../domain/interfaces';

function generateShortId(): string {
  const rand = Math.random().toString(36).slice(2, 10);
  const ts = Date.now().toString(36).slice(-4);
  return `d${ts}${rand}`;
}

export async function readLocalMeta(store: SecretStorePort, key: string): Promise<string | null> {
  if (typeof store.getSecret === 'function') {
    try {
      return await store.getSecret(key);
    } catch {
      // Fall through to localStorage
    }
  }
  try {
    return typeof globalThis.localStorage !== 'undefined' ? globalThis.localStorage.getItem(key) : null;
  } catch {
    return null;
  }
}

export async function writeLocalMeta(store: SecretStorePort, key: string, value: string): Promise<void> {
  if (typeof store.setSecret === 'function') {
    try {
      await store.setSecret(key, value);
      return;
    } catch {
      // Fall through to localStorage
    }
  }
  try {
    if (typeof globalThis.localStorage !== 'undefined') {
      globalThis.localStorage.setItem(key, value);
    }
  } catch {
    // Ignore storage errors
  }
}

export async function getOrCreateDeviceId(store: SecretStorePort): Promise<string> {
  const existing = await readLocalMeta(store, STORAGE_KEYS.DEVICE_SECRET_KEY);
  if (existing && /^[a-z0-9_-]{4,32}$/i.test(existing)) return existing;
  const created = generateShortId();
  await writeLocalMeta(store, STORAGE_KEYS.DEVICE_SECRET_KEY, created);
  return created;
}

export async function discoverDeviceKeys(
  backend: SyncedStoragePort & KeyDiscoveryPort,
  ownDeviceId: string,
): Promise<string[]> {
  const ownKey = `${STORAGE_KEYS.DEVICE_KEY_PREFIX}${ownDeviceId}`;
  const keySet = new Set<string>([ownKey]);

  if (typeof backend.listSyncedDataKeys === 'function') {
    try {
      const keys = await backend.listSyncedDataKeys(STORAGE_KEYS.DEVICE_KEY_PREFIX);
      for (const k of keys) {
        if (k.startsWith(STORAGE_KEYS.DEVICE_KEY_PREFIX)) keySet.add(k);
      }
      return Array.from(keySet).sort();
    } catch {
      // Fall through to registry fallback
    }
  }

  try {
    const raw = await backend.loadSyncedData(STORAGE_KEYS.DEVICES_FALLBACK_KEY);
    const list: unknown = raw ? JSON.parse(raw) : [];
    const safeList = Array.isArray(list) ? list.filter((id): id is string => typeof id === 'string' && id.length > 0) : [];
    for (const id of safeList) keySet.add(`${STORAGE_KEYS.DEVICE_KEY_PREFIX}${id}`);
    if (!safeList.includes(ownDeviceId)) {
      const updated = Array.from(new Set([...safeList, ownDeviceId])).sort();
      await backend.persistDataSynced(JSON.stringify(updated), STORAGE_KEYS.DEVICES_FALLBACK_KEY);
    }
  } catch {
    // Keep ownKey at minimum
  }
  return Array.from(keySet).sort();
}
