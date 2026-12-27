import type { HostSnapshot } from '../../../../domain/types';
import type { SpDataInput } from '../../../../domain/interfaces';
import { $ } from '../../core/dom';
import {
  clearSearchClasses,
  getActiveSettingsTab,
  selectSettingsTab,
  wireSettingsChrome,
} from './settingsControls';
import { flushGeneralTabTimers, wireGeneralTab } from './generalTab';
import { createDashboardTabRenderer } from './dashboardTab';
import { renderGoalsTab } from './goalsTab';
import { wirePowerTab } from './powerTab';

export {
  BACKGROUND_POWER_DEFS,
  CALLOUT_TOGGLE_DEFS,
  CHART_GROUPS,
  CHART_TOGGLE_DEFS,
  DISPLAY_POWER_DEFS,
  INSIGHT_TOGGLE_DEFS,
  KPI_FEATURE_DEFS,
  type ChartGroupDef,
  type PowerBoolKey,
  type PowerToggleDef,
  type ToggleDef,
} from './toggleRegistry';
export { wireBackupDialog } from './dataTab';

export function flushSettingsTimers(commit = true): void {
  flushGeneralTabTimers(commit);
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
  wireSettingsChrome(dialog, getSnapshot, () => flushGeneralTabTimers(true));

  let renderChartGroupsFn = () => {};
  const { persistPower, syncPowerUi } = wirePowerTab({
    getSnapshot,
    onChange,
    onPowerPrefsSaved,
    onAfterSync: () => renderChartGroupsFn(),
  });

  const { renderChartGroups, renderInsightsAndCallouts } = createDashboardTabRenderer({
    getSnapshot,
    onChange,
    onSavePrefs,
    persistPower,
  });
  renderChartGroupsFn = renderChartGroups;

  wireGeneralTab({ snap, getSnapshot, spData, onChange, onSavePrefs, onDeviceLabelSaved });
  renderGoalsTab({ snap, getSnapshot, spData, onChange, onSavePrefs });

  syncPowerUi();
  renderChartGroups();
  renderInsightsAndCallouts();

  $<HTMLInputElement>('tiSettingsSearchInput').value = '';
  clearSearchClasses(dialog);
  $('tiSettingsSearchClear').classList.add('hidden');
  $('tiSettingsSearchEmpty').classList.add('hidden');
  selectSettingsTab(getActiveSettingsTab(), getSnapshot);
  dialog.showModal();
}
