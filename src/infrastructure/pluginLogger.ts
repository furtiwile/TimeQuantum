import type { LoggerPort } from '../domain/interfaces';

export function createPluginLogger(
  prefix: string,
  hostWarn?: (...args: unknown[]) => void,
): LoggerPort {
  return {
    warn(message: string, detail?: unknown): void {
      const text = `[${prefix}] ${message}`;
      if (typeof hostWarn === 'function') {
        if (detail !== undefined) hostWarn(text, detail);
        else hostWarn(text);
      } else if (typeof console !== 'undefined' && typeof console.warn === 'function') {
        if (detail !== undefined) console.warn(text, detail);
        else console.warn(text);
      }
    },
  };
}
