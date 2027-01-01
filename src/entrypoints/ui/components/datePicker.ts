import { formatDisplayDate } from '../../../domain/time';
import { $, el, iconEl } from '../core/dom';
import { clearActivePopover, registerActivePopover } from './customControls';

const MONTH_NAMES = [
  'January', 'February', 'March', 'April', 'May', 'June',
  'July', 'August', 'September', 'October', 'November', 'December',
];
const SHORT_MONTH_NAMES = [
  'Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun',
  'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec',
];
const WEEKDAYS = ['Mo', 'Tu', 'We', 'Th', 'Fr', 'Sa', 'Su'];

type PickerMode = 'day' | 'month' | 'year';

function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

function toKey(y: number, m0: number, d: number): string {
  return `${y}-${pad2(m0 + 1)}-${pad2(d)}`;
}

export interface DatePickerOptions {
  anchorBtn: HTMLElement;
  popoverEl: HTMLElement;
  getState: () => {
    anchorDay: string;
    todayStr: string;
    selectedDays: Set<string>;
    preferredMode?: PickerMode;
  };
  onSelectDay: (dayKey: string) => void;
}

export interface DatePickerController {
  toggle(): void;
  close(): void;
  isOpen(): boolean;
  destroy(): void;
}

/** Manages the interactive month calendar popover highlighting the active date or range. */
export function createDatePickerPopover(opts: DatePickerOptions): DatePickerController {
  let viewYear = 0;
  let viewMonth0 = 0;
  let yearPageStart = 0;
  let mode: PickerMode = 'day';
  let open = false;

  const syncViewToAnchor = () => {
    const st = opts.getState();
    const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(st.anchorDay);
    const now = new Date();
    const y = match ? Number(match[1]) : now.getFullYear();
    const m = match ? Number(match[2]) : now.getMonth() + 1;
    viewYear = y > 0 ? y : now.getFullYear();
    viewMonth0 = m >= 1 && m <= 12 ? m - 1 : now.getMonth();
    yearPageStart = Math.floor(viewYear / 12) * 12;
    mode = st.preferredMode || 'day';
  };

  const close = () => {
    if (!open) return;
    open = false;
    clearActivePopover(close);
    opts.popoverEl.classList.add('hidden');
    opts.anchorBtn.setAttribute('aria-expanded', 'false');
  };

  const render = () => {
    const { anchorDay, todayStr, selectedDays, preferredMode } = opts.getState();
    const anchorYear = Number(anchorDay.slice(0, 4));
    const anchorMonth = anchorDay.slice(0, 7);
    const todayYear = Number(todayStr.slice(0, 4));
    const todayMonth = todayStr.slice(0, 7);
    opts.popoverEl.replaceChildren();

    const head = el('div', 'ti-cal-head');
    const prevBtn = el('button', 'btn-icon ti-cal-nav');
    prevBtn.type = 'button';
    prevBtn.setAttribute('aria-label', mode === 'day' ? 'Previous month' : mode === 'month' ? 'Previous year' : 'Previous 12 years');
    prevBtn.append(iconEl('chevron_left'));
    prevBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      if (mode === 'day') {
        viewMonth0 -= 1;
        if (viewMonth0 < 0) {
          viewMonth0 = 11;
          viewYear -= 1;
        }
      } else if (mode === 'month') {
        viewYear -= 1;
      } else {
        yearPageStart -= 12;
      }
      render();
    });

    const nextBtn = el('button', 'btn-icon ti-cal-nav');
    nextBtn.type = 'button';
    nextBtn.setAttribute('aria-label', mode === 'day' ? 'Next month' : mode === 'month' ? 'Next year' : 'Next 12 years');
    nextBtn.append(iconEl('chevron_right'));
    nextBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      if (mode === 'day') {
        viewMonth0 += 1;
        if (viewMonth0 > 11) {
          viewMonth0 = 0;
          viewYear += 1;
        }
      } else if (mode === 'month') {
        viewYear += 1;
      } else {
        yearPageStart += 12;
      }
      render();
    });

    const titleText =
      mode === 'day'
        ? `${MONTH_NAMES[viewMonth0]} ${viewYear}`
        : mode === 'month'
          ? String(viewYear)
          : `${yearPageStart} – ${yearPageStart + 11}`;
    const titleBtn = el('button', 'ti-cal-title-btn', titleText);
    titleBtn.type = 'button';
    titleBtn.title = mode === 'day' ? 'Switch to month view' : mode === 'month' ? 'Switch to year view' : 'Back to day view';
    titleBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      if (mode === 'day') {
        mode = 'month';
      } else if (mode === 'month') {
        yearPageStart = Math.floor(viewYear / 12) * 12;
        mode = 'year';
      } else {
        mode = 'day';
      }
      render();
    });
    head.append(prevBtn, titleBtn, nextBtn);

    const grid = el('div', mode === 'day' ? 'ti-cal-grid' : 'ti-cal-grid ti-cal-grid-3');
    const gridFrag = document.createDocumentFragment();

    if (mode === 'month') {
      SHORT_MONTH_NAMES.forEach((name, m0) => {
        const mKey = `${viewYear}-${pad2(m0 + 1)}`;
        const classes = ['ti-cal-day', 'ti-cal-cell-lg'];
        if (mKey === anchorMonth) classes.push('ti-cal-day--anchor');
        if (mKey === todayMonth) classes.push('ti-cal-day--today');
        const btn = el('button', classes.join(' '), name);
        btn.type = 'button';
        btn.addEventListener('click', (e) => {
          e.stopPropagation();
          viewMonth0 = m0;
          if (preferredMode === 'month') {
            opts.onSelectDay(`${mKey}-01`);
            close();
          } else {
            mode = 'day';
            render();
          }
        });
        gridFrag.append(btn);
      });
    } else if (mode === 'year') {
      for (let i = 0; i < 12; i++) {
        const y = yearPageStart + i;
        const classes = ['ti-cal-day', 'ti-cal-cell-lg'];
        if (y === anchorYear) classes.push('ti-cal-day--anchor');
        if (y === todayYear) classes.push('ti-cal-day--today');
        const btn = el('button', classes.join(' '), String(y));
        btn.type = 'button';
        btn.addEventListener('click', (e) => {
          e.stopPropagation();
          viewYear = y;
          if (preferredMode === 'year') {
            opts.onSelectDay(`${y}-01-01`);
            close();
          } else {
            mode = 'month';
            render();
          }
        });
        gridFrag.append(btn);
      }
    } else {
      for (const w of WEEKDAYS) {
        gridFrag.append(el('div', 'ti-cal-weekday', w));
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
        gridFrag.append(btn);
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
    }
    grid.append(gridFrag);

    const foot = el('div', 'ti-cal-foot');
    const todayBtn = el('button', 'btn-text ti-cal-today-btn', 'Jump to today');
    todayBtn.type = 'button';
    todayBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      if (todayStr) opts.onSelectDay(todayStr);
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
    registerActivePopover(close);
    syncViewToAnchor();
    open = true;
    render();
    opts.popoverEl.classList.remove('hidden');
    opts.anchorBtn.setAttribute('aria-expanded', 'true');
  };

  const onDocClick = (e: MouseEvent) => {
    if (!open) return;
    const target = e.target as Node | null;
    if (target && (opts.popoverEl.contains(target) || opts.anchorBtn.contains(target))) return;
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
    toggle,
    close,
    isOpen: () => open,
    destroy: () => {
      close();
      document.removeEventListener('click', onDocClick);
      document.removeEventListener('keydown', onDocKeydown);
    },
  };
}

export interface DialogDateField {
  getDayKey(): string;
  setDayKey(dayKey: string, todayStr: string): void;
  setOnChange(handler: (dayKey: string) => void): void;
  isOpen(): boolean;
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
    isOpen: () => Boolean(picker?.isOpen()),
    close: () => picker?.close(),
  };
}
