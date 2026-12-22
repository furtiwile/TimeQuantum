import { formatDisplayDate } from '../../domain/time';
import { $, el, iconEl } from './dom';

const MONTH_NAMES = [
  'January', 'February', 'March', 'April', 'May', 'June',
  'July', 'August', 'September', 'October', 'November', 'December',
];
const WEEKDAYS = ['Mo', 'Tu', 'We', 'Th', 'Fr', 'Sa', 'Su'];

function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

function toKey(y: number, m0: number, d: number): string {
  return `${y}-${pad2(m0 + 1)}-${pad2(d)}`;
}

export interface DatePickerOptions {
  anchorBtn: HTMLElement;
  popoverEl: HTMLElement;
  getState: () => { anchorDay: string; todayStr: string; selectedDays: Set<string> };
  onSelectDay: (dayKey: string) => void;
}

export interface DatePickerController {
  toggle(): void;
  close(): void;
  isOpen(): boolean;
}

/** Manages the interactive month calendar popover highlighting the active date or range. */
export function createDatePickerPopover(opts: DatePickerOptions): DatePickerController {
  let viewYear = 0;
  let viewMonth0 = 0;
  let open = false;

  const syncViewToAnchor = () => {
    const [y, m] = opts.getState().anchorDay.split('-').map(Number);
    viewYear = Number.isFinite(y) ? y : new Date().getFullYear();
    viewMonth0 = Number.isFinite(m) ? m - 1 : new Date().getMonth();
  };

  const close = () => {
    if (!open) return;
    open = false;
    opts.popoverEl.classList.add('hidden');
    opts.anchorBtn.setAttribute('aria-expanded', 'false');
  };

  const render = () => {
    const { anchorDay, todayStr, selectedDays } = opts.getState();
    opts.popoverEl.replaceChildren();

    const head = el('div', 'ti-cal-head');
    const prevBtn = el('button', 'btn-icon ti-cal-nav');
    prevBtn.type = 'button';
    prevBtn.setAttribute('aria-label', 'Previous month');
    prevBtn.append(iconEl('chevron_left'));
    prevBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      viewMonth0 -= 1;
      if (viewMonth0 < 0) {
        viewMonth0 = 11;
        viewYear -= 1;
      }
      render();
    });

    const nextBtn = el('button', 'btn-icon ti-cal-nav');
    nextBtn.type = 'button';
    nextBtn.setAttribute('aria-label', 'Next month');
    nextBtn.append(iconEl('chevron_right'));
    nextBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      viewMonth0 += 1;
      if (viewMonth0 > 11) {
        viewMonth0 = 0;
        viewYear += 1;
      }
      render();
    });

    const title = el('span', 'ti-cal-title', `${MONTH_NAMES[viewMonth0]} ${viewYear}`);
    head.append(prevBtn, title, nextBtn);

    const grid = el('div', 'ti-cal-grid');
    for (const w of WEEKDAYS) {
      grid.append(el('div', 'ti-cal-weekday', w));
    }

    const firstDay = new Date(viewYear, viewMonth0, 1);
    const startOffset = (firstDay.getDay() + 6) % 7;
    const daysInMonth = new Date(viewYear, viewMonth0 + 1, 0).getDate();
    const daysInPrevMonth = new Date(viewYear, viewMonth0, 0).getDate();

    const addCell = (y: number, m0: number, d: number, outside: boolean) => {
      const key = toKey(y, m0, d);
      const classes = ['ti-cal-day'];
      if (outside) classes.push('ti-cal-day--outside');
      if (selectedDays.has(key)) classes.push('ti-cal-day--in-range');
      if (key === anchorDay) classes.push('ti-cal-day--anchor');
      if (key === todayStr) classes.push('ti-cal-day--today');

      const btn = el('button', classes.join(' '), String(d));
      btn.type = 'button';
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        opts.onSelectDay(key);
        close();
      });
      grid.append(btn);
    };

    for (let i = startOffset - 1; i >= 0; i--) {
      const pm = viewMonth0 === 0 ? 11 : viewMonth0 - 1;
      const py = viewMonth0 === 0 ? viewYear - 1 : viewYear;
      addCell(py, pm, daysInPrevMonth - i, true);
    }
    for (let d = 1; d <= daysInMonth; d++) {
      addCell(viewYear, viewMonth0, d, false);
    }
    const trailing = (7 - ((startOffset + daysInMonth) % 7)) % 7;
    for (let d = 1; d <= trailing; d++) {
      const nm = viewMonth0 === 11 ? 0 : viewMonth0 + 1;
      const ny = viewMonth0 === 11 ? viewYear + 1 : viewYear;
      addCell(ny, nm, d, true);
    }

    const foot = el('div', 'ti-cal-foot');
    const todayBtn = el('button', 'btn-text ti-cal-today-btn', 'Jump to today');
    todayBtn.type = 'button';
    todayBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      opts.onSelectDay(todayStr);
      close();
    });
    foot.append(todayBtn);

    opts.popoverEl.append(head, grid, foot);
  };

  const toggle = () => {
    if (open) {
      close();
      return;
    }
    syncViewToAnchor();
    open = true;
    render();
    opts.popoverEl.classList.remove('hidden');
    opts.anchorBtn.setAttribute('aria-expanded', 'true');
  };

  document.addEventListener('click', (e) => {
    if (!open) return;
    const target = e.target as Node | null;
    if (target && (opts.popoverEl.contains(target) || opts.anchorBtn.contains(target))) return;
    close();
  });

  document.addEventListener('keydown', (e) => {
    if (!open || e.key !== 'Escape') return;
    e.preventDefault();
    e.stopPropagation();
    close();
  });

  return {
    toggle,
    close,
    isOpen: () => open,
  };
}

export interface DialogDateField {
  getDayKey(): string;
  setDayKey(dayKey: string, todayStr: string): void;
  setOnChange(handler: (dayKey: string) => void): void;
  close(): void;
}

/** Lazily binds a reusable calendar popover to a button/label/popover set inside a dialog. */
export function createDialogDateField(
  buttonId: string,
  labelId: string,
  popoverId: string,
): DialogDateField {
  let dayKey = '';
  let todayStr = '';
  let onChange: (nextDayKey: string) => void = () => {};
  let picker: DatePickerController | null = null;

  const ensurePicker = () => {
    if (picker) return picker;
    const anchorBtn = $<HTMLButtonElement>(buttonId);
    const popoverEl = $(popoverId);
    picker = createDatePickerPopover({
      anchorBtn,
      popoverEl,
      getState: () => ({
        anchorDay: dayKey,
        todayStr,
        selectedDays: new Set(dayKey ? [dayKey] : []),
      }),
      onSelectDay: (next) => {
        dayKey = next;
        $(labelId).textContent = formatDisplayDate(next);
        onChange(next);
      },
    });
    anchorBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      picker?.toggle();
    });
    return picker;
  };

  return {
    getDayKey: () => dayKey,
    setDayKey: (next, today) => {
      ensurePicker();
      dayKey = next;
      todayStr = today;
      $(labelId).textContent = formatDisplayDate(next);
    },
    setOnChange: (handler) => {
      onChange = handler;
    },
    close: () => picker?.close(),
  };
}
