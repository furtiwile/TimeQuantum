import type { HostMessage } from '../../../domain/types';

const HOST_MESSAGE_TIMEOUT_MS = 15_000;

export function sendHostMessage<T = unknown>(message: HostMessage): Promise<T> {
  return new Promise((resolve, reject) => {
    const messageId = `${Date.now()}-${Math.random().toString(36).slice(2)}`;
    const timeout = setTimeout(() => {
      window.removeEventListener('message', handler);
      reject(new Error('Host message timeout'));
    }, HOST_MESSAGE_TIMEOUT_MS);

    function handler(event: MessageEvent) {
      if (event.source !== window.parent || event.data?.messageId !== messageId) return;
      clearTimeout(timeout);
      window.removeEventListener('message', handler);
      if (event.data.type === 'PLUGIN_MESSAGE_ERROR') {
        reject(new Error(String(event.data.error || 'Unknown host error')));
      } else {
        resolve(event.data.result as T);
      }
    }

    window.addEventListener('message', handler);
    try {
      window.parent.postMessage({ type: 'PLUGIN_MESSAGE', message, messageId }, '*');
    } catch (err) {
      clearTimeout(timeout);
      window.removeEventListener('message', handler);
      reject(err);
    }
  });
}
