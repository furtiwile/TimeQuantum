import { $ } from './dom';

export interface NotesDialogPayload {
  title: string;
  parentTitle?: string;
  meta: string;
  noteText: string;
}

export function openNotesDialog(
  payload: NotesDialogPayload,
  onNotify: (msg: string, type: 'SUCCESS' | 'WARNING') => void,
): void {
  const dialog = $<HTMLDialogElement>('tiNotesDialog');
  const parentEl = $('tiNotesParent');
  if (payload.parentTitle) {
    parentEl.textContent = `${payload.parentTitle} →`;
    parentEl.classList.remove('hidden');
  } else {
    parentEl.textContent = '';
    parentEl.classList.add('hidden');
  }

  $('tiNotesTitle').textContent = payload.title;
  $('tiNotesMeta').textContent = payload.meta;
  $('tiNotesContent').textContent = payload.noteText;

  $('tiNotesCopyBtn').onclick = async () => {
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(payload.noteText);
      } else {
        const ta = document.createElement('textarea');
        ta.value = payload.noteText;
        document.body.append(ta);
        ta.select();
        document.execCommand('copy');
        ta.remove();
      }
      onNotify('Notes copied to clipboard.', 'SUCCESS');
    } catch {
      onNotify('Could not copy notes automatically.', 'WARNING');
    }
  };

  $('tiNotesCloseBtn').onclick = () => dialog.close();
  dialog.showModal();
}
