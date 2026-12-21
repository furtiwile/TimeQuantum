import type { HostMessage, HostSnapshot } from '../../domain/types';
import type { AnalyticsResult, ChartAdapter, ChartHandle, ChartTheme } from '../../domain/interfaces';
import { formatDurationSeconds } from '../../domain/time';
import { el } from './dom';

export interface HabitsViewActions {
  onHabitAction(msg: HostMessage, successMsg: string): void;
  onOpenHabitsTab(): void;
}

function buildHabitsTable(items: AnalyticsResult['charts']['habits']['items'], actions: HabitsViewActions): HTMLElement {
  const wrap = el('div', 'ti-table-scroll');
  const table = el('table', 'ti-table');
  const hr = el('tr');
  for (const lbl of ['Habit', 'Status', 'Active Days', 'Total', 'Streak / Best', 'Avg Focus (On / Off)', 'Delta', '']) {
    hr.append(el('th', '', lbl));
  }
  const thead = el('thead');
  thead.append(hr);
  const tbody = el('tbody');
  for (const h of items) {
    const tr = el('tr');
    const totalLabel = h.isStopwatch ? formatDurationSeconds(h.totalValue * 60) : String(h.totalValue);
    const onLabel = h.avgFocusOnActiveMin !== null ? formatDurationSeconds(h.avgFocusOnActiveMin * 60) : '—';
    const offLabel = h.avgFocusOnInactiveMin !== null ? formatDurationSeconds(h.avgFocusOnInactiveMin * 60) : '—';
    const deltaLabel = h.focusDeltaMin !== null ? `${h.focusDeltaMin > 0 ? '+' : ''}${h.focusDeltaMin}m` : '—';

    const statusTd = el('td');
    statusTd.append(el('span', 'chip text-sm', h.isEnabled ? 'Active' : 'Disabled'));

    const actionTd = el('td');
    const delBtn = el('button', 'btn-icon btn-danger');
    delBtn.type = 'button';
    delBtn.title = `Delete "${h.title}"`;
    delBtn.setAttribute('aria-label', `Delete ${h.title}`);
    const icon = el('span', 'material-icons', 'delete');
    icon.setAttribute('aria-hidden', 'true');
    delBtn.append(icon);
    delBtn.addEventListener('click', () => {
      actions.onHabitAction({ type: 'deleteHabit', habitId: h.id }, `Deleted habit "${h.title}".`);
    });
    actionTd.append(delBtn);

    tr.append(
      el('td', '', h.title),
      statusTd,
      el('td', '', String(h.activeDays)),
      el('td', '', totalLabel),
      el('td', '', `${h.currentStreak} / ${h.bestStreak}`),
      el('td', '', `${onLabel} / ${offLabel}`),
      el('td', '', deltaLabel),
      actionTd,
    );
    tbody.append(tr);
  }
  table.append(thead, tbody);
  wrap.append(table);
  return wrap;
}

export function renderHabitsCard(
  host: HTMLElement,
  snapshot: HostSnapshot,
  res: AnalyticsResult,
  theme: ChartTheme,
  chartAdapter: ChartAdapter,
  mountedChartMap: Map<string, ChartHandle<any>>,
  actions: HabitsViewActions,
  isDedicatedTab: boolean,
): void {
  const items = res.charts.habits.items;
  const disabledCount = items.filter((h) => !h.isEnabled).length;
  const card = el('div', 'card ti-span-12');
  const head = el('div', 'ti-card-head');
  const titleGroup = el('div', 'row');
  titleGroup.append(
    el('h2', '', 'Habits & Focus Correlation'),
    el('span', 'chip text-sm', `${items.length} habit${items.length === 1 ? '' : 's'}`),
  );
  const headActions = el('div', 'row');
  if (disabledCount > 0) {
    const rmBtn = el('button', 'btn-outline', `Remove disabled (${disabledCount})`);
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
  } else {
    const box = el('div', isDedicatedTab ? 'ti-chart-box ti-chart-box--tall' : 'ti-chart-box');
    card.append(box);
    mountedChartMap.set('habits', chartAdapter.mountHabits(box, res.charts.habits, theme));
    card.append(buildHabitsTable(items, actions));
  }
  host.append(card);

  if (isDedicatedTab && snapshot.store.deletedHabitIds.length > 0) {
    const deletedCard = el('div', 'card ti-span-12');
    const delHead = el('div', 'ti-card-head');
    delHead.append(
      el('h2', '', 'Deleted / Ignored Habits'),
      el('span', 'chip text-sm', String(snapshot.store.deletedHabitIds.length)),
    );
    const list = el('ul', 'list');
    for (const id of snapshot.store.deletedHabitIds) {
      const li = el('li', 'list-item');
      li.append(el('span', 'grow text-sm', id));
      const restoreBtn = el('button', 'btn-outline', 'Restore');
      restoreBtn.type = 'button';
      restoreBtn.addEventListener('click', () => {
        actions.onHabitAction({ type: 'restoreHabit', habitId: id }, `Restored habit "${id}".`);
      });
      li.append(restoreBtn);
      list.append(li);
    }
    deletedCard.append(
      delHead,
      el('p', 'text-muted text-sm', 'Deleted habits are suppressed across syncs and devices. Restore one to resume tracking it.'),
      list,
    );
    host.append(deletedCard);
  }
}
