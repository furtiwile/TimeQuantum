import { HostMessage, HostSnapshot, SESSION_KIND, SessionKind } from '../../../domain/types';
import type { ActivityLogEntry, SpDataInput } from '../../../domain/interfaces';
import { colorForKey } from '../../../domain/config';
import { formatClockTime, formatDurationMinutes, parseDayKey } from '../../../domain/time';
import { findAvailableTimeSlots } from '../../../application/tracking/sessionEditor';
import { $, el } from '../core/dom';
import { createCustomSelect, createTimePickerField, CustomSelectController, TimePickerController } from '../components/customControls';
import { createDialogDateField, DialogDateField } from '../components/datePicker';

export interface ActivityEditorOptions {
  snapshot: HostSnapshot;
  spData: SpDataInput | null;
  defaultDayKey: string;
  entry?: ActivityLogEntry;
  existingNote?: string;
  onSave: (msg: HostMessage, successMsg: string) => void;
  onDelete: (key: string) => void;
  onSplit?: (key: string, splitAtSec: number) => void;
}

const SLOT_LABELS: Record<'before' | 'gap' | 'after', string> = {
  before: 'Before first',
  gap: 'Open gap',
  after: 'After last',
};

const QUICK_DURATIONS_MIN: ReadonlyArray<[number, string]> = [
  [15, '15m'],
  [30, '30m'],
  [45, '45m'],
  [60, '1h'],
  [120, '2h'],
];

function combineLogicalDayAndTime(dayKey: string, hhmm: string, startOfNextDayDiffMs: number): number {
  const [h, m] = hhmm.split(':').map(Number);
  const safeH = Number.isFinite(h) ? h : 0;
  const safeM = Number.isFinite(m) ? m : 0;
  const dt = parseDayKey(dayKey);
  dt.setHours(safeH, safeM, 0, 0);
  if (startOfNextDayDiffMs > 0 && (safeH * 60 + safeM) * 60_000 < startOfNextDayDiffMs) {
    dt.setDate(dt.getDate() + 1);
  }
  return Math.floor(dt.getTime() / 1000);
}

let entryDateField: DialogDateField | null = null;
let entryProjectSelect: CustomSelectController | null = null;
let entryStartPicker: TimePickerController | null = null;
let entryEndPicker: TimePickerController | null = null;

function getEntryDateField(): DialogDateField {
  if (!entryDateField) {
    entryDateField = createDialogDateField('tiEntryDateBtn', 'tiEntryDateLabel', 'tiEntryDatePopover');
  }
  return entryDateField;
}

function getEntryProjectSelect(): CustomSelectController {
  if (!entryProjectSelect) {
    entryProjectSelect = createCustomSelect($('tiEntryProjectWrap'), 'No project');
  }
  return entryProjectSelect;
}

function getEntryTimePickers(): { start: TimePickerController; end: TimePickerController } {
  if (!entryStartPicker) entryStartPicker = createTimePickerField($('tiEntryStartWrap'), 'Start time');
  if (!entryEndPicker) entryEndPicker = createTimePickerField($('tiEntryEndWrap'), 'End time');
  return { start: entryStartPicker, end: entryEndPicker };
}

export function openActivityEditorDialog(opts: ActivityEditorOptions): void {
  const dialog = $<HTMLDialogElement>('tiEntryDialog');
  const isStoredEdit = Boolean(opts.entry?.sessionKey);
  const isDerivedBreak = Boolean(opts.entry && !opts.entry.sessionKey);
  const workBtn = $('tiEntryTypeWork');
  const breakBtn = $('tiEntryTypeBreak');
  const { start: startPicker, end: endPicker } = getEntryTimePickers();
  const durPills = $('tiDurPills');
  const titleInput = $<HTMLInputElement>('tiEntryTitle');
  const titleMenu = $('tiEntryTitleMenu');
  const projSelect = getEntryProjectSelect();
  const noteInput = $<HTMLTextAreaElement>('tiEntryNote');
  const taskFields = $('tiEntryTaskFields');
  const errEl = $('tiEntryError');
  const delBtn = $('tiEntryDeleteBtn');
  const splitBtn = $('tiEntrySplitBtn');
  const gapSection = $('tiGapSection');
  const gapList = $('tiGapPills');

  const projMap = new Map((opts.spData?.projects || []).map((p) => [p.id, p]));
  interface ActivitySuggestion {
    taskId: string;
    title: string;
    projectId: string;
    projectName: string;
    note: string;
  }
  const suggestionsByTitle = new Map<string, ActivitySuggestion>();
  const addSuggestion = (taskId: string, title: string, projectId: string, note: string) => {
    const clean = title.trim();
    if (!clean) return;
    const key = clean.toLowerCase();
    if (!suggestionsByTitle.has(key)) {
      const p = projectId ? projMap.get(projectId) : undefined;
      suggestionsByTitle.set(key, {
        taskId,
        title: clean,
        projectId,
        projectName: p?.title || opts.snapshot.store.projectTitles?.[projectId] || '',
        note,
      });
    }
  };
  for (const t of opts.spData?.tasks || []) {
    addSuggestion(t.id, t.title || '', t.projectId || '', t.notes || '');
  }
  for (const t of opts.spData?.archivedTasks || []) {
    addSuggestion(t.id, t.title || '', t.projectId || '', t.notes || '');
  }
  for (const [id, title] of Object.entries(opts.snapshot.store.taskTitles || {})) {
    addSuggestion(id, title, '', opts.snapshot.store.taskNotes?.[id] || '');
  }
  const sortedSuggestions = Array.from(suggestionsByTitle.values()).sort((a, b) =>
    a.title.localeCompare(b.title),
  );

  const closeTitleMenu = () => titleMenu.classList.add('hidden');
  const renderTitleMenu = () => {
    const q = titleInput.value.trim().toLowerCase();
    const matches = sortedSuggestions
      .filter((s) => !q || s.title.toLowerCase().includes(q) || s.projectName.toLowerCase().includes(q))
      .slice(0, 40);
    if (matches.length === 0) {
      closeTitleMenu();
      return;
    }
    titleMenu.replaceChildren();
    for (const s of matches) {
      const btn = el('button', 'ti-dropdown-option');
      btn.type = 'button';
      btn.setAttribute('role', 'option');
      const left = el('span', 'ti-select-trigger-left');
      if (s.projectId) {
        const dot = el('span', 'ti-select-dot');
        dot.style.background = colorForKey(s.projectId, projMap.get(s.projectId)?.theme?.primary);
        left.append(dot);
      }
      left.append(el('span', 'ti-dropdown-option-label', s.title));
      btn.append(left);
      if (s.projectName) {
        btn.append(el('span', 'ti-dropdown-meta', s.projectName));
      }
      btn.addEventListener('mousedown', (e) => {
        e.preventDefault();
        titleInput.value = s.title;
        if (s.projectId) projSelect.setValue(s.projectId);
        if (s.note && !noteInput.value) noteInput.value = s.note;
        closeTitleMenu();
      });
      titleMenu.append(btn);
    }
    titleMenu.classList.remove('hidden');
  };

  titleInput.onfocus = () => renderTitleMenu();
  titleInput.oninput = () => {
    renderTitleMenu();
    const match = suggestionsByTitle.get(titleInput.value.trim().toLowerCase());
    if (!match) return;
    if (match.projectId && !projSelect.getValue()) projSelect.setValue(match.projectId);
    if (match.note && !noteInput.value) noteInput.value = match.note;
  };
  titleInput.onblur = () => closeTitleMenu();
  titleInput.onkeydown = (e) => {
    if (e.key === 'Escape' && !titleMenu.classList.contains('hidden')) {
      e.preventDefault();
      e.stopPropagation();
      closeTitleMenu();
    }
  };

  const dateField = getEntryDateField();
  dateField.close();
  projSelect.close();
  startPicker.close();
  endPicker.close();
  closeTitleMenu();
  let selectedKind: SessionKind =
    opts.entry?.kind === 'break' ? SESSION_KIND.BREAK : SESSION_KIND.WORK;

  const syncDateUi = (dayKey: string) => {
    dateField.setDayKey(dayKey, opts.snapshot.dayContext.todayStr);
  };

  $('tiEntryHeading').textContent = isStoredEdit
    ? 'Edit Activity Entry'
    : isDerivedBreak
      ? 'Fill or Convert Gap'
      : 'Add Activity Entry';
  errEl.classList.add('hidden');
  errEl.textContent = '';

  const projectOptions = [
    { value: '', label: 'No project' },
    ...(opts.spData?.projects || []).map((p) => ({
      value: p.id,
      label: p.title || p.id,
      color: colorForKey(p.id, p.theme?.primary),
    })),
  ];
  projSelect.setOptions(projectOptions, opts.entry?.projectId || '');

  const syncKindUi = () => {
    const isBreak = selectedKind === SESSION_KIND.BREAK;
    workBtn.setAttribute('aria-pressed', String(!isBreak));
    breakBtn.setAttribute('aria-pressed', String(isBreak));
    taskFields.classList.toggle('hidden', isBreak);
  };
  workBtn.onclick = () => {
    selectedKind = SESSION_KIND.WORK;
    syncKindUi();
  };
  breakBtn.onclick = () => {
    selectedKind = SESSION_KIND.BREAK;
    syncKindUi();
  };

  const dayCutoffMs = Math.max(0, opts.snapshot.dayContext.startOfNextDayDiffMs || 0);
  durPills.replaceChildren();
  for (const [mins, label] of QUICK_DURATIONS_MIN) {
    const btn = el('button', 'ti-dur-pill', label);
    btn.type = 'button';
    btn.addEventListener('click', () => {
      const dayKey = dateField.getDayKey();
      const startVal = startPicker.getValue();
      if (!dayKey || !startVal) return;
      const startSec = combineLogicalDayAndTime(dayKey, startVal, dayCutoffMs);
      endPicker.setValue(formatClockTime(startSec + mins * 60));
    });
    durPills.append(btn);
  }

  const renderSlots = (dayKey: string, autoPick: boolean) => {
    gapList.replaceChildren();
    if (opts.entry) {
      gapSection.classList.add('hidden');
      return;
    }
    const slots = findAvailableTimeSlots(
      opts.snapshot.store.sessions,
      dayKey,
      opts.snapshot.dayContext.startOfNextDayDiffMs,
      Date.now(),
    );
    if (slots.length === 0) {
      gapSection.classList.add('hidden');
      return;
    }
    gapSection.classList.remove('hidden');
    slots.forEach((slot, idx) => {
      const btn = el('button', 'ti-slot-item');
      btn.type = 'button';
      btn.setAttribute('aria-pressed', String(autoPick && idx === 0));
      btn.append(
        el('span', 'ti-slot-kind', SLOT_LABELS[slot.kind]),
        el('span', '', `${formatClockTime(slot.startSec)} – ${formatClockTime(slot.endSec)}`),
        el('span', 'ti-slot-dur', formatDurationMinutes(slot.durationSec / 60)),
      );
      btn.addEventListener('click', () => {
        gapList.querySelectorAll('button').forEach((b) => b.setAttribute('aria-pressed', 'false'));
        btn.setAttribute('aria-pressed', 'true');
        startPicker.setValue(formatClockTime(slot.startSec));
        endPicker.setValue(formatClockTime(slot.endSec));
      });
      gapList.append(btn);
    });
    if (autoPick) {
      startPicker.setValue(formatClockTime(slots[0].startSec));
      endPicker.setValue(formatClockTime(slots[0].endSec));
    }
  };

  dateField.setOnChange((dayKey) => {
    if (!opts.entry) renderSlots(dayKey, true);
  });

  if (opts.entry) {
    syncDateUi(opts.entry.dayKey);
    startPicker.setValue(formatClockTime(opts.entry.startSec));
    endPicker.setValue(formatClockTime(opts.entry.endSec));
    titleInput.value = opts.entry.kind === 'break' ? '' : opts.entry.title;
    projSelect.setValue(opts.entry.projectId || '');
    noteInput.value = opts.existingNote || '';
    gapSection.classList.add('hidden');
    if (isStoredEdit) {
      delBtn.classList.remove('hidden');
      delBtn.onclick = () => {
        if (opts.entry?.sessionKey) opts.onDelete(opts.entry.sessionKey);
        dateField.close();
        dialog.close();
      };
      const canSplit = Boolean(opts.onSplit && opts.entry.durationSec >= 180);
      splitBtn.classList.toggle('hidden', !canSplit);
      splitBtn.onclick = canSplit
        ? () => {
            if (!opts.entry?.sessionKey || !opts.onSplit) return;
            const midSec = Math.round((opts.entry.startSec + opts.entry.endSec) / 2);
            opts.onSplit(opts.entry.sessionKey, midSec);
            dateField.close();
            dialog.close();
          }
        : null;
    } else {
      delBtn.classList.add('hidden');
      delBtn.onclick = null;
      splitBtn.classList.add('hidden');
      splitBtn.onclick = null;
    }
  } else {
    const nowSec = Math.floor(Date.now() / 1000);
    syncDateUi(opts.defaultDayKey);
    startPicker.setValue(formatClockTime(nowSec - 1800));
    endPicker.setValue(formatClockTime(nowSec));
    titleInput.value = '';
    projSelect.setValue('');
    noteInput.value = '';
    delBtn.classList.add('hidden');
    delBtn.onclick = null;
    splitBtn.classList.add('hidden');
    splitBtn.onclick = null;
    renderSlots(dateField.getDayKey(), true);
  }

  syncKindUi();

  $('tiEntryCancelBtn').onclick = () => {
    dateField.close();
    startPicker.close();
    endPicker.close();
    dialog.close();
  };
  $('tiEntrySaveBtn').onclick = () => {
    const dayKey = dateField.getDayKey();
    const startVal = startPicker.getValue();
    const endVal = endPicker.getValue();
    if (!dayKey || !startVal || !endVal) {
      errEl.textContent = 'Please provide date, start time, and end time.';
      errEl.classList.remove('hidden');
      return;
    }
    const startSec = combineLogicalDayAndTime(dayKey, startVal, dayCutoffMs);
    let endSec = combineLogicalDayAndTime(dayKey, endVal, dayCutoffMs);
    if (endSec <= startSec) {
      const nextDayEndSec = endSec + 86400;
      const logicalDayEndSec =
        Math.floor(parseDayKey(dayKey).getTime() / 1000) + 86400 + Math.floor(dayCutoffMs / 1000);
      if (nextDayEndSec <= logicalDayEndSec) {
        endSec = nextDayEndSec;
      }
    }
    if (endSec <= startSec) {
      errEl.textContent = 'End time must be after start time.';
      errEl.classList.remove('hidden');
      return;
    }
    const isBreak = selectedKind === SESSION_KIND.BREAK;
    const title = isBreak ? '' : titleInput.value.trim();
    if (!isBreak && !title) {
      errEl.textContent = 'Please enter a title for this activity.';
      errEl.classList.remove('hidden');
      return;
    }
    const matched = !isBreak ? suggestionsByTitle.get(title.toLowerCase()) : undefined;
    const taskId = isBreak
      ? ''
      : opts.entry?.taskId && opts.entry.taskId.length > 0
        ? opts.entry.taskId
        : matched?.taskId || `manual_${Date.now().toString(36)}`;
    const projectId = isBreak ? '' : projSelect.getValue();
    const projectTitle = isBreak ? '' : projMap.get(projectId)?.title || '';

    opts.onSave(
      {
        type: 'upsertSession',
        originalKey: opts.entry?.sessionKey || undefined,
        startSec,
        durationSec: endSec - startSec,
        taskId,
        title,
        projectId,
        projectTitle,
        kind: selectedKind,
        note: isBreak ? undefined : noteInput.value,
      },
      isStoredEdit ? 'Updated activity entry.' : 'Added activity entry.',
    );
    dateField.close();
    projSelect.close();
    startPicker.close();
    endPicker.close();
    closeTitleMenu();
    dialog.close();
  };

  dialog.onclose = () => {
    dateField.close();
    projSelect.close();
    startPicker.close();
    endPicker.close();
    closeTitleMenu();
  };
  dialog.showModal();
}
