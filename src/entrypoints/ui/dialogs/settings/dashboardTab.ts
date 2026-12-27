import type { DevicePowerPrefs, HostSnapshot, VisualToggles } from '../../../../domain/types';
import { resolveEffectiveToggles } from '../../../../domain/config';
import { $, el } from '../../core/dom';
import { createSwitchRow } from './settingsControls';
import { CALLOUT_TOGGLE_DEFS, CHART_GROUPS, KPI_FEATURE_DEFS } from './toggleRegistry';

export interface DashboardTabDeps {
  getSnapshot: () => HostSnapshot | null;
  onChange: () => void;
  onSavePrefs: () => Promise<void>;
  persistPower: (nextPower: DevicePowerPrefs) => Promise<void>;
}

export function setScopeBadge(isLocal: boolean): void {
  const badge = $('tiChartsScopeBadge');
  badge.classList.toggle('ti-scope-pill--local', isLocal);
  badge.replaceChildren(
    el('span', 'material-icons', isLocal ? 'devices' : 'cloud_done'),
    document.createTextNode(isLocal ? 'This device only' : 'Synced'),
  );
}

export function createDashboardTabRenderer({
  getSnapshot,
  onChange,
  onSavePrefs,
  persistPower,
}: DashboardTabDeps): {
  renderChartGroups: () => void;
  renderInsightsAndCallouts: () => void;
} {
  const renderChartGroups = () => {
    const cur = getSnapshot();
    if (!cur) return;
    const isLocal = cur.powerPrefs.useDeviceChartOverrides;
    const effective = resolveEffectiveToggles(cur.prefs.toggles, cur.powerPrefs);
    setScopeBadge(isLocal);

    const host = $('tiChartToggles');
    const chartFrag = document.createDocumentFragment();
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
      chartFrag.append(card);
    }
    host.replaceChildren(chartFrag);
  };

  const renderInsightsAndCallouts = () => {
    const cur = getSnapshot();
    if (!cur) return;
    const insightHost = $('tiInsightToggles');
    const insightFrag = document.createDocumentFragment();
    for (const item of KPI_FEATURE_DEFS) {
      insightFrag.append(
        createSwitchRow(item.title, item.desc, cur.prefs.toggles[item.key], (checked) => {
          const latest = getSnapshot();
          if (!latest) return;
          latest.prefs.toggles[item.key] = checked;
          onChange();
          void onSavePrefs();
        }),
      );
    }
    insightHost.replaceChildren(insightFrag);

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
    const calloutFrag = document.createDocumentFragment();
    for (const item of CALLOUT_TOGGLE_DEFS) {
      calloutFrag.append(
        createSwitchRow(item.title, item.desc, cur.prefs.toggles[item.key], (checked) => {
          const latest = getSnapshot();
          if (!latest) return;
          latest.prefs.toggles[item.key] = checked;
          onChange();
          void onSavePrefs();
        }),
      );
    }
    calloutHost.replaceChildren(calloutFrag);
  };

  return { renderChartGroups, renderInsightsAndCallouts };
}
