import {
  DEFAULT_TOGGLES,
  DeviceLayoutMode,
  DevicePowerPrefs,
  GroupByMode,
  HeartbeatIntervalMinutes,
  HostSnapshot,
  PowerPresetId,
  VisualToggles,
} from '../../../../domain/types';
import {
  LAPTOP_ESSENTIALS_TOGGLES,
  MOBILE_ESSENTIALS_TOGGLES,
  createPowerPreset,
  hasPendingHookDetach,
} from '../../../../domain/config';
import { $ } from '../../core/dom';
import { sendHostMessage } from '../../core/hostClient';
import { createSwitchRow } from './settingsControls';
import { setScopeBadge } from './dashboardTab';
import { BACKGROUND_POWER_DEFS, CHART_TOGGLE_DEFS, DISPLAY_POWER_DEFS, PowerToggleDef } from './toggleRegistry';

export interface PowerTabDeps {
  getSnapshot: () => HostSnapshot | null;
  onChange: () => void;
  onPowerPrefsSaved?: (next: HostSnapshot) => void;
  onAfterSync?: () => void;
}

export function wirePowerTab({
  getSnapshot,
  onChange,
  onPowerPrefsSaved,
  onAfterSync,
}: PowerTabDeps): {
  persistPower: (nextPower: DevicePowerPrefs) => Promise<void>;
  syncPowerUi: () => void;
} {
  const renderPowerRows = (hostId: string, defs: ReadonlyArray<PowerToggleDef>) => {
    const cur = getSnapshot();
    if (!cur) return;
    const host = $(hostId);
    const frag = document.createDocumentFragment();
    for (const item of defs) {
      frag.append(
        createSwitchRow(item.title, item.desc, cur.powerPrefs[item.key], (checked) => {
          const latest = getSnapshot();
          if (!latest) return;
          void persistPower({ ...latest.powerPrefs, preset: 'custom', [item.key]: checked });
        }),
      );
    }
    host.replaceChildren(frag);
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

  let powerSaveSeq = 0;
  const persistPower = async (nextPower: DevicePowerPrefs) => {
    const seq = ++powerSaveSeq;
    const cur = getSnapshot();
    if (cur) cur.powerPrefs = nextPower;
    syncPowerUi();
    onAfterSync?.();
    try {
      const res = await sendHostMessage<{ ok: boolean; snapshot: HostSnapshot }>({
        type: 'saveDevicePowerPrefs',
        powerPrefs: nextPower,
      });
      if (seq !== powerSaveSeq) return;
      onPowerPrefsSaved?.(res.snapshot);
      syncPowerUi();
    } catch {
      if (seq !== powerSaveSeq) return;
      onChange();
    }
  };

  document.querySelectorAll<HTMLButtonElement>('[data-power-preset]').forEach((btn) => {
    btn.onclick = () => {
      const isNarrow =
        Boolean(window.matchMedia?.('(pointer: coarse) and (hover: none)').matches) ||
        window.innerWidth <= 720;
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

  return { persistPower, syncPowerUi };
}
