import type { HostSnapshot, RangePeriod, TopBarMode, ViewTab } from '../../../domain/types';
import type { SpDataInput } from '../../../domain/interfaces';
import { colorForKey } from '../../../domain/config';
import { addDays, formatDisplayDate, formatDisplayMonth } from '../../../domain/time';
import { $ } from '../core/dom';
import { createCustomSelect, CustomSelectController } from './customControls';

let projectSelect: CustomSelectController | null = null;
let tagSelect: CustomSelectController | null = null;
let tabButtonsCache: HTMLButtonElement[] | null = null;
let overviewButtonsCache: HTMLButtonElement[] | null = null;
let filterGroupButtonsCache: HTMLButtonElement[] | null = null;
let filterWorkModeButtonsCache: HTMLButtonElement[] | null = null;

function queryButtons(selector: string, cached: HTMLButtonElement[] | null): HTMLButtonElement[] {
  if (cached && cached.length > 0 && cached[0].isConnected) return cached;
  return Array.from(document.querySelectorAll<HTMLButtonElement>(selector));
}

function getTabButtons(): HTMLButtonElement[] {
  tabButtonsCache = queryButtons('[data-tab]', tabButtonsCache);
  return tabButtonsCache;
}

function getOverviewButtons(): HTMLButtonElement[] {
  overviewButtonsCache = queryButtons('[data-view="overview"]', overviewButtonsCache);
  return overviewButtonsCache;
}

function getFilterGroupButtons(): HTMLButtonElement[] {
  filterGroupButtonsCache = queryButtons('[data-filter-group]', filterGroupButtonsCache);
  return filterGroupButtonsCache;
}

function getFilterWorkModeButtons(): HTMLButtonElement[] {
  filterWorkModeButtonsCache = queryButtons('[data-filter-work-mode]', filterWorkModeButtonsCache);
  return filterWorkModeButtonsCache;
}

export function getFilterSelects(): {
  project: CustomSelectController;
  tag: CustomSelectController;
} {
  if (!projectSelect) projectSelect = createCustomSelect($('tiProjectFilterWrap'), 'All Projects', 'Filter by project');
  if (!tagSelect) tagSelect = createCustomSelect($('tiTagFilterWrap'), 'All Tags', 'Filter by tag');
  return { project: projectSelect, tag: tagSelect };
}

export function populateFilterSelects(snapshot: HostSnapshot, spData: SpDataInput): void {
  const prefs = snapshot.prefs;
  const { project, tag } = getFilterSelects();

  project.setOptions(
    [
      { value: 'all', label: 'All Projects' },
      ...spData.projects.map((p) => ({
        value: p.id,
        label: p.title || p.id,
        color: colorForKey(p.id, p.theme?.primary),
      })),
    ],
    prefs.selectedProjectId,
  );

  tag.setOptions(
    [
      { value: 'all', label: 'All Tags' },
      ...spData.tags.map((t) => ({
        value: t.id,
        label: t.title || t.id,
        color: colorForKey(t.id, (t as { color?: string }).color),
      })),
    ],
    prefs.selectedTagId,
  );

  for (const btn of getFilterGroupButtons()) {
    btn.setAttribute('aria-pressed', String(btn.dataset.filterGroup === prefs.groupBy));
  }
  for (const btn of getFilterWorkModeButtons()) {
    btn.setAttribute('aria-pressed', String(btn.dataset.filterWorkMode === (prefs.selectedWorkMode || 'all')));
  }
}

export function effectiveRangePeriod(tab: ViewTab, selectedPeriod: RangePeriod): RangePeriod {
  return tab === 'activity' || tab === 'habits' ? selectedPeriod : tab;
}

export function syncToolbarUi(snapshot: HostSnapshot, anchorDay: string): void {
  const tab = snapshot.prefs.activeTab;
  const period = effectiveRangePeriod(tab, snapshot.prefs.selectedPeriod || 'today');
  const isOverview = tab !== 'activity' && tab !== 'habits';
  for (const btn of getTabButtons()) {
    const t = btn.dataset.tab as ViewTab;
    const isActive = t === tab || (!isOverview && t === period);
    btn.setAttribute('aria-pressed', String(isActive));
  }
  for (const btn of getOverviewButtons()) {
    btn.setAttribute('aria-pressed', String(isOverview));
  }

  const label = $('tiRangeLabel');
  if (period === 'today') {
    label.textContent =
      anchorDay === snapshot.dayContext.todayStr
        ? `Today (${formatDisplayDate(anchorDay)})`
        : formatDisplayDate(anchorDay);
  } else if (period === 'week') {
    label.textContent = `${formatDisplayDate(addDays(anchorDay, -6))} – ${formatDisplayDate(anchorDay)}`;
  } else if (period === 'month') {
    label.textContent = formatDisplayMonth(anchorDay.slice(0, 7));
  } else {
    label.textContent = anchorDay.slice(0, 4);
  }

  const filterDot = $('tiFilterDot');
  const workMode = snapshot.prefs.selectedWorkMode || 'all';
  const hasActiveFilter =
    workMode !== 'all' ||
    snapshot.prefs.selectedProjectId !== 'all' ||
    snapshot.prefs.selectedTagId !== 'all' ||
    snapshot.prefs.groupBy !== 'project';
  filterDot.classList.toggle('hidden', !hasActiveFilter);
  for (const btn of getFilterGroupButtons()) {
    btn.setAttribute('aria-pressed', String(btn.dataset.filterGroup === snapshot.prefs.groupBy));
  }
  for (const btn of getFilterWorkModeButtons()) {
    btn.setAttribute('aria-pressed', String(btn.dataset.filterWorkMode === workMode));
  }
  $('tiCompareBtn').classList.toggle('hidden', !snapshot.prefs.toggles.showFeatureComparePeriods);
}

export function stepAnchorDay(tab: ViewTab, anchorDay: string, direction: -1 | 1, selectedPeriod: RangePeriod = 'today'): string {
  const period = effectiveRangePeriod(tab, selectedPeriod);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(anchorDay)) return anchorDay;
  if (period === 'today') return addDays(anchorDay, direction);
  if (period === 'week') return addDays(anchorDay, 7 * direction);
  const [y, m] = anchorDay.split('-').map(Number);
  if (period === 'year') return `${y + direction}-01-01`;
  const next = new Date(y, m - 1 + direction, 1);
  return `${next.getFullYear()}-${String(next.getMonth() + 1).padStart(2, '0')}-01`;
}

export function syncTopBarMode(mode: TopBarMode): void {
  const bar = document.querySelector<HTMLElement>('.ti-topbar');
  if (!bar) return;
  bar.classList.toggle('ti-topbar--sticky', mode === 'sticky');
  bar.classList.toggle('ti-topbar--smart', mode === 'smart_hide');
  if (mode === 'static') {
    bar.classList.remove('is-scrolled', 'is-hidden');
  } else if (mode === 'sticky') {
    bar.classList.remove('is-hidden');
  }
}

let stickyTopBarWired = false;

export function wireStickyTopBar(
  getMode: () => TopBarMode,
  isMenuOpen: () => boolean,
): void {
  if (stickyTopBarWired) return;
  const bar = document.querySelector<HTMLElement>('.ti-topbar');
  if (!bar) return;
  stickyTopBarWired = true;
  let lastY = window.scrollY;
  let ticking = false;

  const update = () => {
    ticking = false;
    const mode = getMode();
    if (mode === 'static') {
      bar.classList.remove('is-scrolled', 'is-hidden');
      lastY = window.scrollY;
      return;
    }
    const y = window.scrollY;
    bar.classList.toggle('is-scrolled', y > 24);
    if (mode === 'smart_hide' && !isMenuOpen()) {
      if (y > 80 && y - lastY > 10) {
        bar.classList.add('is-hidden');
      } else if (lastY - y > 6 || y <= 40) {
        bar.classList.remove('is-hidden');
      }
    } else {
      bar.classList.remove('is-hidden');
    }
    lastY = y;
  };

  window.addEventListener(
    'scroll',
    () => {
      if (getMode() === 'static') return;
      if (!ticking) {
        ticking = true;
        requestAnimationFrame(update);
      }
    },
    { passive: true },
  );
}
