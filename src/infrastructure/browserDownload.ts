import type { FileDownloadPort } from '../domain/interfaces';

export function createBrowserDownloadAdapter(
  downloadApi?: (filename: string, data: string) => Promise<void>,
): FileDownloadPort {
  return {
    async download(filename: string, content: string | Uint8Array, mimeType: string): Promise<void> {
      if (typeof content === 'string' && typeof downloadApi === 'function') {
        try {
          await downloadApi(filename, content);
          return;
        } catch {
          // Fall through to Blob anchor download
        }
      }
      const blobPart: BlobPart = content instanceof Uint8Array ? (content as BlobPart) : content;
      const blob = new Blob([blobPart], { type: mimeType });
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
