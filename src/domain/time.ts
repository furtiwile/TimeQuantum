import type { ViewTab } from './types';

function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

export function toLogicalDate(epochMs: number, startOfNextDayDiffMs = 0): Date {
  return new Date(epochMs - startOfNextDayDiffMs);
}

const DAY_KEY_HOUR_CACHE_MAX = 4096;
const dayKeyHourCache = new Map<number, string>();

export function formatDayKey(epochMs: number, startOfNextDayDiffMs = 0): string {
  const shiftedMs = epochMs - startOfNextDayDiffMs;
  const hourBucket = Math.floor(shiftedMs / 3_600_000);
  const cached = dayKeyHourCache.get(hourBucket);
  if (cached !== undefined) return cached;

  const startDate = new Date(hourBucket * 3_600_000);
  const key = `${startDate.getFullYear()}-${pad2(startDate.getMonth() + 1)}-${pad2(startDate.getDate())}`;
  const endDate = new Date((hourBucket + 1) * 3_600_000 - 1);
  if (
    endDate.getFullYear() === startDate.getFullYear() &&
    endDate.getMonth() === startDate.getMonth() &&
    endDate.getDate() === startDate.getDate()
  ) {
    if (dayKeyHourCache.size >= DAY_KEY_HOUR_CACHE_MAX) dayKeyHourCache.clear();
    dayKeyHourCache.set(hourBucket, key);
    return key;
  }

  const d = new Date(shiftedMs);
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
}

export function formatMonthKey(epochMs: number, startOfNextDayDiffMs = 0): string {
  return formatDayKey(epochMs, startOfNextDayDiffMs).slice(0, 7);
}

export function subtractMonths(monthKey: string, months: number): string {
  const [y, m] = monthKey.split('-').map(Number);
  const d = new Date(y, m - 1 - months, 1);
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}`;
}

export function parseDayKey(dayKey: string): Date {
  const [y, m, d] = dayKey.split('-').map(Number);
  return new Date(y, m - 1, d, 0, 0, 0, 0);
}

export function addDays(dayKey: string, delta: number): string {
  const d = parseDayKey(dayKey);
  d.setDate(d.getDate() + delta);
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
}

export function formatClockFromMinutes(min: number): string {
  const wrapped = ((Math.round(min) % 1440) + 1440) % 1440;
  return `${pad2(Math.floor(wrapped / 60))}:${pad2(wrapped % 60)}`;
}

export function formatClockTime(epochSec: number): string {
  const d = new Date(epochSec * 1000);
  return `${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
}

export function formatHoursMinutes(sec: number): string {
  const totalMin = Math.round(sec / 60);
  return `${pad2(Math.floor(totalMin / 60))}:${pad2(totalMin % 60)}`;
}

export function formatDurationMinutes(minutes: number): string {
  const rounded = Math.round(minutes);
  const h = Math.floor(rounded / 60);
  const m = rounded % 60;
  if (h <= 0) return `${m}m`;
  if (m === 0) return `${h}h`;
  return `${h}h ${m}m`;
}

export function formatDurationSeconds(sec: number): string {
  return formatDurationMinutes(sec / 60);
}

export function formatIsoLocalTimestamp(epochMs: number): string {
  const d = new Date(epochMs);
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())} ${pad2(d.getHours())}:${pad2(d.getMinutes())}:${pad2(d.getSeconds())}`;
}

/** Formats a `YYYY-MM-DD` key as `dd/mm/yy`. */
export function formatDisplayDate(dayKey: string): string {
  const parts = dayKey.split('-');
  if (parts.length !== 3) return dayKey;
  return `${parts[2]}/${parts[1]}/${parts[0].slice(-2)}`;
}

/** Formats a `YYYY-MM-DD` key as `dd/mm`. */
export function formatShortDate(dayKey: string): string {
  const parts = dayKey.split('-');
  if (parts.length !== 3) return dayKey;
  return `${parts[2]}/${parts[1]}`;
}

/** Formats a `YYYY-MM` key as `mm/yy`. */
export function formatDisplayMonth(monthKey: string): string {
  const parts = monthKey.split('-');
  if (parts.length < 2) return monthKey;
  return `${parts[1]}/${parts[0].slice(-2)}`;
}

/** Wall-clock minutes elapsed since `dayKey`'s local midnight (DST-safe). */
export function minuteOfDay(epochMs: number, dayKey: string): number {
  const d = new Date(epochMs);
  const parts = dayKey.split('-').map(Number);
  const dayDiff = Math.round(
    (Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()) - Date.UTC(parts[0], parts[1] - 1, parts[2])) / 86_400_000,
  );
  return dayDiff * 1440 + d.getHours() * 60 + d.getMinutes() + d.getSeconds() / 60 + d.getMilliseconds() / 60000;
}

export function getRangeDays(tab: ViewTab, anchorDay: string): { current: string[]; previous: string[] } {
  if (tab === 'today') {
    return { current: [anchorDay], previous: [addDays(anchorDay, -1)] };
  }
  if (tab === 'week') {
    const current: string[] = [];
    const previous: string[] = [];
    for (let i = 6; i >= 0; i--) current.push(addDays(anchorDay, -i));
    for (let i = 13; i >= 7; i--) previous.push(addDays(anchorDay, -i));
    return { current, previous };
  }

  const [y, m] = anchorDay.split('-').map(Number);
  const monthDays = (year: number, month1Based: number): string[] => {
    const count = new Date(year, month1Based, 0).getDate();
    const out: string[] = [];
    for (let d = 1; d <= count; d++) {
      out.push(`${year}-${pad2(month1Based)}-${pad2(d)}`);
    }
    return out;
  };
  if (tab === 'year') {
    const yearDays = (year: number): string[] => {
      const out: string[] = [];
      for (let mo = 1; mo <= 12; mo++) out.push(...monthDays(year, mo));
      return out;
    };
    return { current: yearDays(y), previous: yearDays(y - 1) };
  }
  const prev = new Date(y, m - 2, 1);
  return {
    current: monthDays(y, m),
    previous: monthDays(prev.getFullYear(), prev.getMonth() + 1),
  };
}
