export interface SyncedStoragePort {
  persistDataSynced(dataStr: string, key?: string): Promise<void>;
  loadSyncedData(key?: string): Promise<string | null>;
}

export interface KeyDiscoveryPort {
  listSyncedDataKeys?(prefix?: string): Promise<string[]>;
}

export interface SecretStorePort {
  getSecret?(key: string): Promise<string | null>;
  setSecret?(key: string, value: string): Promise<void>;
}

export interface FileDownloadPort {
  download(filename: string, content: string | Uint8Array, mimeType: string): Promise<void>;
}

export interface LoggerPort {
  warn(message: string, detail?: unknown): void;
}

export type DeviceStoragePort = SyncedStoragePort & KeyDiscoveryPort & SecretStorePort;
