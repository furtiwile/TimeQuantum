import {
  BackupPayload,
  BootView,
  DEFAULT_TOGGLES,
  DeviceLayoutMode,
  DevicePowerPrefs,
  GroupByMode,
  HeartbeatIntervalMinutes,
  HostSnapshot,
  NotesCompressionMode,
  NotesStorageEstimateReport,
  PowerPresetId,
  RangePeriod,
  TopBarMode,
  VisualToggles,
} from '../../../domain/types';
import type { FileDownloadPort, SpDataInput } from '../../../domain/interfaces';
import {
  LAPTOP_ESSENTIALS_TOGGLES,
  MOBILE_ESSENTIALS_TOGGLES,
  clampHoverIdleSeconds,
  clampNotesCompressionDays,
  colorForKey,
  createPowerPreset,
  hasPendingHookDetach,
  normalizeNotesCompressionMode,
  resolveEffectiveToggles,
} from '../../../domain/config';
import { buildSessionsCsv, parseBackupJson, serializeBackupJson } from '../../../application/storage/exportService';
import { $, el } from '../core/dom';
import { sendHostMessage } from '../core/hostClient';
import { createCustomSelect, CustomSelectController } from '../components/customControls';
import { syncTopBarMode } from '../components/toolbar';

type SettingsTabId = 'general' | 'dashboard' | 'goals' | 'power' | 'data';

interface ToggleDef {
  key: keyof VisualToggles;
  title: string;
  desc: string;
}

interface ChartGroupDef {
  label: string;
  items: ReadonlyArray<ToggleDef>;
}

let defaultProjSelect: CustomSelectController | null = null;
let defaultTagSelect: CustomSelectController | null = null;
let activeSettingsTab: SettingsTabId = 'general';
let refreshDataTabFn: ((snap: HostSnapshot | null) => void) | null = null;
let deviceSaveTimer: ReturnType<typeof setTimeout> | null = null;
let idleSaveTimer: ReturnType<typeof setTimeout> | null = null;
let customizeBackdropWired = false;
let settingsTabsWired = false;

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  const kb = bytes / 1024;
  return kb < 1024 ? `${kb.toFixed(1)} KB` : `${(kb / 1024).toFixed(2)} MB`;
}

export const CHART_GROUPS: ReadonlyArray<ChartGroupDef> = [
  {
    label: 'Timelines & Daily',
    items: [
      { key: 'showChartGantt', title: 'Timeline (Gantt)', desc: 'Shows each work block, break, and idle span on a clock axis so you can see exactly when you focused during Today or the last 7 days.' },
      { key: 'showChartDailyBars', title: 'Daily Focus Bars', desc: 'Stacked bar chart of total tracked work per day, colored by Project, Tag, or Task, with your daily focus goal line overlaid.' },
      { key: 'showChartMonthCalendar', title: 'Monthly Calendar Heatmap', desc: 'Day-by-day color intensity grid shown on the Month tab to spot strong weeks, gaps, and rest days.' },
      { key: 'showChartYearOverview', title: 'Year Overview', desc: '12-month bar totals plus a full-year GitHub-style calendar heatmap shown on the Year tab.' },
    ],
  },
  {
    label: 'Focus & Patterns',
    items: [
      { key: 'showChartFocusRatio', title: 'Focus Ratio', desc: 'Donut split between Deep Work (at or above your deep-work threshold), Shallow Work, Breaks, and discarded Idle time.' },
      { key: 'showChartTopTasks', title: 'Breakdown', desc: 'Ranked list and donut showing where your time went, grouped by Project, Tag, or Task (with weekly target bars if set).' },
      { key: 'showChartHistograms', title: 'Session & Break Lengths', desc: 'Distribution histograms showing how long your focus blocks and breaks usually last.' },
      { key: 'showChartFatigueCurve', title: 'Break Timing & Fatigue Curve', desc: 'Plots average session length by hour of day and compares break recovery after deep vs. shallow blocks.' },
      { key: 'showChartWorkdayDrift', title: 'Workday Start / End Drift', desc: 'Tracks when you start and finish each day over time, with configurable reference lines (avg, median, p25/p75, or earliest/latest).' },
      { key: 'showChartHourHeatmap', title: 'Hour-of-Day Heatmap', desc: 'Highlights which hours across the day consistently produce your highest focused minutes.' },
    ],
  },
  {
    label: 'Trends & Habits',
    items: [
      { key: 'showChartWeeklyTrend', title: 'Last 12 Weeks', desc: 'Long-term weekly focus totals compared against your weekly target (daily goal × workdays).' },
      { key: 'showChartFocusTrend', title: 'Focus vs. Fragmentation Trend', desc: 'Tracks deep-work percentage, average session length, and context switches per hour over time.' },
      { key: 'showChartHabits', title: 'Habits & Focus Correlation', desc: 'Displays habit streaks, clickable day heatmaps, and how much more or less you focus on active vs. inactive habit days.' },
    ],
  },
  {
    label: 'Planning & Telemetry',
    items: [
      { key: 'showChartEstimateAccuracy', title: 'Estimate vs. Actual Accuracy', desc: 'Compares your planned task time estimates against actual tracked time to calibrate future estimates.' },
      { key: 'showChartVelocity', title: 'Task Completion & Velocity', desc: 'Shows how many tasks you complete each day and your average creation-to-completion cycle time.' },
      { key: 'showChartGoalHistory', title: 'Daily Goal History', desc: 'Records which past days hit your daily focus goal snapshot (even if you later change your goal) plus streaks.' },
      { key: 'showChartPlanAdherence', title: 'Plan Adherence', desc: 'Snapshots tasks planned for today once per day and compares planned completions against unplanned work.' },
      { key: 'showChartReschedule', title: 'Reschedules & Recurring Tasks', desc: 'Counts tasks pushed to later days plus recurring task outcomes (done, skipped/"won\'t do", or auto-replaced missed).' },
      { key: 'showChartTagTrend', title: 'Historical Tag Breakdown', desc: 'Tracks time per tag using frozen tag snapshots so renaming or removing tags later never rewrites history.' },
      { key: 'showChartDeviceBreakdown', title: 'Per-Device Breakdown', desc: 'Splits tracked focus time across your synced devices using the friendly labels set in Power & Device.' },
    ],
  },
];

export const CHART_TOGGLE_DEFS: ReadonlyArray<[keyof VisualToggles, string]> = CHART_GROUPS.flatMap((g) =>
  g.items.map((item) => [item.key, item.title] as [keyof VisualToggles, string]),
);

const KPI_FEATURE_DEFS: ReadonlyArray<ToggleDef> = [
  { key: 'showInsightContextSwitches', title: 'Context-switch counter', desc: 'Shows total task switches and average switches per focused hour in the KPI row.' },
  { key: 'showInsightDeepWork', title: 'Deep-work & longest session KPI', desc: 'Displays the percentage of time spent in deep-work blocks and your longest uninterrupted session.' },
  { key: 'showInsightPeriodComparison', title: 'Period-over-period delta', desc: 'Adds green/red % change badges comparing the current range to the previous matching period.' },
  { key: 'showInsightWorkdaySpan', title: 'Workday span & consistency', desc: 'Shows your average start–end workday hours and a 0–100 schedule consistency score.' },
  { key: 'showFeatureSessionSplitMerge', title: 'Session split & merge controls', desc: 'Adds "Split in half" in the Edit Entry dialog and a merge button between adjacent Activity log rows.' },
  { key: 'showFeatureProjectGoals', title: 'Per-project weekly target bars', desc: 'Shows mini goal progress bars under projects inside the Breakdown list (configure targets in Goals).' },
  { key: 'showFeatureComparePeriods', title: 'Compare two periods button', desc: 'Shows the side-by-side period comparison icon in the top bar.' },
];

const CALLOUT_TOGGLE_DEFS: ReadonlyArray<ToggleDef> = [
  { key: 'showCalloutFragmentedFocus', title: 'Fragmented focus / strong deep work', desc: 'Highlights days with strong deep-work ratio (60%+) or warns when most time is fragmented into short blocks.' },
  { key: 'showCalloutLongStretch', title: 'Long stretch without break', desc: 'Alerts when a single session or back-to-back run goes long without a pause.' },
  { key: 'showCalloutHighSwitching', title: 'High context switching', desc: 'Flags periods where rapid task switching may be hurting sustained focus.' },
  { key: 'showCalloutPeakWindow', title: 'Peak focus window', desc: 'Calls out the clock window where you accumulate the most focused minutes.' },
  { key: 'showCalloutBestDeepWindow', title: 'Best deep-work window', desc: 'Identifies the time of day that produces your longest uninterrupted deep-work sessions.' },
  { key: 'showCalloutInterruptedTask', title: 'Interrupted task alert', desc: 'Highlights tasks repeatedly paused early or switched away from.' },
];

export const INSIGHT_TOGGLE_DEFS: ReadonlyArray<[keyof VisualToggles, string]> = [
  ...KPI_FEATURE_DEFS,
  { key: 'showInsightCallouts' as keyof VisualToggles, title: 'Smart coaching callouts (all)', desc: '' },
  ...CALLOUT_TOGGLE_DEFS,
].map((item): [keyof VisualToggles, string] => [item.key, item.title]);

type PowerBoolKey =
  | 'localOnlyHeartbeat'
  | 'deferMaintenanceToUiOpen'
  | 'enableActionHook'
  | 'enableTaskEventHooks'
  | 'syncNotesOnDevice'
  | 'liveUiRefresh'
  | 'lazyMountCharts'
  | 'disableChartAnimations'
  | 'capChartDpr';

const DISPLAY_POWER_DEFS: ReadonlyArray<{ key: PowerBoolKey; title: string; desc: string }> = [
  { key: 'lazyMountCharts', title: 'Lazy-load charts on scroll', desc: 'Defers creating ECharts canvases until a card approaches the viewport. Significantly cuts initial open time and memory on phones and laptops.' },
  { key: 'disableChartAnimations', title: 'Disable chart animations', desc: 'Renders charts immediately without transition frames for snappier switches and lower GPU/CPU draw.' },
  { key: 'capChartDpr', title: 'Cap chart resolution to 1×', desc: 'Draws canvases at 1× pixel density instead of 2×–3× Retina scaling (4×–9× fewer pixels per chart — major GPU & battery win).' },
  { key: 'liveUiRefresh', title: 'Live auto-refresh while open', desc: 'Ticks the active timer banner every 15s and auto-refreshes when SP data changes. Turn off to refresh manually via the Refresh button.' },
];

const BACKGROUND_POWER_DEFS: ReadonlyArray<{ key: PowerBoolKey; title: string; desc: string }> = [
  { key: 'localOnlyHeartbeat', title: 'Local-only heartbeat checkpoint', desc: 'Writes only a ~150B local checkpoint instead of stringifying, gzipping, and syncing your entire history while a timer is running.' },
  { key: 'deferMaintenanceToUiOpen', title: 'Defer startup & daily scans', desc: 'Skips cold-start archive, habits, telemetry, and rollup scans until you open TimeQuantum — keeps app boot fast on mobile and laptops.' },
  { key: 'enableActionHook', title: 'Track breaks & reschedules (ACTION hook)', desc: 'Biggest idle battery win when turned off. Loses explicit SP break clicks and real-time reschedules; derived break gaps between sessions still work.' },
  { key: 'enableTaskEventHooks', title: 'Track completions & recurring skips', desc: 'Records task completion velocity and recurring "won\'t do" deletions immediately. Session tracking and time totals stay unaffected when off.' },
  { key: 'syncNotesOnDevice', title: 'Sync & compress task notes here', desc: 'When off, this device skips loading and DEFLATE-compressing task notes. Notes edited here still sync normally from your other devices.' },
];

function createSwitchRow(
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

let searchWired = false;

function clearSearchClasses(dialog: HTMLElement): void {
  dialog.querySelectorAll('.ti-search-hidden').forEach((node) => node.classList.remove('ti-search-hidden'));
}

function applySettingsSearch(query: string, getSnapshot: () => HostSnapshot | null): void {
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
  document.querySelectorAll<HTMLElement>('[data-settings-panel]').forEach((panel) => {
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

function selectSettingsTab(tab: SettingsTabId, getSnapshot: () => HostSnapshot | null): void {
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

export function openCustomizeDialog(
  getSnapshot: () => HostSnapshot | null,
  onChange: () => void,
  onSavePrefs: () => Promise<void>,
  spData: SpDataInput | null = null,
  onDeviceLabelSaved?: (next: HostSnapshot) => void,
  onPowerPrefsSaved?: (next: HostSnapshot) => void,
): void {
  const snap = getSnapshot();
  if (!snap) return;

  const dialog = $<HTMLDialogElement>('tiCustomizeDialog');
  if (!customizeBackdropWired) {
    customizeBackdropWired = true;
    dialog.addEventListener('click', (e) => {
      if (e.target !== dialog) return;
      const rect = dialog.getBoundingClientRect();
      const inside =
        e.clientX >= rect.left &&
        e.clientX <= rect.right &&
        e.clientY >= rect.top &&
        e.clientY <= rect.bottom;
      if (!inside) dialog.close();
    });
    $('tiSettingsCloseBtn').addEventListener('click', () => dialog.close());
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

  const persistPower = async (nextPower: DevicePowerPrefs) => {
    const cur = getSnapshot();
    if (cur) cur.powerPrefs = nextPower;
    syncPowerUi();
    renderChartGroups();
    try {
      const res = await sendHostMessage<{ ok: boolean; snapshot: HostSnapshot }>({
        type: 'saveDevicePowerPrefs',
        powerPrefs: nextPower,
      });
      onPowerPrefsSaved?.(res.snapshot);
      syncPowerUi();
    } catch {
      onChange();
    }
  };

  const setScopeBadge = (isLocal: boolean) => {
    const badge = $('tiChartsScopeBadge');
    badge.classList.toggle('ti-scope-pill--local', isLocal);
    badge.replaceChildren(
      el('span', 'material-icons', isLocal ? 'devices' : 'cloud_done'),
      document.createTextNode(isLocal ? 'This device only' : 'Synced'),
    );
  };

  const renderChartGroups = () => {
    const cur = getSnapshot();
    if (!cur) return;
    const isLocal = cur.powerPrefs.useDeviceChartOverrides;
    const effective = resolveEffectiveToggles(cur.prefs.toggles, cur.powerPrefs);
    setScopeBadge(isLocal);

    const host = $('tiChartToggles');
    host.replaceChildren();
    for (const group of CHART_GROUPS) {
      const card = el('div', 'ti-setting-card');
      const head = el('div', 'ti-setting-card-head');
      head.append(el('span', '', group.label));

      const actions = el('div', 'ti-group-actions');
      const setAll = (val: boolean) => {
        const latest = getSnapshot();
        if (!latest) return;
        if (latest.powerPrefs.useDeviceChartOverrides) {
          const patch: Partial<VisualToggles> = { ...latest.powerPrefs.deviceChartToggles };
          for (const item of group.items) patch[item.key] = val;
          void persistPower({ ...latest.powerPrefs, preset: 'custom', deviceChartToggles: patch });
        } else {
          for (const item of group.items) latest.prefs.toggles[item.key] = val;
          onChange();
          renderChartGroups();
          void onSavePrefs();
        }
      };
      const allBtn = el('button', 'ti-link-btn', 'All');
      allBtn.type = 'button';
      allBtn.addEventListener('click', () => setAll(true));
      const noneBtn = el('button', 'ti-link-btn', 'None');
      noneBtn.type = 'button';
      noneBtn.addEventListener('click', () => setAll(false));
      actions.append(allBtn, noneBtn);
      head.append(actions);
      card.append(head);

      for (const item of group.items) {
        card.append(
          createSwitchRow(item.title, item.desc, effective[item.key], (checked) => {
            const latest = getSnapshot();
            if (!latest) return;
            if (latest.powerPrefs.useDeviceChartOverrides) {
              void persistPower({
                ...latest.powerPrefs,
                preset: 'custom',
                deviceChartToggles: { ...latest.powerPrefs.deviceChartToggles, [item.key]: checked },
              });
            } else {
              latest.prefs.toggles[item.key] = checked;
              onChange();
              void onSavePrefs();
            }
          }),
        );
      }
      host.append(card);
    }
  };

  const renderInsightsAndCallouts = () => {
    const cur = getSnapshot();
    if (!cur) return;
    const insightHost = $('tiInsightToggles');
    insightHost.replaceChildren();
    for (const item of KPI_FEATURE_DEFS) {
      insightHost.append(
        createSwitchRow(item.title, item.desc, cur.prefs.toggles[item.key], (checked) => {
          const latest = getSnapshot();
          if (!latest) return;
          latest.prefs.toggles[item.key] = checked;
          onChange();
          void onSavePrefs();
        }),
      );
    }

    const masterCb = $<HTMLInputElement>('tiMasterCalloutsCb');
    const details = $<HTMLDetailsElement>('tiCalloutDetails');
    masterCb.checked = cur.prefs.toggles.showInsightCallouts;
    details.classList.toggle('ti-subdetails--dimmed', !masterCb.checked);
    masterCb.onchange = () => {
      const latest = getSnapshot();
      if (!latest) return;
      latest.prefs.toggles.showInsightCallouts = masterCb.checked;
      details.classList.toggle('ti-subdetails--dimmed', !masterCb.checked);
      onChange();
      void onSavePrefs();
    };

    const calloutHost = $('tiCalloutToggles');
    calloutHost.replaceChildren();
    for (const item of CALLOUT_TOGGLE_DEFS) {
      calloutHost.append(
        createSwitchRow(item.title, item.desc, cur.prefs.toggles[item.key], (checked) => {
          const latest = getSnapshot();
          if (!latest) return;
          latest.prefs.toggles[item.key] = checked;
          onChange();
          void onSavePrefs();
        }),
      );
    }
  };

  const renderPowerRows = (hostId: string, defs: ReadonlyArray<{ key: PowerBoolKey; title: string; desc: string }>) => {
    const cur = getSnapshot();
    if (!cur) return;
    const host = $(hostId);
    host.replaceChildren();
    for (const item of defs) {
      host.append(
        createSwitchRow(item.title, item.desc, cur.powerPrefs[item.key], (checked) => {
          const latest = getSnapshot();
          if (!latest) return;
          void persistPower({ ...latest.powerPrefs, preset: 'custom', [item.key]: checked });
        }),
      );
    }
  };

  const syncPowerUi = () => {
    const cur = getSnapshot();
    if (!cur) return;
    const pp = cur.powerPrefs;
    document.querySelectorAll<HTMLButtonElement>('[data-power-preset]').forEach((btn) => {
      btn.setAttribute('aria-pressed', String(btn.dataset.powerPreset === pp.preset));
    });
    document.querySelectorAll<HTMLButtonElement>('[data-layout-mode]').forEach((btn) => {
      btn.setAttribute('aria-pressed', String(btn.dataset.layoutMode === pp.layoutMode));
    });
    document.querySelectorAll<HTMLButtonElement>('[data-heartbeat-min]').forEach((btn) => {
      btn.setAttribute('aria-pressed', String(Number(btn.dataset.heartbeatMin) === pp.heartbeatMinutes));
    });
    document.querySelectorAll<HTMLButtonElement>('[data-device-group]').forEach((btn) => {
      btn.setAttribute('aria-pressed', String(btn.dataset.deviceGroup === pp.deviceDefaultGroupBy));
    });
    $<HTMLInputElement>('tiUseDeviceChartsCb').checked = pp.useDeviceChartOverrides;
    $('tiDeviceChartPresets').classList.toggle('hidden', !pp.useDeviceChartOverrides);
    setScopeBadge(pp.useDeviceChartOverrides);

    const pending = hasPendingHookDetach(pp, cur.registeredHooks);
    $('tiHookReloadWarn').classList.toggle('hidden', !pending.any);
    $('tiPowerTabWarnDot').classList.toggle('hidden', !pending.any);
    if (pending.any) {
      const names: string[] = [];
      if (pending.action) names.push('ACTION hook');
      if (pending.taskEvents) names.push('Task completion/delete hooks');
      $('tiHookReloadWarnText').textContent = `${names.join(' and ')} muted now — reload the app/plugin to fully detach from Super Productivity for zero bridge overhead.`;
    }

    renderPowerRows('tiDisplayPowerToggles', DISPLAY_POWER_DEFS);
    renderPowerRows('tiBackgroundPowerToggles', BACKGROUND_POWER_DEFS);
  };

  const isNarrow = window.matchMedia?.('(pointer: coarse)').matches || window.innerWidth <= 720;
  document.querySelectorAll<HTMLButtonElement>('[data-power-preset]').forEach((btn) => {
    btn.onclick = () => {
      const preset = btn.dataset.powerPreset as Exclude<PowerPresetId, 'custom'>;
      void persistPower(createPowerPreset(preset, isNarrow));
    };
  });
  document.querySelectorAll<HTMLButtonElement>('[data-layout-mode]').forEach((btn) => {
    btn.onclick = () => {
      const cur = getSnapshot();
      if (!cur) return;
      void persistPower({ ...cur.powerPrefs, preset: 'custom', layoutMode: btn.dataset.layoutMode as DeviceLayoutMode });
    };
  });
  document.querySelectorAll<HTMLButtonElement>('[data-heartbeat-min]').forEach((btn) => {
    btn.onclick = () => {
      const cur = getSnapshot();
      if (!cur) return;
      void persistPower({
        ...cur.powerPrefs,
        preset: 'custom',
        heartbeatMinutes: Number(btn.dataset.heartbeatMin) as HeartbeatIntervalMinutes,
      });
    };
  });
  document.querySelectorAll<HTMLButtonElement>('[data-device-group]').forEach((btn) => {
    btn.onclick = () => {
      const cur = getSnapshot();
      if (!cur) return;
      void persistPower({
        ...cur.powerPrefs,
        preset: 'custom',
        deviceDefaultGroupBy: btn.dataset.deviceGroup as GroupByMode | 'inherit',
      });
    };
  });
  const useDeviceChartsCb = $<HTMLInputElement>('tiUseDeviceChartsCb');
  useDeviceChartsCb.onchange = () => {
    const cur = getSnapshot();
    if (!cur) return;
    const enabled = useDeviceChartsCb.checked;
    const seeded =
      enabled && Object.keys(cur.powerPrefs.deviceChartToggles).length === 0
        ? { ...cur.prefs.toggles }
        : cur.powerPrefs.deviceChartToggles;
    void persistPower({
      ...cur.powerPrefs,
      preset: 'custom',
      useDeviceChartOverrides: enabled,
      deviceChartToggles: seeded,
    });
  };
  document.querySelectorAll<HTMLButtonElement>('[data-chart-preset]').forEach((btn) => {
    btn.onclick = () => {
      const cur = getSnapshot();
      if (!cur) return;
      const mode = btn.dataset.chartPreset;
      const allCharts: Partial<VisualToggles> = {};
      for (const [k] of CHART_TOGGLE_DEFS) allCharts[k] = DEFAULT_TOGGLES[k];
      const nextToggles =
        mode === 'mobile'
          ? { ...MOBILE_ESSENTIALS_TOGGLES }
          : mode === 'laptop'
            ? { ...LAPTOP_ESSENTIALS_TOGGLES }
            : allCharts;
      void persistPower({
        ...cur.powerPrefs,
        preset: 'custom',
        useDeviceChartOverrides: true,
        deviceChartToggles: nextToggles,
      });
    };
  });

  const syncBootButtons = () => {
    const cur = getSnapshot();
    if (!cur) return;
    document.querySelectorAll<HTMLButtonElement>('[data-default-view]').forEach((btn) => {
      btn.setAttribute('aria-pressed', String(btn.dataset.defaultView === cur.prefs.defaultView));
    });
    document.querySelectorAll<HTMLButtonElement>('[data-default-period]').forEach((btn) => {
      btn.setAttribute('aria-pressed', String(btn.dataset.defaultPeriod === cur.prefs.defaultPeriod));
    });
    document.querySelectorAll<HTMLButtonElement>('[data-default-group]').forEach((btn) => {
      btn.setAttribute('aria-pressed', String(btn.dataset.defaultGroup === cur.prefs.defaultGroupBy));
    });
    document.querySelectorAll<HTMLButtonElement>('[data-topbar-mode]').forEach((btn) => {
      btn.setAttribute('aria-pressed', String(btn.dataset.topbarMode === (cur.prefs.topBarMode || 'sticky')));
    });
  };
  syncBootButtons();
  document.querySelectorAll<HTMLButtonElement>('[data-topbar-mode]').forEach((btn) => {
    btn.onclick = () => {
      const cur = getSnapshot();
      if (!cur) return;
      const mode = btn.dataset.topbarMode as TopBarMode;
      cur.prefs.topBarMode = mode;
      syncTopBarMode(mode);
      syncBootButtons();
      void onSavePrefs();
    };
  });
  document.querySelectorAll<HTMLButtonElement>('[data-default-view]').forEach((btn) => {
    btn.onclick = () => {
      const cur = getSnapshot();
      if (!cur) return;
      cur.prefs.defaultView = btn.dataset.defaultView as BootView;
      syncBootButtons();
      void onSavePrefs();
    };
  });
  document.querySelectorAll<HTMLButtonElement>('[data-default-period]').forEach((btn) => {
    btn.onclick = () => {
      const cur = getSnapshot();
      if (!cur) return;
      cur.prefs.defaultPeriod = btn.dataset.defaultPeriod as RangePeriod;
      syncBootButtons();
      void onSavePrefs();
    };
  });
  document.querySelectorAll<HTMLButtonElement>('[data-default-group]').forEach((btn) => {
    btn.onclick = () => {
      const cur = getSnapshot();
      if (!cur) return;
      cur.prefs.defaultGroupBy = btn.dataset.defaultGroup as GroupByMode;
      syncBootButtons();
      void onSavePrefs();
    };
  });

  if (!defaultProjSelect) defaultProjSelect = createCustomSelect($('tiDefaultProjectWrap'), 'All Projects');
  if (!defaultTagSelect) defaultTagSelect = createCustomSelect($('tiDefaultTagWrap'), 'All Tags');
  defaultProjSelect.close();
  defaultTagSelect.close();
  defaultProjSelect.setOptions(
    [
      { value: 'all', label: 'All Projects' },
      ...(spData?.projects || []).map((p) => ({
        value: p.id,
        label: p.title || p.id,
        color: colorForKey(p.id, p.theme?.primary),
      })),
    ],
    snap.prefs.defaultProjectId || 'all',
  );
  defaultTagSelect.setOptions(
    [
      { value: 'all', label: 'All Tags' },
      ...(spData?.tags || []).map((t) => ({
        value: t.id,
        label: t.title || t.id,
        color: colorForKey(t.id, (t as { color?: string }).color),
      })),
    ],
    snap.prefs.defaultTagId || 'all',
  );
  defaultProjSelect.setOnChange((val) => {
    const cur = getSnapshot();
    if (!cur) return;
    cur.prefs.defaultProjectId = val;
    void onSavePrefs();
  });
  defaultTagSelect.setOnChange((val) => {
    const cur = getSnapshot();
    if (!cur) return;
    cur.prefs.defaultTagId = val;
    void onSavePrefs();
  });

  const idleInput = $<HTMLInputElement>('tiHoverIdleSeconds');
  idleInput.value = String(snap.prefs.hoverIdleRefreshSeconds);
  const saveIdle = () => {
    const cur = getSnapshot();
    if (!cur) return;
    cur.prefs.hoverIdleRefreshSeconds = clampHoverIdleSeconds(Number(idleInput.value));
    void onSavePrefs();
  };
  idleInput.oninput = () => {
    if (idleSaveTimer !== null) clearTimeout(idleSaveTimer);
    idleSaveTimer = setTimeout(saveIdle, 350);
  };
  idleInput.onchange = () => {
    if (idleSaveTimer !== null) clearTimeout(idleSaveTimer);
    saveIdle();
    idleInput.value = String(getSnapshot()?.prefs.hoverIdleRefreshSeconds ?? 180);
  };

  const deviceInput = $<HTMLInputElement>('tiDeviceLabelInput');
  deviceInput.value = snap.store.ownDeviceLabel || '';
  const saveDeviceLabel = async () => {
    try {
      const res = await sendHostMessage<{ ok: boolean; snapshot: HostSnapshot }>({
        type: 'setDeviceLabel',
        label: deviceInput.value.trim(),
      });
      onDeviceLabelSaved?.(res.snapshot);
    } catch {
      // Ignore save errors
    }
  };
  deviceInput.oninput = () => {
    if (deviceSaveTimer !== null) clearTimeout(deviceSaveTimer);
    deviceSaveTimer = setTimeout(() => void saveDeviceLabel(), 350);
  };
  deviceInput.onchange = () => {
    if (deviceSaveTimer !== null) clearTimeout(deviceSaveTimer);
    void saveDeviceLabel();
  };

  const goalsHost = $('tiProjectGoalsList');
  goalsHost.replaceChildren();
  const projects = spData?.projects || [];
  if (projects.length === 0) {
    const empty = el('div', 'ti-setting-row');
    empty.append(el('span', 'text-muted text-sm', 'No projects found yet. Create projects in Super Productivity to set weekly targets.'));
    goalsHost.append(empty);
  } else {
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
      input.style.width = '76px';
      input.value = snap.prefs.projectWeeklyGoals?.[p.id] ? String(snap.prefs.projectWeeklyGoals[p.id]) : '';
      input.onchange = () => {
        const cur = getSnapshot();
        if (!cur) return;
        const val = Number(input.value);
        if (!cur.prefs.projectWeeklyGoals) cur.prefs.projectWeeklyGoals = {};
        if (Number.isFinite(val) && val > 0) cur.prefs.projectWeeklyGoals[p.id] = val;
        else delete cur.prefs.projectWeeklyGoals[p.id];
        onChange();
        void onSavePrefs();
      };
      inputWrap.append(input, el('span', '', 'h / wk'));
      row.append(nameWrap, inputWrap);
      goalsHost.append(row);
    }
  }

  syncPowerUi();
  renderChartGroups();
  renderInsightsAndCallouts();
  $<HTMLInputElement>('tiSettingsSearchInput').value = '';
  clearSearchClasses(dialog);
  $('tiSettingsSearchClear').classList.add('hidden');
  $('tiSettingsSearchEmpty').classList.add('hidden');
  selectSettingsTab(activeSettingsTab, getSnapshot);
  dialog.showModal();
}

export function wireBackupDialog(
  getSnapshot: () => HostSnapshot | null,
  downloader: FileDownloadPort,
  onSnapshotUpdated: (next: HostSnapshot) => void,
): void {
  let draftMode: NotesCompressionMode = 'after_days';
  let draftDays = 7;

  const syncNotesControls = () => {
    document.querySelectorAll<HTMLButtonElement>('[data-notes-mode]').forEach((btn) => {
      btn.setAttribute('aria-pressed', btn.dataset.notesMode === draftMode ? 'true' : 'false');
    });
    $('tiNotesDaysRow').classList.toggle('hidden', draftMode !== 'after_days');
    $<HTMLInputElement>('tiNotesDaysSlider').value = String(Math.min(30, draftDays));
    $<HTMLInputElement>('tiNotesDaysInput').value = String(draftDays);
  };

  const renderBackupStatsAndNotes = (snap: HostSnapshot | null) => {
    const statsEl = $('tiBackupStats');
    statsEl.replaceChildren();
    const summaryEl = $('tiNotesStorageSummary');
    if (!snap) {
      summaryEl.textContent = '';
      return;
    }
    const stats: ReadonlyArray<[string, string]> = [
      [String(snap.store.sessions.length), 'Raw Sessions'],
      [String(Object.keys(snap.store.summaries).length), 'Rolled-Up Months'],
      [String(Object.keys(snap.store.taskNotes || {}).length), 'Saved Notes'],
      [snap.store.oldestSessionMonth || '—', 'Oldest Raw Month'],
    ];
    for (const [val, lbl] of stats) {
      const chip = el('div', 'ti-stat-chip');
      chip.append(el('div', 'ti-stat-chip-val', val), el('div', 'ti-stat-chip-lbl', lbl));
      statsEl.append(chip);
    }
    const ns = snap.store.notesStorage;
    if (ns) {
      const total = ns.recentBytes + ns.archiveBytes;
      const archLabel = ns.archiveCompressed ? 'compressed' : 'plain';
      const rollupNote = ns.lastRollupDay ? ` · Last rollover: ${ns.lastRollupDay}` : '';
      summaryEl.textContent =
        `Current size: ${formatBytes(total)} (${formatBytes(ns.recentBytes)} plain recent + ${formatBytes(ns.archiveBytes)} ${archLabel} archive)${rollupNote}`;
    } else {
      summaryEl.textContent = 'No note storage stats yet.';
    }
  };

  refreshDataTabFn = (snap) => {
    renderBackupStatsAndNotes(snap);
    if (snap) {
      draftMode = normalizeNotesCompressionMode(snap.prefs.notesCompressionMode);
      draftDays = clampNotesCompressionDays(snap.prefs.notesCompressionDays);
    }
    syncNotesControls();
    $('tiNotesEstimateContainer').classList.add('hidden');
    $('tiNotesEstimateContainer').replaceChildren();
    $('tiBackupMsg').textContent = '';
  };

  document.querySelectorAll<HTMLButtonElement>('[data-notes-mode]').forEach((btn) => {
    btn.addEventListener('click', () => {
      draftMode = normalizeNotesCompressionMode(btn.dataset.notesMode);
      syncNotesControls();
    });
  });

  const slider = $<HTMLInputElement>('tiNotesDaysSlider');
  const numInput = $<HTMLInputElement>('tiNotesDaysInput');
  slider.addEventListener('input', () => {
    draftDays = clampNotesCompressionDays(Number(slider.value));
    numInput.value = String(draftDays);
  });
  numInput.addEventListener('change', () => {
    draftDays = clampNotesCompressionDays(Number(numInput.value));
    slider.value = String(Math.min(30, draftDays));
    numInput.value = String(draftDays);
  });

  $('tiNotesApplyBtn').addEventListener('click', async () => {
    try {
      const res = await sendHostMessage<{ ok: boolean; snapshot: HostSnapshot }>({
        type: 'applyNotesCompression',
        mode: draftMode,
        days: draftDays,
      });
      onSnapshotUpdated(res.snapshot);
      renderBackupStatsAndNotes(res.snapshot);
      $('tiBackupMsg').textContent =
        draftMode === 'off'
          ? 'Note compression turned off (all notes stored plain).'
          : draftMode === 'always'
            ? 'All notes compressed.'
            : `Keeping last ${draftDays} day(s) plain; older notes compressed.`;
    } catch (err) {
      $('tiBackupMsg').textContent = `Compression update failed: ${String(err)}`;
    }
  });

  $('tiNotesEstimateBtn').addEventListener('click', async () => {
    const container = $('tiNotesEstimateContainer');
    container.classList.remove('hidden');
    container.textContent = 'Calculating…';
    try {
      const res = await sendHostMessage<{ ok: boolean; report: NotesStorageEstimateReport }>({
        type: 'estimateNotesStorage',
      });
      const table = el('table', 'ti-estimate-table');
      const thead = el('thead');
      const hRow = el('tr');
      for (const h of ['Option', 'Plain', 'Compressed', 'Total', 'vs. Now']) {
        hRow.append(el('th', '', h));
      }
      thead.append(hRow);
      const tbody = el('tbody');
      for (const row of res.report.estimates) {
        const tr = el('tr');
        const delta =
          row.savedBytes > 0
            ? `−${formatBytes(row.savedBytes)}`
            : row.savedBytes < 0
              ? `+${formatBytes(-row.savedBytes)}`
              : '0 B';
        tr.append(
          el('td', '', row.label),
          el('td', '', formatBytes(row.recentBytes)),
          el('td', '', formatBytes(row.archiveBytes)),
          el('td', '', formatBytes(row.totalBytes)),
          el('td', '', delta),
        );
        tbody.append(tr);
      }
      table.append(thead, tbody);
      container.replaceChildren(table);
    } catch (err) {
      container.textContent = `Estimate failed: ${String(err)}`;
    }
  });

  $('tiExportJsonBtn').addEventListener('click', async () => {
    try {
      const payload = await sendHostMessage<BackupPayload>({ type: 'exportBackup' });
      const filename = `time-quantum-backup-${getSnapshot()?.dayContext.todayStr || 'export'}.json`;
      await downloader.download(filename, serializeBackupJson(payload), 'application/json');
      $('tiBackupMsg').textContent = `Exported ${payload.sessions.length} sessions to ${filename}.`;
    } catch (err) {
      $('tiBackupMsg').textContent = `Export failed: ${String(err)}`;
    }
  });

  $('tiExportCsvBtn').addEventListener('click', async () => {
    const snap = getSnapshot();
    if (!snap) return;
    try {
      const csv = buildSessionsCsv(
        snap.store.sessions,
        snap.store.taskTitles,
        snap.store.projectTitles,
        snap.dayContext.startOfNextDayDiffMs,
      );
      const filename = `time-quantum-sessions-${snap.dayContext.todayStr}.csv`;
      await downloader.download(filename, csv, 'text/csv');
      $('tiBackupMsg').textContent = `Exported ${snap.store.sessions.length} rows to ${filename}.`;
    } catch (err) {
      $('tiBackupMsg').textContent = `CSV export failed: ${String(err)}`;
    }
  });

  $('tiImportFile').addEventListener('change', async (e) => {
    const input = e.target as HTMLInputElement;
    const file = input.files?.[0];
    if (!file) return;
    try {
      const res = await sendHostMessage<{ ok: boolean; addedSessions: number; snapshot: HostSnapshot }>({
        type: 'importBackup',
        payload: parseBackupJson(await file.text()),
      });
      onSnapshotUpdated(res.snapshot);
      renderBackupStatsAndNotes(res.snapshot);
      $('tiBackupMsg').textContent = `Imported! Added ${res.addedSessions} new session(s) after deduplication.`;
    } catch (err) {
      $('tiBackupMsg').textContent = `Import failed: ${String(err)}`;
    } finally {
      input.value = '';
    }
  });

  $('tiPruneBtn').addEventListener('click', async () => {
    try {
      const res = await sendHostMessage<{ ok: boolean; rolledUp: number; snapshot: HostSnapshot }>({ type: 'pruneNow' });
      onSnapshotUpdated(res.snapshot);
      renderBackupStatsAndNotes(res.snapshot);
      $('tiBackupMsg').textContent = `Rolled up ${res.rolledUp} expired session(s) into monthly summaries.`;
    } catch (err) {
      $('tiBackupMsg').textContent = `Rollup failed: ${String(err)}`;
    }
  });
}
