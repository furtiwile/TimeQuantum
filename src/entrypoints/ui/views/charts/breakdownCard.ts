import type { AnalyticsResult, ChartAdapter, ChartHandle, ChartTheme } from '../../../../domain/interfaces';
import type { GroupByMode, HostSnapshot } from '../../../../domain/types';
import { formatDurationMinutes } from '../../../../domain/time';
import { el } from '../../core/dom';

let breakdownExpanded = false;
let latestBreakdownRes: AnalyticsResult | null = null;
let latestBreakdownSnapshot: HostSnapshot | undefined;
let latestGroupBy: GroupByMode | undefined;

export function setLatestBreakdownState(
  res: AnalyticsResult,
  snapshot?: HostSnapshot,
  groupByOverride?: GroupByMode,
): void {
  latestBreakdownRes = res;
  if (snapshot !== undefined) {
    latestBreakdownSnapshot = snapshot;
    if (groupByOverride === undefined) latestGroupBy = snapshot.prefs.groupBy;
  }
  if (groupByOverride !== undefined) latestGroupBy = groupByOverride;
}

export function getLatestBreakdownSnapshot(): HostSnapshot | undefined {
  return latestBreakdownSnapshot;
}

export function syncBreakdownMoreButton(moreBtn: HTMLButtonElement | null, total: number): void {
  if (!moreBtn) return;
  if (total > 6) {
    moreBtn.classList.remove('hidden');
    moreBtn.textContent = breakdownExpanded ? 'Show less' : `Show ${total - 6} more`;
  } else {
    moreBtn.classList.add('hidden');
  }
}

function createMetricRow(
  label: string,
  color: string,
  durationMin: number,
  pct: number,
  extraNode?: HTMLElement,
): HTMLLIElement {
  const li = el('li', 'ti-breakdown-row');
  const dot = el('span', 'ti-breakdown-dot');
  dot.style.background = color;
  const nameWrap = el('span', 'ti-breakdown-name', label);
  if (extraNode) nameWrap.append(extraNode);
  li.append(
    dot,
    nameWrap,
    el('span', 'ti-breakdown-dur', formatDurationMinutes(durationMin)),
    el('span', 'ti-breakdown-pct', `${pct}%`),
  );
  return li;
}

export function fillBreakdownList(
  listEl: HTMLElement,
  res: AnalyticsResult,
  snapshot?: HostSnapshot,
  groupByOverride?: GroupByMode,
): void {
  const allItems = res.charts.topTasks.items;
  const visibleCount = breakdownExpanded ? allItems.length : Math.min(6, allItems.length);
  const effectiveGroupBy = groupByOverride ?? latestGroupBy ?? snapshot?.prefs.groupBy;
  const showProjectGoals =
    effectiveGroupBy === 'project' &&
    (snapshot?.prefs.toggles.showFeatureProjectGoals ?? true);
  const goals = snapshot?.prefs.projectWeeklyGoals || {};
  const period =
    snapshot?.prefs.activeTab === 'activity' || snapshot?.prefs.activeTab === 'habits'
      ? snapshot.prefs.selectedPeriod
      : snapshot?.prefs.activeTab || 'week';
  const factor = period === 'today' ? 0.2 : period === 'month' ? 4.3 : period === 'year' ? 52 : 1;

  const frag = document.createDocumentFragment();
  for (let i = 0; i < visibleCount; i++) {
    const item = allItems[i];
    let track: HTMLDivElement | undefined;
    const weeklyGoalH = showProjectGoals ? goals[item.id] || 0 : 0;
    if (weeklyGoalH > 0) {
      const targetMin = weeklyGoalH * 60 * factor;
      const pct = Math.min(100, Math.round((item.totalMin / Math.max(1, targetMin)) * 100));
      track = el('div', 'ti-mini-goal-track');
      const fill = el('div', 'ti-mini-goal-fill');
      fill.style.width = `${pct}%`;
      fill.style.background = pct >= 100 ? 'var(--color-success, #22c55e)' : item.color;
      track.append(fill);
      track.title = `Target: ${Math.round((targetMin / 60) * 10) / 10}h (${pct}%)`;
    }
    frag.append(createMetricRow(item.label, item.color, item.totalMin, item.pctOfTotal, track));
  }
  listEl.replaceChildren(frag);
}

export function fillFocusRatioList(
  list: HTMLElement,
  fr: AnalyticsResult['charts']['focusRatio'],
  theme: ChartTheme,
): void {
  const totalMin = fr.deepWorkMin + fr.shallowWorkMin + fr.breakMin + fr.idleMin;
  const rows: ReadonlyArray<[string, number, string]> = [
    ['Deep Work', fr.deepWorkMin, theme.success],
    ['Shallow Work', fr.shallowWorkMin, theme.primary],
    ['Breaks', fr.breakMin, theme.warning],
    ['Idle', fr.idleMin, '#9ca3af'],
  ];
  const frag = document.createDocumentFragment();
  for (const [label, mins, color] of rows) {
    const pct = totalMin > 0 ? Math.round((mins / totalMin) * 100) : 0;
    frag.append(createMetricRow(label, color, mins, pct));
  }
  list.replaceChildren(frag);
}

export function renderBreakdownCard(
  host: HTMLElement | DocumentFragment,
  snapshot: HostSnapshot,
  res: AnalyticsResult,
  theme: ChartTheme,
  chartAdapter: ChartAdapter,
  mountedChartMap: Map<string, ChartHandle<any>>,
  onChangeGroupBy: (mode: GroupByMode) => void,
  pendingMounts?: Array<() => void>,
): void {
  const card = el('div', 'card ti-span-6');
  const head = el('div', 'ti-card-head');
  head.append(el('h2', '', 'Breakdown'));

  const switcher = el('div', 'ti-tabs');
  const modes: ReadonlyArray<[GroupByMode, string]> = [
    ['project', 'Projects'],
    ['tag', 'Tags'],
    ['task', 'Tasks'],
    ['work_status', 'Status'],
  ];
  for (const [mode, lbl] of modes) {
    const btn = el('button', '', lbl);
    btn.type = 'button';
    btn.dataset.groupMode = mode;
    btn.setAttribute('aria-pressed', String(snapshot.prefs.groupBy === mode));
    btn.addEventListener('click', () => {
      if ((latestGroupBy ?? snapshot.prefs.groupBy) !== mode) {
        breakdownExpanded = false;
        onChangeGroupBy(mode);
      }
    });
    switcher.append(btn);
  }
  head.append(switcher);
  card.append(head);

  if (res.charts.topTasks.items.length === 0) {
    card.append(el('p', 'text-muted text-sm', 'No tracked time in this period yet.'));
  } else {
    const layout = el('div', 'ti-breakdown-layout');
    const donutBox = el('div', 'ti-breakdown-donut');
    const mountDonut = () => {
      mountedChartMap.set('breakdownDonut', chartAdapter.mountBreakdownDonut(donutBox, res.charts.topTasks, theme));
    };
    if (pendingMounts) pendingMounts.push(mountDonut);
    else mountDonut();

    const rightWrap = el('div', 'stack');
    const list = el('ul', 'ti-breakdown-list');
    list.id = 'tiBreakdownList';
    setLatestBreakdownState(res, snapshot);
    fillBreakdownList(list, res, snapshot);
    rightWrap.append(list);

    const moreBtn = el('button', 'ti-pill-btn');
    moreBtn.id = 'tiBreakdownMoreBtn';
    moreBtn.type = 'button';
    moreBtn.style.alignSelf = 'flex-start';
    syncBreakdownMoreButton(moreBtn, res.charts.topTasks.items.length);
    moreBtn.addEventListener('click', () => {
      if (!latestBreakdownRes) return;
      breakdownExpanded = !breakdownExpanded;
      fillBreakdownList(list, latestBreakdownRes, latestBreakdownSnapshot, latestGroupBy);
      syncBreakdownMoreButton(moreBtn, latestBreakdownRes.charts.topTasks.items.length);
    });
    rightWrap.append(moreBtn);

    layout.append(donutBox, rightWrap);
    card.append(layout);
  }
  host.append(card);
}
