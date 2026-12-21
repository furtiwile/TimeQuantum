import type { FileDownloadPort } from '../domain/interfaces';

export function createBrowserDownloadAdapter(
  downloadApi?: (filename: string, data: string) => Promise<void>,
): FileDownloadPort {
  return {
    async download(filename: string, content: string, mimeType: string): Promise<void> {
      if (typeof downloadApi === 'function') {
        try {
          await downloadApi(filename, content);
          return;
        } catch {
          // Fall through to Blob anchor download
        }
      }
      const blob = new Blob([content], { type: mimeType });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = filename;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    },
  };
}
