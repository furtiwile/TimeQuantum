import {
  HostSnapshot,
  NonWorkGanttStyle,
  WorkClassification,
  WorkModeFilter,
  WorkTagConflictRule,
} from '../../../domain/types';
import type { SpDataInput } from '../../../domain/interfaces';
import { colorForKey } from '../../../domain/config';
import { $, el } from '../core/dom';

export interface WorkClassificationSectionDeps {
  getSnapshot: () => HostSnapshot | null;
  spData: SpDataInput | null;
  onChange: () => void;
  onSavePrefs: () => Promise<void>;
}

interface ChipItem {
  id: string;
  title: string;
  color?: string;
}

interface ChipGroupConfig {
  chipsHostId: string;
  workingSummaryId: string;
  nonWorkingSummaryId: string;
  workingKey: 'workingTagIds' | 'workingProjectIds';
  nonWorkingKey: 'nonWorkingTagIds' | 'nonWorkingProjectIds';
  emptyMessage: string;
  collectItems: (snap: HostSnapshot) => ChipItem[];
}

function sortByTitle(items: ChipItem[]): ChipItem[] {
  return items
    .map((item) => ({ item, lower: item.title.toLowerCase() }))
    .sort((a, b) => (a.lower < b.lower ? -1 : a.lower > b.lower ? 1 : 0))
    .map((entry) => entry.item);
}

/** Syncs Work Classification toggles, summary boxes, and project/tag assignment chips. */
export function wireWorkClassificationSection({
  getSnapshot,
  spData,
  onChange,
  onSavePrefs,
}: WorkClassificationSectionDeps): () => void {
  const syncToggles = () => {
    const cur = getSnapshot();
    if (!cur) return;
    document.querySelectorAll<HTMLButtonElement>('[data-default-work-mode]').forEach((btn) => {
      btn.setAttribute('aria-pressed', String(btn.dataset.defaultWorkMode === (cur.prefs.defaultWorkMode || 'all')));
    });
    document.querySelectorAll<HTMLButtonElement>('[data-default-work-class]').forEach((btn) => {
      btn.setAttribute(
        'aria-pressed',
        String(btn.dataset.defaultWorkClass === (cur.prefs.defaultWorkClassification || 'working')),
      );
    });
    document.querySelectorAll<HTMLButtonElement>('[data-work-conflict]').forEach((btn) => {
      btn.setAttribute('aria-pressed', String(btn.dataset.workConflict === (cur.prefs.workTagConflictRule || 'working_wins')));
    });
    document.querySelectorAll<HTMLButtonElement>('[data-nonwork-gantt-style]').forEach((btn) => {
      btn.setAttribute(
        'aria-pressed',
        String(btn.dataset.nonworkGanttStyle === (cur.prefs.nonWorkGanttStyle || 'stripes')),
      );
    });
  };

  const renderChipGroup = (cfg: ChipGroupConfig) => {
    const cur = getSnapshot();
    if (!cur) return;
    const chipsHost = $(cfg.chipsHostId);
    const workSummary = $(cfg.workingSummaryId);
    const nonWorkSummary = $(cfg.nonWorkingSummaryId);
    chipsHost.replaceChildren();

    const items = cfg.collectItems(cur);
    const titleById = new Map(items.map((item) => [item.id, item.title]));
    const workingSet = new Set(cur.prefs[cfg.workingKey] || []);
    const nonWorkingSet = new Set(cur.prefs[cfg.nonWorkingKey] || []);

    const labelFor = (id: string) => titleById.get(id) || id;
    workSummary.textContent = workingSet.size ? Array.from(workingSet).map(labelFor).join(', ') : 'None';
    nonWorkSummary.textContent = nonWorkingSet.size ? Array.from(nonWorkingSet).map(labelFor).join(', ') : 'None';

    if (items.length === 0) {
      chipsHost.append(el('span', 'text-muted text-sm', cfg.emptyMessage));
      return;
    }

    const chipsFrag = document.createDocumentFragment();
    for (const item of items) {
      const state: 'unassigned' | 'working' | 'non_working' = workingSet.has(item.id)
        ? 'working'
        : nonWorkingSet.has(item.id)
          ? 'non_working'
          : 'unassigned';
      const chip = el(
        'button',
        state === 'working'
          ? 'ti-tag-chip ti-tag-chip--working'
          : state === 'non_working'
            ? 'ti-tag-chip ti-tag-chip--non_working'
            : 'ti-tag-chip',
      );
      chip.type = 'button';
      const dot = el('span', 'ti-breakdown-dot');
      dot.style.background = colorForKey(item.id, item.color);
      const stateTag = state === 'working' ? ' · W' : state === 'non_working' ? ' · NW' : '';
      chip.append(dot, document.createTextNode(`${item.title}${stateTag}`));
      chip.title =
        state === 'unassigned'
          ? 'Click to mark as Working'
          : state === 'working'
            ? 'Click to mark as Non-Working'
            : 'Click to unassign';
      chip.addEventListener('click', () => {
        const latest = getSnapshot();
        if (!latest) return;
        const w = new Set(latest.prefs[cfg.workingKey] || []);
        const nw = new Set(latest.prefs[cfg.nonWorkingKey] || []);
        if (state === 'unassigned') {
          w.add(item.id);
          nw.delete(item.id);
        } else if (state === 'working') {
          w.delete(item.id);
          nw.add(item.id);
        } else {
          w.delete(item.id);
          nw.delete(item.id);
        }
        latest.prefs[cfg.workingKey] = Array.from(w);
        latest.prefs[cfg.nonWorkingKey] = Array.from(nw);
        renderChipGroup(cfg);
        onChange();
        void onSavePrefs();
      });
      chipsFrag.append(chip);
    }
    chipsHost.replaceChildren(chipsFrag);
  };

  const projectGroup: ChipGroupConfig = {
    chipsHostId: 'tiWorkProjectChips',
    workingSummaryId: 'tiWorkingProjectsSummary',
    nonWorkingSummaryId: 'tiNonWorkingProjectsSummary',
    workingKey: 'workingProjectIds',
    nonWorkingKey: 'nonWorkingProjectIds',
    emptyMessage: 'No projects found yet. Create projects in Super Productivity to classify them.',
    collectItems: (snap) => {
      const map = new Map<string, ChipItem>();
      for (const [id, title] of Object.entries(snap.store.projectTitles || {})) {
        if (id) map.set(id, { id, title: title || id });
      }
      for (const p of spData?.projects || []) {
        map.set(p.id, { id: p.id, title: p.title || p.id, color: p.theme?.primary });
      }
      return sortByTitle(Array.from(map.values()));
    },
  };

  const tagGroup: ChipGroupConfig = {
    chipsHostId: 'tiWorkTagChips',
    workingSummaryId: 'tiWorkingTagsSummary',
    nonWorkingSummaryId: 'tiNonWorkingTagsSummary',
    workingKey: 'workingTagIds',
    nonWorkingKey: 'nonWorkingTagIds',
    emptyMessage: 'No tags found yet. Create tags in Super Productivity to classify them.',
    collectItems: (snap) => {
      const map = new Map<string, ChipItem>();
      for (const [id, title] of Object.entries(snap.store.tagTitles || {})) {
        if (id) map.set(id, { id, title: title || id });
      }
      for (const t of spData?.tags || []) {
        map.set(t.id, { id: t.id, title: t.title || t.id, color: (t as { color?: string }).color });
      }
      return sortByTitle(Array.from(map.values()));
    },
  };

  document.querySelectorAll<HTMLButtonElement>('[data-default-work-mode]').forEach((btn) => {
    btn.onclick = () => {
      const cur = getSnapshot();
      if (!cur) return;
      cur.prefs.defaultWorkMode = btn.dataset.defaultWorkMode as WorkModeFilter;
      syncToggles();
      void onSavePrefs();
    };
  });
  document.querySelectorAll<HTMLButtonElement>('[data-default-work-class]').forEach((btn) => {
    btn.onclick = () => {
      const cur = getSnapshot();
      if (!cur) return;
      cur.prefs.defaultWorkClassification = btn.dataset.defaultWorkClass as WorkClassification;
      syncToggles();
      onChange();
      void onSavePrefs();
    };
  });
  document.querySelectorAll<HTMLButtonElement>('[data-work-conflict]').forEach((btn) => {
    btn.onclick = () => {
      const cur = getSnapshot();
      if (!cur) return;
      cur.prefs.workTagConflictRule = btn.dataset.workConflict as WorkTagConflictRule;
      syncToggles();
      onChange();
      void onSavePrefs();
    };
  });
  document.querySelectorAll<HTMLButtonElement>('[data-nonwork-gantt-style]').forEach((btn) => {
    btn.onclick = () => {
      const cur = getSnapshot();
      if (!cur) return;
      cur.prefs.nonWorkGanttStyle = btn.dataset.nonworkGanttStyle as NonWorkGanttStyle;
      syncToggles();
      onChange();
      void onSavePrefs();
    };
  });

  syncToggles();
  renderChipGroup(projectGroup);
  renderChipGroup(tagGroup);
  return syncToggles;
}
