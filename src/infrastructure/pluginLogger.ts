import type { LoggerPort } from '../domain/interfaces';

export function createPluginLogger(
  prefix: string,
  hostWarn?: (...args: unknown[]) => void,
): LoggerPort {
  return {
    warn(message: string, detail?: unknown): void {
      if (typeof hostWarn === 'function') {
        hostWarn(`[${prefix}] ${message}`, detail);
      } else if (typeof console !== 'undefined' && typeof console.warn === 'function') {
        console.warn(`[${prefix}] ${message}`, detail);
      }
    },
  };
}
