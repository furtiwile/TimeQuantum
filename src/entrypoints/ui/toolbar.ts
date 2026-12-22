import type { HostSnapshot, RangePeriod, ViewTab } from '../../domain/types';
import type { SpDataInput } from '../../domain/interfaces';
import { colorForKey } from '../../domain/config';
import { addDays, formatDisplayDate, formatDisplayMonth } from '../../domain/time';
import { $ } from './dom';
import { createCustomSelect, CustomSelectController } from './customControls';

let projectSelect: CustomSelectController | null = null;
let tagSelect: CustomSelectController | null = null;

export function getFilterSelects(): {
  project: CustomSelectController;
  tag: CustomSelectController;
} {
  if (!projectSelect) projectSelect = createCustomSelect($('tiProjectFilterWrap'), 'All Projects');
  if (!tagSelect) tagSelect = createCustomSelect($('tiTagFilterWrap'), 'All Tags');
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

  document.querySelectorAll<HTMLButtonElement>('[data-filter-group]').forEach((btn) => {
    btn.setAttribute('aria-pressed', String(btn.dataset.filterGroup === prefs.groupBy));
  });
}

export function effectiveRangePeriod(tab: ViewTab, selectedPeriod: RangePeriod): RangePeriod {
  return tab === 'activity' || tab === 'habits' ? selectedPeriod : tab;
}

export function syncToolbarUi(snapshot: HostSnapshot, anchorDay: string): void {
  const tab = snapshot.prefs.activeTab;
  const period = effectiveRangePeriod(tab, snapshot.prefs.selectedPeriod || 'today');
  const isOverview = tab !== 'activity' && tab !== 'habits';
  document.querySelectorAll<HTMLButtonElement>('[data-tab]').forEach((btn) => {
    const t = btn.dataset.tab as ViewTab;
    const isActive = t === tab || (!isOverview && t === period);
    btn.setAttribute('aria-pressed', String(isActive));
  });
  document.querySelectorAll<HTMLButtonElement>('[data-view="overview"]').forEach((btn) => {
    btn.setAttribute('aria-pressed', String(isOverview));
  });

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
  const hasActiveFilter =
    snapshot.prefs.selectedProjectId !== 'all' ||
    snapshot.prefs.selectedTagId !== 'all' ||
    snapshot.prefs.groupBy !== 'project';
  filterDot.classList.toggle('hidden', !hasActiveFilter);
  document.querySelectorAll<HTMLButtonElement>('[data-filter-group]').forEach((btn) => {
    btn.setAttribute('aria-pressed', String(btn.dataset.filterGroup === snapshot.prefs.groupBy));
  });
}

export function stepAnchorDay(tab: ViewTab, anchorDay: string, direction: -1 | 1, selectedPeriod: RangePeriod = 'today'): string {
  const period = effectiveRangePeriod(tab, selectedPeriod);
  if (period === 'today') return addDays(anchorDay, direction);
  if (period === 'week') return addDays(anchorDay, 7 * direction);
  if (period === 'year') return `${Number(anchorDay.slice(0, 4)) + direction}-01-01`;
  const [y, m] = anchorDay.split('-').map(Number);
  const next = new Date(y, m - 1 + direction, 1);
  return `${next.getFullYear()}-${String(next.getMonth() + 1).padStart(2, '0')}-01`;
}
