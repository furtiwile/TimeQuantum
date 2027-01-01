import type { BootView, GroupByMode, HostSnapshot, RangePeriod, TopBarMode } from '../../../../domain/types';
import type { SpDataInput } from '../../../../domain/interfaces';
import { clampHoverIdleSeconds, colorForKey } from '../../../../domain/config';
import { $ } from '../../core/dom';
import { sendHostMessage } from '../../core/hostClient';
import { createCustomSelect, CustomSelectController } from '../../components/customControls';
import { syncTopBarMode } from '../../components/toolbar';
import { wireWorkClassificationSection } from '../workClassificationSection';

let defaultProjSelect: CustomSelectController | null = null;
let defaultTagSelect: CustomSelectController | null = null;
let deviceSaveTimer: ReturnType<typeof setTimeout> | null = null;
let idleSaveTimer: ReturnType<typeof setTimeout> | null = null;
let pendingIdleFlush: (() => void) | null = null;
let pendingDeviceFlush: (() => void) | null = null;

export interface GeneralTabDeps {
  snap: HostSnapshot;
  getSnapshot: () => HostSnapshot | null;
  spData: SpDataInput | null;
  onChange: () => void;
  onSavePrefs: () => Promise<void>;
  onDeviceLabelSaved?: (next: HostSnapshot) => void;
}

/** Flushes or cancels pending debounced saves from the General tab (e.g. on dialog close). */
export function flushGeneralTabTimers(commit = true): void {
  if (idleSaveTimer !== null) {
    clearTimeout(idleSaveTimer);
    idleSaveTimer = null;
    if (commit) pendingIdleFlush?.();
  }
  if (deviceSaveTimer !== null) {
    clearTimeout(deviceSaveTimer);
    deviceSaveTimer = null;
    if (commit) pendingDeviceFlush?.();
  }
}

export function wireGeneralTab({
  snap,
  getSnapshot,
  spData,
  onChange,
  onSavePrefs,
  onDeviceLabelSaved,
}: GeneralTabDeps): void {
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
  wireWorkClassificationSection({ getSnapshot, spData, onChange, onSavePrefs });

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

  if (!defaultProjSelect) defaultProjSelect = createCustomSelect($('tiDefaultProjectWrap'), 'All Projects', 'Default project filter');
  if (!defaultTagSelect) defaultTagSelect = createCustomSelect($('tiDefaultTagWrap'), 'All Tags', 'Default tag filter');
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

  if (idleSaveTimer !== null) {
    clearTimeout(idleSaveTimer);
    idleSaveTimer = null;
  }
  const idleInput = $<HTMLInputElement>('tiHoverIdleSeconds');
  idleInput.value = String(snap.prefs.hoverIdleRefreshSeconds);
  const saveIdle = () => {
    const cur = getSnapshot();
    if (!cur) return;
    cur.prefs.hoverIdleRefreshSeconds = clampHoverIdleSeconds(Number(idleInput.value));
    void onSavePrefs();
  };
  pendingIdleFlush = saveIdle;
  idleInput.oninput = () => {
    if (idleSaveTimer !== null) clearTimeout(idleSaveTimer);
    idleSaveTimer = setTimeout(() => {
      idleSaveTimer = null;
      saveIdle();
    }, 350);
  };
  idleInput.onchange = () => {
    if (idleSaveTimer !== null) {
      clearTimeout(idleSaveTimer);
      idleSaveTimer = null;
    }
    saveIdle();
    idleInput.value = String(getSnapshot()?.prefs.hoverIdleRefreshSeconds ?? 180);
  };

  if (deviceSaveTimer !== null) {
    clearTimeout(deviceSaveTimer);
    deviceSaveTimer = null;
  }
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
  pendingDeviceFlush = () => void saveDeviceLabel();
  deviceInput.oninput = () => {
    if (deviceSaveTimer !== null) clearTimeout(deviceSaveTimer);
    deviceSaveTimer = setTimeout(() => {
      deviceSaveTimer = null;
      void saveDeviceLabel();
    }, 350);
  };
  deviceInput.onchange = () => {
    if (deviceSaveTimer !== null) {
      clearTimeout(deviceSaveTimer);
      deviceSaveTimer = null;
    }
    void saveDeviceLabel();
  };
}
