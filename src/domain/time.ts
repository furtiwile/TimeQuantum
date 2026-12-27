import type { ViewTab } from './types';

function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

export function toLogicalDate(epochMs: number, startOfNextDayDiffMs = 0): Date {
  return new Date(epochMs - startOfNextDayDiffMs);
}

const DAY_KEY_HOUR_CACHE_MAX = 32768;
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
  const y = Number(monthKey.slice(0, 4));
  const m = Number(monthKey.slice(5, 7));
  const d = new Date(y, m - 1 - months, 1);
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}`;
}

export function parseDayKey(dayKey: string): Date {
  const y = Number(dayKey.slice(0, 4));
  const m = Number(dayKey.slice(5, 7));
  const d = Number(dayKey.slice(8, 10));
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
  if (dayKey.length < 10 || dayKey[4] !== '-' || dayKey[7] !== '-') return dayKey;
  return `${dayKey.slice(8, 10)}/${dayKey.slice(5, 7)}/${dayKey.slice(2, 4)}`;
}

/** Formats a `YYYY-MM-DD` key as `dd/mm`. */
export function formatShortDate(dayKey: string): string {
  if (dayKey.length < 10 || dayKey[4] !== '-' || dayKey[7] !== '-') return dayKey;
  return `${dayKey.slice(8, 10)}/${dayKey.slice(5, 7)}`;
}

/** Formats a `YYYY-MM` key as `mm/yy`. */
export function formatDisplayMonth(monthKey: string): string {
  if (monthKey.length < 7 || monthKey[4] !== '-') return monthKey;
  return `${monthKey.slice(5, 7)}/${monthKey.slice(2, 4)}`;
}

const DAY_MIDNIGHT_CACHE_MAX = 4096;
const dayMidnightCache = new Map<string, { midnightMs: number; nextMidnightMs: number; utcMidnightMs: number }>();

function getDayMidnightInfo(dayKey: string) {
  let info = dayMidnightCache.get(dayKey);
  if (info) return info;
  const y = Number(dayKey.slice(0, 4));
  const m = Number(dayKey.slice(5, 7));
  const d = Number(dayKey.slice(8, 10));
  const midnightMs = new Date(y, m - 1, d, 0, 0, 0, 0).getTime();
  const nextMidnightMs = new Date(y, m - 1, d + 1, 0, 0, 0, 0).getTime();
  const utcMidnightMs = Date.UTC(y, m - 1, d);
  info = { midnightMs, nextMidnightMs, utcMidnightMs };
  if (dayMidnightCache.size >= DAY_MIDNIGHT_CACHE_MAX) dayMidnightCache.clear();
  dayMidnightCache.set(dayKey, info);
  return info;
}

/** Wall-clock minutes elapsed since `dayKey`'s local midnight (DST-safe). */
export function minuteOfDay(epochMs: number, dayKey: string): number {
  const info = getDayMidnightInfo(dayKey);
  if (
    info.nextMidnightMs - info.midnightMs === 86_400_000 &&
    epochMs >= info.midnightMs &&
    epochMs < info.nextMidnightMs
  ) {
    return (epochMs - info.midnightMs) / 60_000;
  }
  const d = new Date(epochMs);
  const dayDiff = Math.round(
    (Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()) - info.utcMidnightMs) / 86_400_000,
  );
  return dayDiff * 1440 + d.getHours() * 60 + d.getMinutes() + d.getSeconds() / 60 + d.getMilliseconds() / 60_000;
}

const RANGE_DAYS_CACHE_MAX = 64;
const rangeDaysCache = new Map<string, { current: string[]; previous: string[] }>();

export function getRangeDays(tab: ViewTab, anchorDay: string): { current: string[]; previous: string[] } {
  const cacheKey = `${tab}\0${anchorDay}`;
  const cached = rangeDaysCache.get(cacheKey);
  if (cached) {
    return { current: cached.current.slice(), previous: cached.previous.slice() };
  }

  let result: { current: string[]; previous: string[] };
  if (tab === 'today') {
    result = { current: [anchorDay], previous: [addDays(anchorDay, -1)] };
  } else if (tab === 'week') {
    const current: string[] = [];
    const previous: string[] = [];
    for (let i = 6; i >= 0; i--) current.push(addDays(anchorDay, -i));
    for (let i = 13; i >= 7; i--) previous.push(addDays(anchorDay, -i));
    result = { current, previous };
  } else {
    const y = Number(anchorDay.slice(0, 4));
    const m = Number(anchorDay.slice(5, 7));
    const monthDays = (year: number, month1Based: number): string[] => {
      const count = new Date(year, month1Based, 0).getDate();
      const prefix = `${year}-${pad2(month1Based)}-`;
      const out = new Array<string>(count);
      for (let d = 1; d <= count; d++) {
        out[d - 1] = `${prefix}${pad2(d)}`;
      }
      return out;
    };
    if (tab === 'year') {
      const yearDays = (year: number): string[] => {
        const out: string[] = [];
        for (let mo = 1; mo <= 12; mo++) {
          const days = monthDays(year, mo);
          for (let j = 0; j < days.length; j++) out.push(days[j]);
        }
        return out;
      };
      result = { current: yearDays(y), previous: yearDays(y - 1) };
    } else {
      const prev = new Date(y, m - 2, 1);
      result = {
        current: monthDays(y, m),
        previous: monthDays(prev.getFullYear(), prev.getMonth() + 1),
      };
    }
  }

  if (rangeDaysCache.size >= RANGE_DAYS_CACHE_MAX) rangeDaysCache.clear();
  rangeDaysCache.set(cacheKey, result);
  return { current: result.current.slice(), previous: result.previous.slice() };
}
