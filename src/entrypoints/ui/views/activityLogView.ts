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
  ['notes', 'Notes'],
];

const WEEKDAY_SHORT = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

const INITIAL_VISIBLE_DAYS = 14;

let searchQuery = '';
let activeFilter: ActivityFilterKind = 'all';
let visibleDaysLimit = INITIAL_VISIBLE_DAYS;
let lastActivityPeriodKey = '';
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

function buildMergePrevMap(allEntries: ActivityLogEntry[], maxBreakGapSec: number): Map<string, string> {
  const byDay = new Map<string, ActivityLogEntry[]>();
  for (const e of allEntries) {
    let list = byDay.get(e.dayKey);
    if (!list) {
      list = [];
      byDay.set(e.dayKey, list);
    }
    list.push(e);
  }
  const map = new Map<string, string>();
  for (const list of byDay.values()) {
    list.sort((a, b) => a.startSec - b.startSec);
    for (let i = 1; i < list.length; i++) {
      const prev = list[i - 1];
      const cur = list[i];
      if (
        prev.sessionKey &&
        cur.sessionKey &&
        prev.kind === cur.kind &&
        prev.taskId === cur.taskId &&
        (cur.kind === 'work' || cur.kind === 'break')
      ) {
        const gapSec = cur.startSec - prev.endSec;
        if (gapSec <= maxBreakGapSec) {
          map.set(cur.sessionKey, prev.sessionKey);
        }
      }
    }
  }
  return map;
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
    tr.tabIndex = 0;
    tr.addEventListener('click', () => onOpenNotes(entry));
    tr.addEventListener('keydown', (e) => {
      if (e.target !== tr) return;
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        onOpenNotes(entry);
      }
    });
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
  if (entry.kind === 'work' || entry.kind === 'break' || entry.kind === 'idle') {
    const isIdle = entry.kind === 'idle';
    const isDerivedBreak = entry.kind === 'break' && !entry.sessionKey;
    const editBtn = el('button', 'btn-icon');
    editBtn.type = 'button';
    const label = isIdle ? 'Recover or delete idle entry' : isDerivedBreak ? 'Fill or edit gap' : 'Edit entry';
    editBtn.title = label;
    editBtn.setAttribute('aria-label', label);
    editBtn.append(iconEl(isIdle ? 'restore' : isDerivedBreak ? 'add_circle_outline' : 'edit'));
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
  maxBreakGapSec: number,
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

  const mergePrevMap = buildMergePrevMap(allEntries, maxBreakGapSec);
  const groups = groupByDay(filtered);
  const shownCount = normalizedQuery ? groups.length : Math.min(groups.length, visibleDaysLimit);
  for (let g = 0; g < shownCount; g++) {
    const { dayKey, items } = groups[g];
    const groupEl = el('div', 'ti-day-group');
    groupEl.dataset.dayKey = dayKey;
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

    const tableWrap = el('div', isCollapsed ? 'ti-table-scroll hidden' : 'ti-table-scroll');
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
      const mergePrevKey = entry.sessionKey ? mergePrevMap.get(entry.sessionKey) : undefined;
      rowFrag.append(
        buildEntryRow(entry, onOpenNotes, onEditEntry, mergePrevKey, onMergeSessions),
      );
    }
    tbody.append(rowFrag);
    table.append(thead, tbody);
    tableWrap.append(table);

    headerBtn.addEventListener('click', () => {
      const nextCollapsed = !collapsedDays.has(dayKey);
      if (nextCollapsed) collapsedDays.add(dayKey);
      else collapsedDays.delete(dayKey);
      headerBtn.setAttribute('aria-expanded', String(!nextCollapsed));
      chevron.textContent = nextCollapsed ? 'chevron_right' : 'expand_more';
      tableWrap.classList.toggle('hidden', nextCollapsed);
    });
    groupEl.append(headerBtn, tableWrap);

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
      renderGroupedList(container, badge, allEntries, maxBreakGapSec, onOpenNotes, onEditEntry, onMergeSessions, periodLabel);
    });
    moreWrap.append(moreBtn);
    frag.append(moreWrap);
  }
  container.replaceChildren(frag);
}

let latestActivityEntries: ActivityLogEntry[] = [];
let latestActivityMaxBreakGapSec = 0;
let latestActivityPeriodLabel = 'this month';
let latestActivityCallbacks: {
  onOpenNotes: (entry: ActivityLogEntry) => void;
  onAddEntry: () => void;
  onEditEntry: (entry: ActivityLogEntry) => void;
  onMergeSessions?: (keyA: string, keyB: string) => void;
} | null = null;

function applyCollapseStateInPlace(scrollBox: HTMLElement): void {
  scrollBox.querySelectorAll<HTMLElement>('.ti-day-group').forEach((groupEl) => {
    const dayKey = groupEl.dataset.dayKey;
    if (!dayKey) return;
    const isCollapsed = collapsedDays.has(dayKey);
    const headerBtn = groupEl.querySelector<HTMLButtonElement>('.ti-day-header');
    const chevron = headerBtn?.querySelector('.material-icons');
    const tableWrap = groupEl.querySelector('.ti-table-scroll');
    headerBtn?.setAttribute('aria-expanded', String(!isCollapsed));
    if (chevron) chevron.textContent = isCollapsed ? 'chevron_right' : 'expand_more';
    tableWrap?.classList.toggle('hidden', isCollapsed);
  });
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
  const periodKey = `${snapshot.prefs.activeTab}:${snapshot.prefs.selectedPeriod || 'month'}`;
  if (periodKey !== lastActivityPeriodKey) {
    lastActivityPeriodKey = periodKey;
    visibleDaysLimit = INITIAL_VISIBLE_DAYS;
  }
  const periodLabel = periodCopy(snapshot.prefs.selectedPeriod || 'month');
  const maxBreakGapSec = Math.max(0, (snapshot.config.maxBreakGapMinutes ?? 0) * 60);
  const logKey = hidden
    ? null
    : [
        periodLabel,
        maxBreakGapSec,
        res.activityLog.map((e) => [
          e.sessionKey || '',
          e.dayKey,
          e.startSec,
          e.endSec,
          e.durationSec,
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
  latestActivityMaxBreakGapSec = maxBreakGapSec;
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
      latestActivityMaxBreakGapSec,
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
    renderGroupedList(
      scrollBox,
      badge,
      latestActivityEntries,
      latestActivityMaxBreakGapSec,
      cb.onOpenNotes,
      cb.onEditEntry,
      cb.onMergeSessions,
      latestActivityPeriodLabel,
    );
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
    applyCollapseStateInPlace(scrollBox);
  });

  const collapseBtn = el('button', 'btn-text', 'Collapse all');
  collapseBtn.type = 'button';
  collapseBtn.addEventListener('click', () => {
    for (const e of latestActivityEntries) collapsedDays.add(e.dayKey);
    applyCollapseStateInPlace(scrollBox);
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
