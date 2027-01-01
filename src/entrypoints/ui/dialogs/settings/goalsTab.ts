import type { HostSnapshot } from '../../../../domain/types';
import type { SpDataInput } from '../../../../domain/interfaces';
import { colorForKey } from '../../../../domain/config';
import { $, el } from '../../core/dom';

export interface GoalsTabDeps {
  snap: HostSnapshot;
  getSnapshot: () => HostSnapshot | null;
  spData: SpDataInput | null;
  onChange: () => void;
  onSavePrefs: () => Promise<void>;
}

/** Parses and clamps a weekly project goal input (0–168 hours), returning `null` to clear. */
export function normalizeProjectWeeklyGoal(raw: string): number | null {
  const val = Number(raw);
  if (!Number.isFinite(val) || val <= 0) return null;
  return Math.min(168, val);
}

export function renderGoalsTab({
  snap,
  getSnapshot,
  spData,
  onChange,
  onSavePrefs,
}: GoalsTabDeps): void {
  const goalsHost = $('tiProjectGoalsList');
  const projects = spData?.projects || [];
  if (projects.length === 0) {
    const empty = el('div', 'ti-setting-row');
    empty.append(el('span', 'text-muted text-sm', 'No projects found yet. Create projects in Super Productivity to set weekly targets.'));
    goalsHost.replaceChildren(empty);
    return;
  }

  const frag = document.createDocumentFragment();
  for (const p of projects) {
    const row = el('div', 'ti-setting-row');
    const nameWrap = el('span', 'ti-goal-name');
    const dot = el('span', 'ti-breakdown-dot');
    dot.style.background = colorForKey(p.id, p.theme?.primary);
    nameWrap.append(dot, el('span', '', p.title || p.id));

    const inputWrap = el('span', 'ti-goal-input-wrap');
    const input = el('input');
    input.type = 'number';
    input.min = '0';
    input.max = '168';
    input.step = '0.5';
    input.placeholder = '0';
    input.setAttribute('aria-label', `Weekly target hours for ${p.title || p.id}`);
    input.style.width = '76px';
    input.value = snap.prefs.projectWeeklyGoals?.[p.id] ? String(snap.prefs.projectWeeklyGoals[p.id]) : '';
    input.onchange = () => {
      const cur = getSnapshot();
      if (!cur) return;
      const goal = normalizeProjectWeeklyGoal(input.value);
      if (!cur.prefs.projectWeeklyGoals) cur.prefs.projectWeeklyGoals = {};
      if (goal !== null) {
        cur.prefs.projectWeeklyGoals[p.id] = goal;
        input.value = String(goal);
      } else {
        delete cur.prefs.projectWeeklyGoals[p.id];
        input.value = '';
      }
      onChange();
      void onSavePrefs();
    };
    inputWrap.append(input, el('span', '', 'h / wk'));
    row.append(nameWrap, inputWrap);
    frag.append(row);
  }
  goalsHost.replaceChildren(frag);
}
