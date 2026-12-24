import type { HostSnapshot } from '../../../domain/types';
import type { ActivityLogEntry, AnalyticsResult } from '../../../domain/interfaces';
import {
  formatClockTime,
  formatDisplayDate,
  formatDurationSeconds,
  formatHoursMinutes,
  parseDayKey,
} from '../../../domain/time';
import { $, SectionDiffer, el, iconEl } from '../core/dom';

type ActivityFilterKind = 'all' | 'work' | 'break' | 'idle' | 'notes';

const FILTER_DEFS: ReadonlyArray<[ActivityFilterKind, string]> = [
  ['all', 'All'],
  ['work', 'Work'],
  ['break', 'Breaks'],
  ['idle', 'Idle'],
];

const WEEKDAY_SHORT = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

const INITIAL_VISIBLE_DAYS = 14;

let searchQuery = '';
let activeFilter: ActivityFilterKind = 'all';
let visibleDaysLimit = INITIAL_VISIBLE_DAYS;
let searchDebounceTimer: ReturnType<typeof setTimeout> | null = null;
const collapsedDays = new Set<string>();

function matchesActivityFilter(entry: ActivityLogEntry): boolean {
  if (activeFilter === 'work' && entry.kind !== 'work' && entry.kind !== 'live') return false;
  if (activeFilter === 'break' && entry.kind !== 'break') return false;
  if (activeFilter === 'idle' && entry.kind !== 'idle') return false;
  if (activeFilter === 'notes' && !entry.hasNotes) return false;

  const q = searchQuery.trim().toLowerCase();
  if (!q) return true;
  return (
    entry.title.toLowerCase().includes(q) ||
    (entry.parentTitle || '').toLowerCase().includes(q) ||
    entry.projectName.toLowerCase().includes(q)
  );
}

function groupByDay(entries: ActivityLogEntry[]): Array<{ dayKey: string; items: ActivityLogEntry[] }> {
  const map = new Map<string, ActivityLogEntry[]>();
  for (const e of entries) {
    const list = map.get(e.dayKey) || [];
    list.push(e);
    map.set(e.dayKey, list);
  }
  return Array.from(map.entries())
    .sort((a, b) => b[0].localeCompare(a[0]))
    .map(([dayKey, items]) => ({ dayKey, items }));
}

function buildEntryRow(
  entry: ActivityLogEntry,
  onOpenNotes: (entry: ActivityLogEntry) => void,
  onEditEntry: (entry: ActivityLogEntry) => void,
  mergePrevKey?: string,
  onMergeSessions?: (keyA: string, keyB: string) => void,
): HTMLTableRowElement {
  const kindCls =
    entry.kind === 'break'
      ? 'ti-log-row--break'
      : entry.kind === 'idle'
        ? 'ti-log-row--idle'
        : entry.kind === 'live'
          ? 'ti-log-row--live'
          : '';
  const tr = el('tr', [kindCls, entry.hasNotes ? 'ti-log-row--clickable' : ''].filter(Boolean).join(' '));
  if (entry.hasNotes) {
    tr.title = 'Click to view task notes';
    tr.addEventListener('click', () => onOpenNotes(entry));
  }

  const timeTd = el(
    'td',
    'ti-log-time',
    `${formatClockTime(entry.startSec)} – ${entry.kind === 'live' ? 'now' : formatClockTime(entry.endSec)}`,
  );
  const actTd = el('td');
  if (entry.parentTitle) {
    actTd.append(el('div', 'ti-parent-label', `${entry.parentTitle} →`));
  }
  if (entry.kind === 'live') actTd.append(el('span', 'ti-live-dot'));
  actTd.append(document.createTextNode(entry.title));
  if (entry.hasNotes) {
    const icon = el('span', 'material-icons ti-note-icon', 'description');
    icon.setAttribute('aria-hidden', 'true');
    actTd.append(icon);
  }

  const projTd = el('td');
  if (entry.projectName !== '—') {
    const dot = el('span', 'ti-log-dot');
    dot.style.background = entry.projectColor;
    projTd.append(dot);
  }
  projTd.append(document.createTextNode(entry.projectName));

  const typeTd = el('td');
  typeTd.append(
    el(
      'span',
      `ti-type-badge ti-type-badge--${entry.kind}`,
      entry.kind === 'work' ? 'Work' : entry.kind === 'live' ? 'Live' : entry.kind === 'break' ? 'Break' : 'Idle',
    ),
  );

  const actionsTd = el('td', 'ti-row-actions');
  if (mergePrevKey && entry.sessionKey && onMergeSessions) {
    const mergeBtn = el('button', 'btn-icon');
    mergeBtn.type = 'button';
    mergeBtn.title = 'Merge with previous identical session';
    mergeBtn.setAttribute('aria-label', 'Merge with previous session');
    mergeBtn.append(iconEl('call_merge'));
    mergeBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      onMergeSessions(mergePrevKey, entry.sessionKey);
    });
    actionsTd.append(mergeBtn);
  }
  if (entry.kind === 'work' || entry.kind === 'break') {
    const isDerivedBreak = entry.kind === 'break' && !entry.sessionKey;
    const editBtn = el('button', 'btn-icon');
    editBtn.type = 'button';
    editBtn.title = isDerivedBreak ? 'Fill or edit gap' : 'Edit entry';
    editBtn.setAttribute('aria-label', isDerivedBreak ? 'Fill or edit gap' : 'Edit entry');
    editBtn.append(iconEl(isDerivedBreak ? 'add_circle_outline' : 'edit'));
    editBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      onEditEntry(entry);
    });
    actionsTd.append(editBtn);
  }

  tr.append(timeTd, actTd, projTd, typeTd, el('td', 'ti-log-dur', formatHoursMinutes(entry.durationSec)), actionsTd);
  return tr;
}

function renderGroupedList(
  container: HTMLElement,
  badge: HTMLElement,
  allEntries: ActivityLogEntry[],
  onOpenNotes: (entry: ActivityLogEntry) => void,
  onEditEntry: (entry: ActivityLogEntry) => void,
  onMergeSessions?: (keyA: string, keyB: string) => void,
): void {
  const filtered = allEntries.filter(matchesActivityFilter);
  badge.textContent =
    filtered.length === allEntries.length
      ? `${allEntries.length} entr${allEntries.length === 1 ? 'y' : 'ies'}`
      : `${filtered.length} / ${allEntries.length}`;

  container.replaceChildren();
  if (filtered.length === 0) {
    const msg =
      allEntries.length === 0
        ? 'No timestamped sessions recorded in this month yet. Start tracking a task to populate this breakdown.'
        : 'No activities match the current search or filter.';
    const empty = el('p', 'text-muted text-sm', msg);
    empty.style.padding = '16px';
    empty.style.margin = '0';
    container.append(empty);
    return;
  }

  const groups = groupByDay(filtered);
  const shownGroups = searchQuery.trim() ? groups : groups.slice(0, visibleDaysLimit);
  for (const { dayKey, items } of shownGroups) {
    const groupEl = el('div', 'ti-day-group');
    const isCollapsed = collapsedDays.has(dayKey);
    const workSec = items.filter((e) => e.kind === 'work' || e.kind === 'live').reduce((s, e) => s + e.durationSec, 0);
    const breakSec = items.filter((e) => e.kind === 'break').reduce((s, e) => s + e.durationSec, 0);
    const weekday = WEEKDAY_SHORT[parseDayKey(dayKey).getDay()] || '';

    const headerBtn = el('button', 'ti-day-header');
    headerBtn.type = 'button';
    headerBtn.setAttribute('aria-expanded', String(!isCollapsed));

    const chevron = el('span', 'material-icons', isCollapsed ? 'chevron_right' : 'expand_more');
    chevron.setAttribute('aria-hidden', 'true');
    headerBtn.append(
      chevron,
      el('span', 'ti-day-title', `${weekday}, ${formatDisplayDate(dayKey)}`),
      el('span', 'chip text-sm', `${items.length}`),
      el('span', 'grow'),
      el('span', 'ti-type-badge ti-type-badge--work', `Focus ${formatDurationSeconds(workSec)}`),
    );
    if (breakSec > 0) {
      headerBtn.append(el('span', 'ti-type-badge ti-type-badge--break', `Break ${formatDurationSeconds(breakSec)}`));
    }
    headerBtn.addEventListener('click', () => {
      if (collapsedDays.has(dayKey)) collapsedDays.delete(dayKey);
      else collapsedDays.add(dayKey);
      renderGroupedList(container, badge, allEntries, onOpenNotes, onEditEntry, onMergeSessions);
    });
    groupEl.append(headerBtn);

    if (!isCollapsed) {
      const tableWrap = el('div', 'ti-table-scroll');
      const table = el('table', 'ti-table');
      const headRow = el('tr');
      for (const label of ['Time', 'Activity', 'Project', 'Type', 'Duration', '']) {
        headRow.append(el('th', label === 'Duration' ? 'ti-log-dur' : '', label));
      }
      const thead = el('thead');
      thead.append(headRow);
      const tbody = el('tbody');
      for (let i = 0; i < items.length; i++) {
        const entry = items[i];
        const prev = i > 0 ? items[i - 1] : undefined;
        const canMerge = Boolean(
          prev?.sessionKey &&
            entry.sessionKey &&
            prev.kind === entry.kind &&
            prev.taskId === entry.taskId &&
            (entry.kind === 'work' || entry.kind === 'break'),
        );
        tbody.append(
          buildEntryRow(entry, onOpenNotes, onEditEntry, canMerge ? prev!.sessionKey : undefined, onMergeSessions),
        );
      }
      table.append(thead, tbody);
      tableWrap.append(table);
      groupEl.append(tableWrap);
    }

    container.append(groupEl);
  }

  if (!searchQuery.trim() && groups.length > visibleDaysLimit) {
    const remaining = groups.length - visibleDaysLimit;
    const moreWrap = el('div', 'row');
    moreWrap.style.justifyContent = 'center';
    moreWrap.style.padding = '12px';
    const moreBtn = el('button', 'ti-pill-btn', `Show ${Math.min(remaining, INITIAL_VISIBLE_DAYS)} more days (${remaining} remaining)`);
    moreBtn.type = 'button';
    moreBtn.addEventListener('click', () => {
      visibleDaysLimit += INITIAL_VISIBLE_DAYS;
      renderGroupedList(container, badge, allEntries, onOpenNotes, onEditEntry, onMergeSessions);
    });
    moreWrap.append(moreBtn);
    container.append(moreWrap);
  }
}

export function renderActivityLog(
  snapshot: HostSnapshot,
  res: AnalyticsResult,
  differ: SectionDiffer,
  onOpenNotes: (entry: ActivityLogEntry) => void,
  onAddEntry: () => void,
  onEditEntry: (entry: ActivityLogEntry) => void,
  onMergeSessions?: (keyA: string, keyB: string) => void,
): void {
  const hidden = snapshot.prefs.activeTab !== 'activity';
  const logKey = hidden
    ? null
    : res.activityLog.map((e) => [
      e.dayKey,
      formatClockTime(e.startSec),
      e.kind === 'live' ? 'now' : formatClockTime(e.endSec),
      formatHoursMinutes(e.durationSec),
      e.taskId,
      e.title,
      e.parentTitle || '',
      e.hasNotes,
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

  const scrollBoxExisting = host.querySelector<HTMLElement>('.ti-activity-scroll');
  const prevScrollTop = scrollBoxExisting ? scrollBoxExisting.scrollTop : 0;

  host.replaceChildren();
  const head = el('div', 'ti-card-head');
  const titleGroup = el('div', 'ti-card-title-group');
  const badge = el('span', 'chip text-sm');
  titleGroup.append(
    el('h2', '', 'Activity Breakdown'),
    el('div', 'ti-card-sub', 'Chronological sessions grouped by day · click noted rows to read'),
  );
  const addBtn = el('button', 'btn-primary ti-pill-btn');
  addBtn.type = 'button';
  addBtn.append(iconEl('add'), document.createTextNode('Add Entry'));
  addBtn.addEventListener('click', onAddEntry);

  const headRight = el('div', 'row');
  headRight.append(badge, addBtn);
  head.append(titleGroup, headRight);
  host.append(head);

  const controls = el('div', 'ti-activity-controls');
  const searchInput = el('input', 'ti-activity-search');
  searchInput.type = 'search';
  searchInput.placeholder = 'Search task, parent, or project…';
  searchInput.value = searchQuery;

  const pills = el('div', 'ti-tabs');
  const syncPills = () => {
    pills.querySelectorAll<HTMLButtonElement>('button').forEach((b) => {
      b.setAttribute('aria-pressed', String(b.dataset.filter === activeFilter));
    });
  };
  for (const [key, label] of FILTER_DEFS) {
    const btn = el('button', '', label);
    btn.type = 'button';
    btn.dataset.filter = key;
    btn.setAttribute('aria-pressed', String(activeFilter === key));
    btn.addEventListener('click', () => {
      activeFilter = key;
      syncPills();
      renderGroupedList(scrollBox, badge, res.activityLog, onOpenNotes, onEditEntry, onMergeSessions);
    });
    pills.append(btn);
  }

  const expandBtn = el('button', 'btn-text', 'Expand all');
  expandBtn.type = 'button';
  expandBtn.addEventListener('click', () => {
    collapsedDays.clear();
    renderGroupedList(scrollBox, badge, res.activityLog, onOpenNotes, onEditEntry, onMergeSessions);
  });

  const collapseBtn = el('button', 'btn-text', 'Collapse all');
  collapseBtn.type = 'button';
  collapseBtn.addEventListener('click', () => {
    for (const e of res.activityLog) collapsedDays.add(e.dayKey);
    renderGroupedList(scrollBox, badge, res.activityLog, onOpenNotes, onEditEntry, onMergeSessions);
  });

  const scrollBox = el('div', 'ti-activity-scroll');
  searchInput.addEventListener('input', () => {
    if (searchDebounceTimer !== null) clearTimeout(searchDebounceTimer);
    searchDebounceTimer = setTimeout(() => {
      searchDebounceTimer = null;
      searchQuery = searchInput.value;
      visibleDaysLimit = INITIAL_VISIBLE_DAYS;
      renderGroupedList(scrollBox, badge, res.activityLog, onOpenNotes, onEditEntry, onMergeSessions);
    }, 150);
  });

  controls.append(searchInput, pills, el('span', 'grow'), expandBtn, collapseBtn);
  host.append(controls, scrollBox);
  renderGroupedList(scrollBox, badge, res.activityLog, onOpenNotes, onEditEntry, onMergeSessions);
  if (prevScrollTop > 0) scrollBox.scrollTop = prevScrollTop;
}
