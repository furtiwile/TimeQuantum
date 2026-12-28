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

function matchesActivityFilter(entry: ActivityLogEntry, normalizedQuery: string): boolean {
  if (activeFilter === 'work' && entry.kind !== 'work' && entry.kind !== 'live') return false;
  if (activeFilter === 'break' && entry.kind !== 'break') return false;
  if (activeFilter === 'idle' && entry.kind !== 'idle') return false;
  if (activeFilter === 'notes' && !entry.hasNotes) return false;

  if (!normalizedQuery) return true;
  return (
    entry.title.toLowerCase().includes(normalizedQuery) ||
    (entry.parentTitle || '').toLowerCase().includes(normalizedQuery) ||
    entry.projectName.toLowerCase().includes(normalizedQuery)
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
    .sort((a, b) => (a[0] < b[0] ? 1 : a[0] > b[0] ? -1 : 0))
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
  if ((entry.kind === 'work' || entry.kind === 'live') && entry.isNonWork) {
    typeTd.append(el('span', 'ti-nonwork-badge', 'Non-Work'));
  }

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

function periodCopy(period: string): string {
  if (period === 'today') return 'today';
  if (period === 'week') return 'the last 7 days';
  if (period === 'year') return 'this year';
  return 'this month';
}

function renderGroupedList(
  container: HTMLElement,
  badge: HTMLElement,
  allEntries: ActivityLogEntry[],
  onOpenNotes: (entry: ActivityLogEntry) => void,
  onEditEntry: (entry: ActivityLogEntry) => void,
  onMergeSessions?: (keyA: string, keyB: string) => void,
  periodLabel = 'this month',
): void {
  const normalizedQuery = searchQuery.trim().toLowerCase();
  const filtered =
    activeFilter === 'all' && !normalizedQuery
      ? allEntries
      : allEntries.filter((entry) => matchesActivityFilter(entry, normalizedQuery));
  badge.textContent =
    filtered.length === allEntries.length
      ? `${allEntries.length} entr${allEntries.length === 1 ? 'y' : 'ies'}`
      : `${filtered.length} / ${allEntries.length}`;

  const frag = document.createDocumentFragment();
  if (filtered.length === 0) {
    const msg =
      allEntries.length === 0
        ? `No timestamped sessions recorded in ${periodLabel} yet. Start tracking a task to populate this breakdown.`
        : 'No activities match the current search or filter.';
    const empty = el('p', 'text-muted text-sm', msg);
    empty.style.padding = '16px';
    empty.style.margin = '0';
    container.replaceChildren(empty);
    return;
  }

  const groups = groupByDay(filtered);
  const shownCount = normalizedQuery ? groups.length : Math.min(groups.length, visibleDaysLimit);
  for (let g = 0; g < shownCount; g++) {
    const { dayKey, items } = groups[g];
    const groupEl = el('div', 'ti-day-group');
    const isCollapsed = collapsedDays.has(dayKey);
    let workSec = 0;
    let breakSec = 0;
    for (const item of items) {
      if (item.kind === 'work' || item.kind === 'live') workSec += item.durationSec;
      else if (item.kind === 'break') breakSec += item.durationSec;
    }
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
      renderGroupedList(container, badge, allEntries, onOpenNotes, onEditEntry, onMergeSessions, periodLabel);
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
      const rowFrag = document.createDocumentFragment();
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
        rowFrag.append(
          buildEntryRow(entry, onOpenNotes, onEditEntry, canMerge ? prev!.sessionKey : undefined, onMergeSessions),
        );
      }
      tbody.append(rowFrag);
      table.append(thead, tbody);
      tableWrap.append(table);
      groupEl.append(tableWrap);
    }

    frag.append(groupEl);
  }

  if (!normalizedQuery && groups.length > visibleDaysLimit) {
    const remaining = groups.length - visibleDaysLimit;
    const moreWrap = el('div', 'row');
    moreWrap.style.justifyContent = 'center';
    moreWrap.style.padding = '12px';
    const moreBtn = el('button', 'ti-pill-btn', `Show ${Math.min(remaining, INITIAL_VISIBLE_DAYS)} more days (${remaining} remaining)`);
    moreBtn.type = 'button';
    moreBtn.addEventListener('click', () => {
      visibleDaysLimit += INITIAL_VISIBLE_DAYS;
      renderGroupedList(container, badge, allEntries, onOpenNotes, onEditEntry, onMergeSessions, periodLabel);
    });
    moreWrap.append(moreBtn);
    frag.append(moreWrap);
  }
  container.replaceChildren(frag);
}

let latestActivityEntries: ActivityLogEntry[] = [];
let latestActivityPeriodLabel = 'this month';
let latestActivityCallbacks: {
  onOpenNotes: (entry: ActivityLogEntry) => void;
  onAddEntry: () => void;
  onEditEntry: (entry: ActivityLogEntry) => void;
  onMergeSessions?: (keyA: string, keyB: string) => void;
} | null = null;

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
  const periodLabel = periodCopy(snapshot.prefs.selectedPeriod || 'month');
  const logKey = hidden
    ? null
    : [
        periodLabel,
        res.activityLog.map((e) => [
          e.sessionKey || '',
          e.dayKey,
          formatClockTime(e.startSec),
          e.kind === 'live' ? 'now' : formatClockTime(e.endSec),
          formatHoursMinutes(e.durationSec),
          e.taskId,
          e.title,
          e.parentTitle || '',
          e.hasNotes,
          Boolean(e.isNonWork),
          e.projectName,
          e.projectColor,
          e.kind,
        ]),
      ];
  if (!differ.shouldUpdate('activityLog', logKey)) return;

  const host = $('tiActivityLog');
  if (hidden) {
    if (searchDebounceTimer !== null) {
      clearTimeout(searchDebounceTimer);
      searchDebounceTimer = null;
    }
    host.classList.add('hidden');
    host.replaceChildren();
    return;
  }
  host.classList.remove('hidden');

  latestActivityEntries = res.activityLog;
  latestActivityPeriodLabel = periodLabel;
  latestActivityCallbacks = { onOpenNotes, onAddEntry, onEditEntry, onMergeSessions };

  const existingScroll = host.querySelector<HTMLElement>('.ti-activity-scroll');
  const existingBadge = host.querySelector<HTMLElement>('.ti-activity-badge');
  if (existingScroll && existingBadge) {
    const prevScrollTop = existingScroll.scrollTop;
    renderGroupedList(
      existingScroll,
      existingBadge,
      latestActivityEntries,
      onOpenNotes,
      onEditEntry,
      onMergeSessions,
      latestActivityPeriodLabel,
    );
    existingScroll.scrollTop = prevScrollTop;
    return;
  }

  if (searchDebounceTimer !== null) {
    clearTimeout(searchDebounceTimer);
    searchDebounceTimer = null;
  }
  host.replaceChildren();
  const head = el('div', 'ti-card-head');
  const titleGroup = el('div', 'ti-card-title-group');
  const badge = el('span', 'chip text-sm ti-activity-badge');
  titleGroup.append(
    el('h2', '', 'Activity Breakdown'),
    el('div', 'ti-card-sub', 'Chronological sessions grouped by day · click noted rows to read'),
  );
  const addBtn = el('button', 'btn-primary ti-pill-btn');
  addBtn.type = 'button';
  addBtn.append(iconEl('add'), document.createTextNode('Add Entry'));
  addBtn.addEventListener('click', () => latestActivityCallbacks?.onAddEntry());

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
  const scrollBox = el('div', 'ti-activity-scroll');
  const rerenderList = () => {
    const cb = latestActivityCallbacks;
    if (!cb) return;
    renderGroupedList(scrollBox, badge, latestActivityEntries, cb.onOpenNotes, cb.onEditEntry, cb.onMergeSessions, latestActivityPeriodLabel);
  };
  for (const [key, label] of FILTER_DEFS) {
    const btn = el('button', '', label);
    btn.type = 'button';
    btn.dataset.filter = key;
    btn.setAttribute('aria-pressed', String(activeFilter === key));
    btn.addEventListener('click', () => {
      activeFilter = key;
      syncPills();
      rerenderList();
    });
    pills.append(btn);
  }

  const expandBtn = el('button', 'btn-text', 'Expand all');
  expandBtn.type = 'button';
  expandBtn.addEventListener('click', () => {
    collapsedDays.clear();
    rerenderList();
  });

  const collapseBtn = el('button', 'btn-text', 'Collapse all');
  collapseBtn.type = 'button';
  collapseBtn.addEventListener('click', () => {
    for (const e of latestActivityEntries) collapsedDays.add(e.dayKey);
    rerenderList();
  });

  searchInput.addEventListener('input', () => {
    if (searchDebounceTimer !== null) clearTimeout(searchDebounceTimer);
    searchDebounceTimer = setTimeout(() => {
      searchDebounceTimer = null;
      if (!searchInput.isConnected) return;
      searchQuery = searchInput.value;
      visibleDaysLimit = INITIAL_VISIBLE_DAYS;
      rerenderList();
    }, 150);
  });

  controls.append(searchInput, pills, el('span', 'grow'), expandBtn, collapseBtn);
  host.append(controls, scrollBox);
  rerenderList();
}
