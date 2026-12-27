import { el } from '../core/dom';

const UNDO_TIMEOUT_MS = 10_000;

interface PendingUndo {
  label: string;
  onCommit: () => void;
  onUndo: () => void;
  expiresAt: number;
  timerId: ReturnType<typeof setTimeout>;
  tickId: ReturnType<typeof setInterval>;
}

let active: PendingUndo | null = null;
let toastEl: HTMLElement | null = null;

function ensureToastEl(): HTMLElement {
  if (!toastEl) {
    toastEl = el('div', 'ti-undo-toast hidden');
    toastEl.setAttribute('role', 'status');
    toastEl.setAttribute('aria-live', 'polite');
    document.body.append(toastEl);
  }
  return toastEl;
}

function clearActiveTimers(): void {
  if (!active) return;
  clearTimeout(active.timerId);
  clearInterval(active.tickId);
}

function hideToast(): void {
  if (toastEl) toastEl.classList.add('hidden');
}

function commitActive(): void {
  if (!active) return;
  const cur = active;
  clearActiveTimers();
  active = null;
  hideToast();
  cur.onCommit();
}

/** Immediately commits any pending undoable action (e.g. on pagehide). */
export function flushPendingUndo(): void {
  commitActive();
}

/** Defers a destructive action for 10 seconds with Undo and permanent Dismiss controls. */
export function scheduleUndoableDelete(
  label: string,
  onCommit: () => void,
  onUndo: () => void,
): void {
  if (active) commitActive();

  const host = ensureToastEl();
  const expiresAt = Date.now() + UNDO_TIMEOUT_MS;

  const msgEl = el('span', 'ti-undo-msg');
  const updateMsg = () => {
    const secs = Math.max(1, Math.ceil((expiresAt - Date.now()) / 1000));
    msgEl.textContent = `${label} · ${secs}s`;
  };
  updateMsg();

  const undoBtn = el('button', 'ti-pill-btn btn-primary', 'Undo');
  undoBtn.type = 'button';
  undoBtn.addEventListener('click', () => {
    if (!active) return;
    const cur = active;
    clearActiveTimers();
    active = null;
    hideToast();
    cur.onUndo();
  });

  const dismissBtn = el('button', 'ti-pill-btn', 'Delete now');
  dismissBtn.type = 'button';
  dismissBtn.addEventListener('click', () => commitActive());

  const actions = el('div', 'ti-undo-actions');
  actions.append(undoBtn, dismissBtn);

  host.replaceChildren(msgEl, actions);
  host.classList.remove('hidden');

  const tickId = setInterval(updateMsg, 1000);
  const timerId = setTimeout(commitActive, UNDO_TIMEOUT_MS);

  active = { label, onCommit, onUndo, expiresAt, timerId, tickId };
}
