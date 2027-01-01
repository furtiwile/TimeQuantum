import { el, iconEl } from '../core/dom';

let activePopoverClose: (() => void) | null = null;

/** Closes whichever custom select, time picker, or date picker popover is currently open. */
export function closeActivePopover(): boolean {
  if (!activePopoverClose) return false;
  const closeFn = activePopoverClose;
  activePopoverClose = null;
  closeFn();
  return true;
}

/** Returns true if any custom popover is currently registered as open. */
export function hasActivePopover(): boolean {
  return activePopoverClose !== null;
}

/** Registers a popover closer, automatically closing any previously open popover first. */
export function registerActivePopover(closeFn: () => void): void {
  if (activePopoverClose && activePopoverClose !== closeFn) {
    const prev = activePopoverClose;
    activePopoverClose = null;
    prev();
  }
  activePopoverClose = closeFn;
}

/** Clears the active popover registration if it belongs to `closeFn`. */
export function clearActivePopover(closeFn: () => void): void {
  if (activePopoverClose === closeFn) activePopoverClose = null;
}

const wiredBackdropDialogs = new WeakSet<HTMLDialogElement>();

/** Closes a modal `<dialog>` only when both pointerdown and click happened outside its bounds on the backdrop. */
export function wireDialogBackdropClose(dialog: HTMLDialogElement): void {
  if (wiredBackdropDialogs.has(dialog)) return;
  wiredBackdropDialogs.add(dialog);
  let pointerDownOutside = false;

  const isOutside = (e: MouseEvent | PointerEvent): boolean => {
    const rect = dialog.getBoundingClientRect();
    return e.clientX < rect.left || e.clientX > rect.right || e.clientY < rect.top || e.clientY > rect.bottom;
  };

  dialog.addEventListener('pointerdown', (e) => {
    pointerDownOutside = e.target === dialog && isOutside(e);
  });
  dialog.addEventListener('click', (e) => {
    const shouldClose = pointerDownOutside && e.target === dialog && isOutside(e);
    pointerDownOutside = false;
    if (shouldClose) dialog.close();
  });
}

export interface SelectOption {
  value: string;
  label: string;
  color?: string;
}

export interface CustomSelectController {
  setOptions(options: SelectOption[], selectedValue?: string): void;
  setValue(value: string): void;
  getValue(): string;
  isOpen(): boolean;
  close(): void;
  setOnChange(handler: (value: string, label: string) => void): void;
  destroy(): void;
}

/** Creates a themed, accessible custom dropdown replacing native `<select>` elements. */
export function createCustomSelect(
  container: HTMLElement,
  placeholder = 'Select…',
  ariaLabel?: string,
): CustomSelectController {
  let options: SelectOption[] = [];
  let value = '';
  let open = false;
  let onChange: (nextValue: string, label: string) => void = () => {};

  container.classList.add('ti-select-wrap');
  container.replaceChildren();

  const trigger = el('button', 'ti-select-trigger');
  trigger.type = 'button';
  trigger.setAttribute('aria-haspopup', 'listbox');
  trigger.setAttribute('aria-expanded', 'false');
  if (ariaLabel) trigger.setAttribute('aria-label', ariaLabel);

  const triggerLeft = el('span', 'ti-select-trigger-left');
  const triggerDot = el('span', 'ti-select-dot hidden');
  const triggerLabel = el('span', 'ti-select-label', placeholder);
  triggerLeft.append(triggerDot, triggerLabel);
  trigger.append(triggerLeft, iconEl('expand_more', 'ti-select-chevron'));

  const menu = el('div', 'ti-dropdown-menu hidden');
  menu.setAttribute('role', 'listbox');

  container.append(trigger, menu);

  const syncTrigger = () => {
    const cur = options.find((o) => o.value === value);
    if (cur) {
      triggerLabel.textContent = cur.label;
      if (cur.color) {
        triggerDot.style.background = cur.color;
        triggerDot.classList.remove('hidden');
      } else {
        triggerDot.classList.add('hidden');
      }
    } else {
      triggerLabel.textContent = placeholder;
      triggerDot.classList.add('hidden');
    }
  };

  const close = (restoreFocus = false) => {
    if (!open) return;
    open = false;
    clearActivePopover(close);
    menu.classList.add('hidden');
    trigger.setAttribute('aria-expanded', 'false');
    container.classList.remove('is-open');
    if (restoreFocus) trigger.focus();
  };

  const openMenu = () => {
    registerActivePopover(close);
    renderMenu();
    open = true;
    menu.classList.remove('hidden');
    trigger.setAttribute('aria-expanded', 'true');
    container.classList.add('is-open');
  };

  const renderMenu = () => {
    const frag = document.createDocumentFragment();
    for (const opt of options) {
      const btn = el('button', 'ti-dropdown-option');
      btn.type = 'button';
      btn.setAttribute('role', 'option');
      btn.setAttribute('aria-selected', String(opt.value === value));

      const left = el('span', 'ti-select-trigger-left');
      if (opt.color) {
        const dot = el('span', 'ti-select-dot');
        dot.style.background = opt.color;
        left.append(dot);
      }
      left.append(el('span', 'ti-dropdown-option-label', opt.label));
      btn.append(left);
      if (opt.value === value) {
        btn.append(iconEl('check', 'ti-dropdown-check'));
      }

      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        const changed = value !== opt.value;
        value = opt.value;
        syncTrigger();
        close();
        if (changed) onChange(opt.value, opt.label);
      });
      frag.append(btn);
    }
    menu.replaceChildren(frag);
  };

  trigger.addEventListener('click', (e) => {
    e.stopPropagation();
    if (open) {
      close();
      return;
    }
    openMenu();
  });

  const onDocClick = (e: MouseEvent) => {
    if (!open) return;
    const target = e.target as Node | null;
    if (target && container.contains(target)) return;
    close();
  };
  document.addEventListener('click', onDocClick);

  const moveFocus = (delta: number, toEdge?: 'start' | 'end') => {
    const items = Array.from(menu.querySelectorAll<HTMLButtonElement>('[role="option"]'));
    if (items.length === 0) return;
    if (toEdge === 'start') {
      items[0].focus();
      return;
    }
    if (toEdge === 'end') {
      items[items.length - 1].focus();
      return;
    }
    const curIdx = items.indexOf(document.activeElement as HTMLButtonElement);
    const nextIdx = curIdx < 0 ? 0 : (curIdx + delta + items.length) % items.length;
    items[nextIdx].focus();
  };

  trigger.addEventListener('keydown', (e) => {
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      if (!open) openMenu();
      moveFocus(e.key === 'ArrowDown' ? 1 : -1, e.key === 'ArrowDown' ? 'start' : 'end');
    }
  });

  menu.addEventListener('keydown', (e) => {
    if (!open) return;
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      moveFocus(1);
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      moveFocus(-1);
    } else if (e.key === 'Home') {
      e.preventDefault();
      moveFocus(0, 'start');
    } else if (e.key === 'End') {
      e.preventDefault();
      moveFocus(0, 'end');
    }
  });

  const onDocKeydown = (e: KeyboardEvent) => {
    if (!open || e.key !== 'Escape') return;
    e.preventDefault();
    e.stopPropagation();
    close(true);
  };
  document.addEventListener('keydown', onDocKeydown);

  return {
    setOptions(nextOptions, selectedValue) {
      options = nextOptions;
      if (selectedValue !== undefined) {
        value = nextOptions.some((o) => o.value === selectedValue)
          ? selectedValue
          : (nextOptions[0]?.value ?? '');
      } else if (!nextOptions.some((o) => o.value === value)) {
        value = nextOptions[0]?.value ?? '';
      }
      syncTrigger();
      if (open) renderMenu();
    },
    setValue(nextValue) {
      value = options.some((o) => o.value === nextValue)
        ? nextValue
        : (options[0]?.value ?? '');
      syncTrigger();
      if (open) renderMenu();
    },
    getValue: () => value,
    isOpen: () => open,
    close,
    setOnChange(handler) {
      onChange = handler;
    },
    destroy() {
      close();
      document.removeEventListener('click', onDocClick);
      document.removeEventListener('keydown', onDocKeydown);
    },
  };
}

export interface TimePickerController {
  getValue(): string;
  setValue(hhmm: string): void;
  isValid(): boolean;
  isOpen(): boolean;
  close(): void;
  destroy(): void;
}

function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

function parseTimeInput(raw: string): string | null {
  const trimmed = raw.trim();
  const colonMatch = /^(\d{1,2}):(\d{2})$/.exec(trimmed);
  if (colonMatch) {
    const h = Number(colonMatch[1]);
    const m = Number(colonMatch[2]);
    if (h >= 0 && h <= 23 && m >= 0 && m <= 59) return `${pad2(h)}:${pad2(m)}`;
    return null;
  }
  if (/^\d{3}$/.test(trimmed)) {
    const h = Number(trimmed.slice(0, 1));
    const m = Number(trimmed.slice(1, 3));
    if (h >= 0 && h <= 9 && m >= 0 && m <= 59) return `${pad2(h)}:${pad2(m)}`;
    return null;
  }
  if (/^\d{4}$/.test(trimmed)) {
    const h = Number(trimmed.slice(0, 2));
    const m = Number(trimmed.slice(2, 4));
    if (h >= 0 && h <= 23 && m >= 0 && m <= 59) return `${pad2(h)}:${pad2(m)}`;
    return null;
  }
  return null;
}

/** Creates a themed HH:MM picker popover with scrollable hour and minute columns plus direct typing. */
export function createTimePickerField(
  container: HTMLElement,
  ariaLabel: string,
): TimePickerController {
  let value = '09:00';
  let valid = true;
  let open = false;

  container.classList.add('ti-time-wrap');
  container.replaceChildren();

  const input = el('input', 'ti-time-input');
  input.type = 'text';
  input.inputMode = 'numeric';
  input.maxLength = 5;
  input.placeholder = 'HH:MM';
  input.setAttribute('aria-label', ariaLabel);
  input.value = value;

  const iconBtn = el('button', 'ti-time-icon-btn');
  iconBtn.type = 'button';
  iconBtn.setAttribute('aria-label', `Pick ${ariaLabel.toLowerCase()}`);
  iconBtn.append(iconEl('schedule'));

  const menu = el('div', 'ti-time-popover hidden');
  menu.setAttribute('role', 'dialog');
  menu.setAttribute('aria-label', ariaLabel);

  const hourCol = el('div', 'ti-time-col');
  const minCol = el('div', 'ti-time-col');
  menu.append(hourCol, minCol);
  container.append(input, iconBtn, menu);

  const parseParts = (): [number, number] => {
    const m = /^(\d{1,2}):(\d{2})$/.exec(value.trim());
    if (!m) return [9, 0];
    return [Math.min(23, Math.max(0, Number(m[1]))), Math.min(59, Math.max(0, Number(m[2])))];
  };

  const close = () => {
    if (!open) return;
    open = false;
    clearActivePopover(close);
    menu.classList.add('hidden');
    container.classList.remove('is-open');
  };

  const renderMenu = () => {
    const [curH, curM] = parseParts();
    const hourFrag = document.createDocumentFragment();
    const minFrag = document.createDocumentFragment();

    for (let h = 0; h < 24; h++) {
      const btn = el('button', 'ti-time-opt', pad2(h));
      btn.type = 'button';
      btn.dataset.hour = String(h);
      btn.setAttribute('aria-selected', String(h === curH));
      hourFrag.append(btn);
    }

    for (let m = 0; m < 60; m++) {
      const btn = el('button', 'ti-time-opt', pad2(m));
      btn.type = 'button';
      btn.dataset.minute = String(m);
      btn.setAttribute('aria-selected', String(m === curM));
      minFrag.append(btn);
    }

    hourCol.replaceChildren(hourFrag);
    minCol.replaceChildren(minFrag);

    requestAnimationFrame(() => {
      if (!open) return;
      hourCol.querySelector<HTMLElement>('[aria-selected="true"]')?.scrollIntoView({ block: 'center' });
      minCol.querySelector<HTMLElement>('[aria-selected="true"]')?.scrollIntoView({ block: 'center' });
    });
  };

  hourCol.addEventListener('mousedown', (e) => {
    const btn = (e.target as HTMLElement | null)?.closest<HTMLButtonElement>('[data-hour]');
    if (!btn) return;
    e.preventDefault();
    e.stopPropagation();
    const [, curM] = parseParts();
    value = `${pad2(Number(btn.dataset.hour))}:${pad2(curM)}`;
    valid = true;
    input.value = value;
    hourCol.querySelectorAll('[aria-selected="true"]').forEach((node) => node.setAttribute('aria-selected', 'false'));
    btn.setAttribute('aria-selected', 'true');
  });

  minCol.addEventListener('mousedown', (e) => {
    const btn = (e.target as HTMLElement | null)?.closest<HTMLButtonElement>('[data-minute]');
    if (!btn) return;
    e.preventDefault();
    e.stopPropagation();
    const [curH] = parseParts();
    value = `${pad2(curH)}:${pad2(Number(btn.dataset.minute))}`;
    valid = true;
    input.value = value;
    close();
  });

  const toggle = () => {
    if (open) {
      close();
      return;
    }
    registerActivePopover(close);
    open = true;
    renderMenu();
    menu.classList.remove('hidden');
    container.classList.add('is-open');
  };

  iconBtn.addEventListener('click', (e) => {
    e.stopPropagation();
    toggle();
  });
  input.addEventListener('focus', () => {
    if (!open) toggle();
  });
  input.addEventListener('input', () => {
    const parsed = parseTimeInput(input.value);
    if (parsed !== null) {
      value = parsed;
      valid = true;
      if (open) renderMenu();
    } else {
      valid = false;
    }
  });
  input.addEventListener('change', () => {
    const parsed = parseTimeInput(input.value);
    if (parsed !== null) {
      value = parsed;
      valid = true;
      input.value = parsed;
      if (open) renderMenu();
    } else {
      valid = false;
    }
  });

  const onDocClick = (e: MouseEvent) => {
    if (!open) return;
    const target = e.target as Node | null;
    if (target && container.contains(target)) return;
    close();
  };
  const onDocKeydown = (e: KeyboardEvent) => {
    if (!open || e.key !== 'Escape') return;
    e.preventDefault();
    e.stopPropagation();
    close();
  };
  document.addEventListener('click', onDocClick);
  document.addEventListener('keydown', onDocKeydown);

  return {
    getValue: () => value,
    setValue: (hhmm) => {
      const parsed = parseTimeInput(hhmm);
      value = parsed ?? hhmm;
      valid = parsed !== null;
      input.value = value;
      if (open) renderMenu();
    },
    isValid: () => valid,
    isOpen: () => open,
    close,
    destroy: () => {
      close();
      document.removeEventListener('click', onDocClick);
      document.removeEventListener('keydown', onDocKeydown);
    },
  };
}
