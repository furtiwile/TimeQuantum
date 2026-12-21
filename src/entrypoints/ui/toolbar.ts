import type { HostSnapshot, ViewTab } from '../../domain/types';
import type { SpDataInput } from '../../domain/interfaces';
import { addDays, formatDisplayDate, formatDisplayMonth } from '../../domain/time';
import { $ } from './dom';

export function populateFilterSelects(snapshot: HostSnapshot, spData: SpDataInput): void {
  const prefs = snapshot.prefs;

  const projSel = $<HTMLSelectElement>('tiProjectFilter');
  projSel.replaceChildren(new Option('All Projects', 'all'));
  for (const p of spData.projects) projSel.append(new Option(p.title || p.id, p.id));
  projSel.value = Array.from(projSel.options).some((o) => o.value === prefs.selectedProjectId)
    ? prefs.selectedProjectId
    : 'all';

  const tagSel = $<HTMLSelectElement>('tiTagFilter');
  tagSel.replaceChildren(new Option('All Tags', 'all'));
  for (const t of spData.tags) tagSel.append(new Option(t.title || t.id, t.id));
  tagSel.value = Array.from(tagSel.options).some((o) => o.value === prefs.selectedTagId)
    ? prefs.selectedTagId
    : 'all';

  $<HTMLSelectElement>('tiGroupBy').value = prefs.groupBy;
}

export function syncToolbarUi(snapshot: HostSnapshot, anchorDay: string): void {
  const tab = snapshot.prefs.activeTab;
  document.querySelectorAll<HTMLButtonElement>('[data-tab]').forEach((btn) => {
    btn.setAttribute('aria-pressed', String(btn.dataset.tab === tab));
  });

  const label = $('tiRangeLabel');
  if (tab === 'today') {
    label.textContent =
      anchorDay === snapshot.dayContext.todayStr
        ? `Today (${formatDisplayDate(anchorDay)})`
        : formatDisplayDate(anchorDay);
  } else if (tab === 'week') {
    label.textContent = `${formatDisplayDate(addDays(anchorDay, -6))} – ${formatDisplayDate(anchorDay)}`;
  } else if (tab === 'month' || tab === 'activity' || tab === 'habits') {
    label.textContent = formatDisplayMonth(anchorDay.slice(0, 7));
  } else {
    label.textContent = anchorDay.slice(0, 4);
  }
}

export function stepAnchorDay(tab: ViewTab, anchorDay: string, direction: -1 | 1): string {
  if (tab === 'today') return addDays(anchorDay, direction);
  if (tab === 'week') return addDays(anchorDay, 7 * direction);
  if (tab === 'year') return `${Number(anchorDay.slice(0, 4)) + direction}-01-01`;
  const [y, m] = anchorDay.split('-').map(Number);
  const next = new Date(y, m - 1 + direction, 1);
  return `${next.getFullYear()}-${String(next.getMonth() + 1).padStart(2, '0')}-01`;
}
