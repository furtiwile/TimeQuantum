import type { HostSnapshot, VisualToggles } from '../../domain/types';
import type { AnalyticsResult } from '../../domain/interfaces';
import { formatClockTime, formatHoursMinutes } from '../../domain/time';
import { $, SectionDiffer, el } from './dom';

const MONTH_SHORT = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

export function renderActivityLog(
  snapshot: HostSnapshot,
  res: AnalyticsResult,
  toggles: VisualToggles,
  differ: SectionDiffer,
): void {
  const hidden = !toggles.showChartActivityLog || snapshot.prefs.activeTab === 'habits';
  const logKey = hidden
    ? null
    : res.activityLog.map((e) => [
        e.dayKey,
        formatClockTime(e.startSec),
        e.kind === 'live' ? 'now' : formatClockTime(e.endSec),
        formatHoursMinutes(e.durationSec),
        e.title,
        e.projectName,
        e.projectColor,
        e.kind,
      ]);
  if (!differ.shouldUpdate('activityLog', logKey)) return;

  const host = $('tiActivityLog');
  if (hidden) {
    host.classList.add('hidden');
    host.replaceChildren();
    return;
  }
  host.classList.remove('hidden');
  host.replaceChildren();

  const head = el('div', 'ti-card-head');
  head.append(
    el('h2', '', 'Activity Breakdown'),
    el('span', 'chip text-sm', `${res.activityLog.length} entr${res.activityLog.length === 1 ? 'y' : 'ies'}`),
  );
  host.append(head);

  if (res.activityLog.length === 0) {
    host.append(el('p', 'text-muted text-sm', 'No timestamped sessions recorded in this period yet. Start tracking a task to populate this breakdown.'));
    return;
  }

  const wrap = el('div', 'ti-table-scroll');
  const table = el('table', 'ti-table');
  const headRow = el('tr');
  for (const label of ['Date', 'Time', 'Activity', 'Project', 'Type', 'Duration']) {
    headRow.append(el('th', label === 'Duration' ? 'ti-log-dur' : '', label));
  }
  const thead = el('thead');
  thead.append(headRow);
  table.append(thead);

  const tbody = el('tbody');
  let prevDay = '';
  for (const entry of res.activityLog) {
    const tr = el(
      'tr',
      entry.kind === 'break'
        ? 'ti-log-row--break'
        : entry.kind === 'idle'
          ? 'ti-log-row--idle'
          : entry.kind === 'live'
            ? 'ti-log-row--live'
            : '',
    );
    const dateTd = el('td');
    if (entry.dayKey !== prevDay) {
      prevDay = entry.dayKey;
      const [, mStr, dStr] = entry.dayKey.split('-');
      dateTd.append(
        el('div', 'ti-log-date-month', MONTH_SHORT[Math.max(0, Number(mStr) - 1)] || mStr),
        el('div', 'ti-log-date-day', String(Number(dStr))),
      );
    }
    const timeTd = el(
      'td',
      'ti-log-time',
      `${formatClockTime(entry.startSec)} – ${entry.kind === 'live' ? 'now' : formatClockTime(entry.endSec)}`,
    );
    const actTd = el('td');
    if (entry.kind === 'live') actTd.append(el('span', 'ti-live-dot'));
    actTd.append(document.createTextNode(entry.title));
    const projTd = el('td');
    if (entry.projectName !== '—') {
      const dot = el('span', 'ti-log-dot');
      dot.style.background = entry.projectColor;
      projTd.append(dot);
    }
    projTd.append(document.createTextNode(entry.projectName));
    const typeTd = el('td');
    typeTd.append(
      el('span', 'chip text-sm', entry.kind === 'work' ? 'Work' : entry.kind === 'live' ? 'Live' : entry.kind === 'break' ? 'Break' : 'Idle'),
    );
    tr.append(dateTd, timeTd, actTd, projTd, typeTd, el('td', 'ti-log-dur', formatHoursMinutes(entry.durationSec)));
    tbody.append(tr);
  }
  table.append(tbody);
  wrap.append(table);
  host.append(wrap);
}
