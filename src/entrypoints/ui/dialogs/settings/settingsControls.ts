import type { HostSnapshot } from '../../../../domain/types';
import { $, el } from '../../core/dom';
import { closeActivePopover, hasActivePopover, wireDialogBackdropClose } from '../../components/customControls';

export type SettingsTabId = 'general' | 'dashboard' | 'goals' | 'power' | 'data';

let activeSettingsTab: SettingsTabId = 'general';
let refreshDataTabFn: ((snap: HostSnapshot | null) => void) | null = null;
let customizeBackdropWired = false;
let settingsTabsWired = false;
let searchWired = false;

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  const kb = bytes / 1024;
  return kb < 1024 ? `${kb.toFixed(1)} KB` : `${(kb / 1024).toFixed(2)} MB`;
}

export function createSwitchRow(
  title: string,
  desc: string,
  checked: boolean,
  onChange: (next: boolean) => void,
): HTMLElement {
  const row = el('div', 'ti-setting-row');
  const info = el('div', 'ti-setting-info');
  info.append(el('div', 'ti-setting-title', title));
  if (desc) info.append(el('div', 'ti-setting-desc', desc));

  const sw = el('label', 'ti-switch');
  const cb = el('input');
  cb.type = 'checkbox';
  cb.checked = checked;
  cb.setAttribute('aria-label', title);
  cb.addEventListener('change', () => onChange(cb.checked));
  sw.append(cb, el('span', 'ti-switch-track'));

  row.append(info, sw);
  return row;
}

export function registerDataTabRefresher(fn: (snap: HostSnapshot | null) => void): void {
  refreshDataTabFn = fn;
}

export function getActiveSettingsTab(): SettingsTabId {
  return activeSettingsTab;
}

export function clearSearchClasses(dialog: HTMLElement): void {
  dialog.querySelectorAll('.ti-search-hidden').forEach((node) => node.classList.remove('ti-search-hidden'));
}

export function selectSettingsTab(tab: SettingsTabId, getSnapshot: () => HostSnapshot | null): void {
  activeSettingsTab = tab;
  document.querySelectorAll<HTMLButtonElement>('[data-settings-tab]').forEach((btn) => {
    btn.setAttribute('aria-selected', String(btn.dataset.settingsTab === tab));
  });
  document.querySelectorAll<HTMLElement>('[data-settings-panel]').forEach((panel) => {
    panel.classList.toggle('hidden', panel.dataset.settingsPanel !== tab);
  });
  if (tab === 'data') {
    refreshDataTabFn?.(getSnapshot());
  }
}

export function applySettingsSearch(query: string, getSnapshot: () => HostSnapshot | null): void {
  const q = query.trim().toLowerCase();
  const dialog = $('tiCustomizeDialog');
  const clearBtn = $('tiSettingsSearchClear');
  const emptyEl = $('tiSettingsSearchEmpty');

  clearSearchClasses(dialog);
  clearBtn.classList.toggle('hidden', q.length === 0);

  if (!q) {
    emptyEl.classList.add('hidden');
    selectSettingsTab(activeSettingsTab, getSnapshot);
    return;
  }

  let matchedPanels = 0;
  dialog.querySelectorAll<HTMLElement>('[data-settings-panel]').forEach((panel) => {
    let panelMatch = false;

    panel.querySelectorAll<HTMLElement>('.ti-setting-card').forEach((card) => {
      const headText = (card.querySelector('.ti-setting-card-head')?.textContent || '').toLowerCase();
      const headMatches = headText.includes(q);
      const rows = Array.from(card.querySelectorAll<HTMLElement>('.ti-setting-row'));

      if (rows.length === 0) {
        const match = (card.textContent || '').toLowerCase().includes(q);
        card.classList.toggle('ti-search-hidden', !match);
        if (match) panelMatch = true;
        return;
      }

      let anyRowMatch = false;
      for (const row of rows) {
        const match = headMatches || (row.textContent || '').toLowerCase().includes(q);
        row.classList.toggle('ti-search-hidden', !match);
        if (match) anyRowMatch = true;
      }
      card.classList.toggle('ti-search-hidden', !anyRowMatch);
      if (anyRowMatch) {
        panelMatch = true;
        const details = card.querySelector<HTMLDetailsElement>('.ti-subdetails');
        if (details && details.querySelector('.ti-setting-row:not(.ti-search-hidden)')) {
          details.open = true;
        }
      }
    });

    panel.querySelectorAll<HTMLElement>('.ti-preset-cards').forEach((grid) => {
      const cards = Array.from(grid.querySelectorAll<HTMLElement>('.ti-preset-card'));
      let anyPreset = false;
      for (const pc of cards) {
        const match = (pc.textContent || '').toLowerCase().includes(q);
        pc.classList.toggle('ti-search-hidden', !match);
        if (match) anyPreset = true;
      }
      const wrapper = grid.parentElement;
      if (wrapper && wrapper !== panel) {
        wrapper.classList.toggle('ti-search-hidden', !anyPreset);
      } else {
        grid.classList.toggle('ti-search-hidden', !anyPreset);
      }
      if (anyPreset) panelMatch = true;
    });

    panel.querySelectorAll<HTMLElement>(':scope > .ti-info-note').forEach((note) => {
      const match = (note.textContent || '').toLowerCase().includes(q);
      note.classList.toggle('ti-search-hidden', !match);
      if (match) panelMatch = true;
    });

    panel.querySelectorAll<HTMLElement>(':scope > .ti-stat-chips, :scope > .ti-warn-banner').forEach((elItem) => {
      elItem.classList.toggle('ti-search-hidden', !(elItem.textContent || '').toLowerCase().includes(q));
    });

    panel.classList.toggle('hidden', !panelMatch);
    if (panelMatch) {
      matchedPanels += 1;
      if (panel.dataset.settingsPanel === 'data') {
        refreshDataTabFn?.(getSnapshot());
      }
    }
  });

  emptyEl.classList.toggle('hidden', matchedPanels > 0);
}

/** Wires dialog backdrop close, tab buttons, and search bar once per page lifetime. */
export function wireSettingsChrome(
  dialog: HTMLDialogElement,
  getSnapshot: () => HostSnapshot | null,
  onClose?: () => void,
): void {
  if (!customizeBackdropWired) {
    customizeBackdropWired = true;
    wireDialogBackdropClose(dialog);
    dialog.addEventListener('cancel', (e) => {
      if (hasActivePopover() || dialog.querySelector('.ti-select-wrap.is-open, .ti-time-wrap.is-open')) {
        e.preventDefault();
        closeActivePopover();
      }
    });
    $('tiSettingsCloseBtn').addEventListener('click', () => dialog.close());
    if (onClose) dialog.addEventListener('close', onClose);
  }

  if (!settingsTabsWired) {
    settingsTabsWired = true;
    document.querySelectorAll<HTMLButtonElement>('[data-settings-tab]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const searchInput = $<HTMLInputElement>('tiSettingsSearchInput');
        if (searchInput.value) {
          searchInput.value = '';
          clearSearchClasses(dialog);
          $('tiSettingsSearchClear').classList.add('hidden');
          $('tiSettingsSearchEmpty').classList.add('hidden');
        }
        selectSettingsTab(btn.dataset.settingsTab as SettingsTabId, getSnapshot);
      });
    });
  }

  if (!searchWired) {
    searchWired = true;
    const searchInput = $<HTMLInputElement>('tiSettingsSearchInput');
    const clearBtn = $('tiSettingsSearchClear');
    searchInput.addEventListener('input', () => applySettingsSearch(searchInput.value, getSnapshot));
    clearBtn.addEventListener('click', () => {
      searchInput.value = '';
      applySettingsSearch('', getSnapshot);
      searchInput.focus();
    });
  }
}
