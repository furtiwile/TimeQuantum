import type { HostMessage, HostSnapshot } from '../../../domain/types';
import type { AnalyticsResult, ChartHandle, ChartTheme, HabitAnalyticsItem, HabitChartAdapter } from '../../../domain/interfaces';
import { formatDurationSeconds } from '../../../domain/time';
import { el, iconEl } from '../core/dom';

export interface HabitsViewActions {
  onHabitAction(msg: HostMessage, successMsg: string): void;
  onEditHabit(habit: HabitAnalyticsItem, dayKey?: string): void;
  onOpenHabitsTab(): void;
}

function buildHabitsTodayGrid(
  items: AnalyticsResult['charts']['habits']['items'],
  dayKey: string,
  actions: HabitsViewActions,
): HTMLElement {
  const grid = el('div', 'ti-stat-chips');
  grid.dataset.habitsTodayGrid = 'true';
  const frag = document.createDocumentFragment();
  for (const h of items) {
    const val = h.values[0] || 0;
    const chip = el('div', 'ti-stat-chip');
    chip.style.display = 'flex';
    chip.style.alignItems = 'center';
    chip.style.justifyContent = 'space-between';
    chip.style.gap = '10px';
    const info = el('div');
    info.append(
      el('div', 'ti-stat-chip-val', h.isStopwatch ? formatDurationSeconds(val * 60) : String(val)),
      el('div', 'ti-stat-chip-lbl', h.title),
    );
    const editBtn = el('button', 'ti-pill-btn', val > 0 ? 'Edit' : 'Log');
    editBtn.type = 'button';
    editBtn.addEventListener('click', () => actions.onEditHabit(h, dayKey));
    chip.append(info, editBtn);
    frag.append(chip);
  }
  grid.append(frag);
  return grid;
}

/** Updates habits subtitle, today chip grid, and summary table without tearing down charts. */
export function updateHabitsCardInPlace(
  res: AnalyticsResult,
  actions: HabitsViewActions,
): void {
  const items = res.charts.habits.items;
  let disabledCount = 0;
  for (const h of items) {
    if (!h.isEnabled) disabledCount++;
  }
  const enabledCount = items.length - disabledCount;
  const sub = document.querySelector<HTMLElement>('[data-habits-sub]');
  if (sub) {
    sub.textContent = `${enabledCount} active · ${disabledCount} disabled · ${res.charts.habits.days.length}-day window · click any day to edit`;
  }
  if (res.charts.habits.period === 'today') {
    const grid = document.querySelector<HTMLElement>('[data-habits-today-grid]');
    if (grid && res.charts.habits.days[0]) {
      grid.replaceWith(buildHabitsTodayGrid(items, res.charts.habits.days[0], actions));
    }
  }
  const table = document.querySelector<HTMLElement>('[data-habits-table]');
  if (table) {
    table.replaceWith(buildHabitsTable(items, res.charts.habits.days.length, actions));
  }
}

function buildHabitsTable(
  items: AnalyticsResult['charts']['habits']['items'],
  totalDays: number,
  actions: HabitsViewActions,
): HTMLElement {
  const wrap = el('div', 'ti-table-scroll');
  wrap.dataset.habitsTable = 'true';
  const table = el('table', 'ti-table');
  const hr = el('tr');
  for (const lbl of ['Habit', 'Status', 'Consistency', 'Total', 'Streak / Best', 'Avg Focus (On / Off)', 'Delta', '']) {
    hr.append(el('th', '', lbl));
  }
  const thead = el('thead');
  thead.append(hr);
  const tbody = el('tbody');
  const rowFrag = document.createDocumentFragment();
  const denom = Math.max(1, totalDays);
  for (const h of items) {
    const tr = el('tr');
    const totalLabel = h.isStopwatch ? formatDurationSeconds(h.totalValue * 60) : String(h.totalValue);
    const onLabel = h.avgFocusOnActiveMin !== null ? formatDurationSeconds(h.avgFocusOnActiveMin * 60) : '—';
    const offLabel = h.avgFocusOnInactiveMin !== null ? formatDurationSeconds(h.avgFocusOnInactiveMin * 60) : '—';
    const deltaLabel = h.focusDeltaMin !== null ? `${h.focusDeltaMin > 0 ? '+' : ''}${h.focusDeltaMin}m` : '—';
    const pct = Math.max(0, Math.min(100, Math.round((h.activeDays / denom) * 100)));

    const statusTd = el('td');
    statusTd.append(
      el('span', h.isEnabled ? 'ti-status-dot ti-status-dot--active' : 'ti-status-dot ti-status-dot--disabled', h.isEnabled ? 'Active' : 'Disabled'),
    );

    const activeTd = el('td');
    const barCell = el('div', 'ti-habit-bar-cell');
    barCell.title = `${h.activeDays} of ${denom} days (${pct}%)`;
    const barWrap = el('div', 'ti-habit-bar-wrap');
    const barFill = el('div', 'ti-habit-bar-fill');
    barFill.style.width = `${pct}%`;
    barWrap.append(barFill);
    barCell.append(el('span', '', `${h.activeDays}d`), barWrap);
    activeTd.append(barCell);

    const deltaTd = el('td');
    const deltaCls =
      h.focusDeltaMin !== null && h.focusDeltaMin > 0
        ? 'ti-delta-pill ti-delta-pill--up'
        : h.focusDeltaMin !== null && h.focusDeltaMin < 0
          ? 'ti-delta-pill ti-delta-pill--down'
          : 'ti-delta-pill';
    deltaTd.append(el('span', deltaCls, deltaLabel));

    const actionTd = el('td', 'ti-row-actions');
    const editBtn = el('button', 'btn-icon');
    editBtn.type = 'button';
    editBtn.title = `Edit "${h.title}"`;
    editBtn.setAttribute('aria-label', `Edit ${h.title}`);
    editBtn.append(iconEl('edit'));
    editBtn.addEventListener('click', () => actions.onEditHabit(h));

    const delBtn = el('button', 'btn-icon btn-danger');
    delBtn.type = 'button';
    delBtn.title = `Delete "${h.title}"`;
    delBtn.setAttribute('aria-label', `Delete ${h.title}`);
    delBtn.append(iconEl('delete'));
    delBtn.addEventListener('click', () => {
      actions.onHabitAction({ type: 'deleteHabit', habitId: h.id }, `Deleted habit "${h.title}".`);
    });
    actionTd.append(editBtn, delBtn);

    tr.append(
      el('td', '', h.title),
      statusTd,
      activeTd,
      el('td', '', totalLabel),
      el('td', '', `${h.currentStreak} / ${h.bestStreak}`),
      el('td', '', `${onLabel} / ${offLabel}`),
      deltaTd,
      actionTd,
    );
    rowFrag.append(tr);
  }
  tbody.append(rowFrag);
  table.append(thead, tbody);
  wrap.append(table);
  return wrap;
}

export function renderHabitsCard(
  host: HTMLElement | DocumentFragment,
  snapshot: HostSnapshot,
  res: AnalyticsResult,
  theme: ChartTheme,
  chartAdapter: HabitChartAdapter,
  mountedChartMap: Map<string, ChartHandle<any>>,
  actions: HabitsViewActions,
  isDedicatedTab: boolean,
  pendingMounts?: Array<() => void>,
): void {
  const scheduleMount = (fn: () => void) => {
    if (pendingMounts) pendingMounts.push(fn);
    else fn();
  };
  const items = res.charts.habits.items;
  let disabledCount = 0;
  for (const h of items) {
    if (!h.isEnabled) disabledCount++;
  }
  const enabledCount = items.length - disabledCount;
  const card = el('div', 'card ti-span-12');
  const head = el('div', 'ti-card-head');
  const titleGroup = el('div', 'ti-card-title-group');
  const subEl = el('div', 'ti-card-sub', `${enabledCount} active · ${disabledCount} disabled · ${res.charts.habits.days.length}-day window · click any day to edit`);
  subEl.dataset.habitsSub = 'true';
  titleGroup.append(el('h2', '', 'Habits & Focus Correlation'), subEl);
  const headActions = el('div', 'row');
  if (disabledCount > 0) {
    const rmBtn = el('button', 'ti-pill-btn', `Remove disabled (${disabledCount})`);
    rmBtn.type = 'button';
    rmBtn.addEventListener('click', () => {
      actions.onHabitAction(
        { type: 'deleteDisabledHabits' },
        `Removed ${disabledCount} disabled habit${disabledCount === 1 ? '' : 's'}.`,
      );
    });
    headActions.append(rmBtn);
  }
  if (!isDedicatedTab) {
    const manageBtn = el('button', 'btn-text', 'Open Habits tab');
    manageBtn.type = 'button';
    manageBtn.addEventListener('click', () => actions.onOpenHabitsTab());
    headActions.append(manageBtn);
  }
  head.append(titleGroup, headActions);
  card.append(head);

  if (items.length === 0) {
    card.append(
      el(
        'p',
        'text-muted text-sm',
        'No Simple Counters / Habits logged yet. Track habits in Super Productivity to save them long-term and compare them with your focus time.',
      ),
    );
  } else if (res.charts.habits.period === 'today') {
    card.append(buildHabitsTodayGrid(items, res.charts.habits.days[0] || '', actions));
    card.append(buildHabitsTable(items, res.charts.habits.days.length, actions));
  } else if (res.charts.habits.period === 'year') {
    const box = el('div', 'ti-chart-box--compact');
    card.append(box);
    scheduleMount(() => {
      mountedChartMap.set(
        'habitsYear',
        chartAdapter.mountHabitsYear(box, res.charts.habits, theme, (habit, dayKey) => actions.onEditHabit(habit, dayKey)),
      );
    });
    card.append(buildHabitsTable(items, res.charts.habits.days.length, actions));
  } else {
    const box = el('div', isDedicatedTab ? 'ti-chart-box ti-chart-box--tall' : 'ti-chart-box');
    card.append(box);
    scheduleMount(() => {
      mountedChartMap.set(
        'habits',
        chartAdapter.mountHabits(box, res.charts.habits, theme, (habit, dayKey) => actions.onEditHabit(habit, dayKey)),
      );
    });
    card.append(buildHabitsTable(items, res.charts.habits.days.length, actions));
  }
  host.append(card);

  if (isDedicatedTab && items.length > 0 && res.charts.habits.trendBuckets.length > 0) {
    const trendCard = el('div', 'card ti-span-12');
    const trendHead = el('div', 'ti-card-head');
    const trendTitle = res.charts.habits.trendKind === 'month' ? 'Monthly Activity Trend' : 'Weekly Activity Trend';
    const trendSub =
      res.charts.habits.trendKind === 'month'
        ? 'Total habit check-ins per month'
        : 'Total habit check-ins per week';
    const trendGroup = el('div', 'ti-card-title-group');
    trendGroup.append(el('h2', '', trendTitle), el('div', 'ti-card-sub', trendSub));
    trendHead.append(trendGroup);
    trendCard.append(trendHead);
    const trendBox = el('div', 'ti-chart-box--compact');
    trendCard.append(trendBox);
    scheduleMount(() => {
      mountedChartMap.set('habitsTrend', chartAdapter.mountHabitsTrend(trendBox, res.charts.habits, theme));
    });
    host.append(trendCard);
  }

  if (isDedicatedTab && snapshot.store.deletedHabitIds.length > 0) {
    const deletedCard = el('div', 'card ti-span-12');
    const delHead = el('div', 'ti-card-head');
    delHead.append(
      el('h2', '', 'Deleted / Ignored Habits'),
      el('span', 'chip text-sm', String(snapshot.store.deletedHabitIds.length)),
    );
    const list = el('ul', 'list');
    const listFrag = document.createDocumentFragment();
    for (const id of snapshot.store.deletedHabitIds) {
      const li = el('li', 'list-item');
      li.append(el('span', 'grow text-sm', id));
      const restoreBtn = el('button', 'ti-pill-btn', 'Restore');
      restoreBtn.type = 'button';
      restoreBtn.addEventListener('click', () => {
        actions.onHabitAction({ type: 'restoreHabit', habitId: id }, `Restored habit "${id}".`);
      });
      li.append(restoreBtn);
      listFrag.append(li);
    }
    list.append(listFrag);
    deletedCard.append(
      delHead,
      el('p', 'text-muted text-sm', 'Deleted habits are suppressed across syncs and devices. Restore one to resume tracking it.'),
      list,
    );
    host.append(deletedCard);
  }
}
