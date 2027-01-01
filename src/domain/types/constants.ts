export const STORAGE_KEYS = {
  DEVICE_KEY_PREFIX: 'ti:dev:',
  ARCHIVE_KEY_PREFIX: 'ti:archive:',
  NOTES_KEY_PREFIX: 'ti:notes:',
  NOTES_RECENT_KEY_PREFIX: 'ti:notes-recent:',
  DEVICES_FALLBACK_KEY: 'ti:devices',
  PREFS_KEY: 'ti:prefs',
  DEVICE_SECRET_KEY: 'ti_device_id_v1',
  LAST_AUTO_BACKUP_KEY: 'ti_last_auto_backup_month_v1',
  LAST_NOTES_ROLLUP_DAY_KEY: 'ti_last_notes_rollup_day_v1',
  DEVICE_POWER_PREFS_KEY: 'ti_device_power_prefs_v1',
  LOCAL_BACKUP_RECEIPT_KEY: 'ti_last_backup_receipt_v1',
  LOCAL_BACKUP_HISTORY_KEY: 'ti_backup_history_v1',
  ACTIVE_CHECKPOINT_KEY: 'ti_active_checkpoint_v1',
  LAST_MAINT_DAY_KEY: 'ti_last_maint_day_v1',
} as const;

declare const __PLUGIN_VERSION__: string | undefined;

export const PLUGIN_VERSION =
  typeof __PLUGIN_VERSION__ === 'string' ? __PLUGIN_VERSION__ : '0.0.0-dev';
export const SESSION_BUCKET_EDGES_SEC = [300, 900, 1500, 2700, 3600, 5400];
export const BREAK_BUCKET_EDGES_SEC = [120, 300, 900, 1800, 3600];
