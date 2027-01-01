import { HostMessage, HostSnapshot, SESSION_KIND, SessionKind } from '../../../domain/types';
import type { ActivityLogEntry, SpDataInput } from '../../../domain/interfaces';
import { colorForKey } from '../../../domain/config';
import { formatClockTime, formatDisplayDate, formatDurationMinutes } from '../../../domain/time';
import { findAvailableTimeSlots } from '../../../application/tracking/sessionEditor';
import { $, copyTextToClipboard, el } from '../core/dom';
import { createCustomSelect, createTimePickerField, CustomSelectController, TimePickerController } from '../components/customControls';
import { createDialogDateField, DialogDateField } from '../components/datePicker';
import { openNotesDialog, type NotesDialogPayload } from './notesDialog';
import {
  buildActivitySuggestions,
  canSplitActivityEntry,
  combineLogicalDayAndTime,
  CompiledActivitySuggestions,
  computeSplitMidpointSec,
  filterActivitySuggestions,
  resolveActivityTimeRange,
} from './activityEditorHelpers';

export {
  buildActivitySuggestions,
  canSplitActivityEntry,
  combineLogicalDayAndTime,
  computeSplitMidpointSec,
  filterActivitySuggestions,
  resolveActivityTimeRange,
  type ActivitySuggestion,
  type CompiledActivitySuggestions,
  type ResolvedTimeRange,
} from './activityEditorHelpers';

export interface ActivityEditorOptions {
  snapshot: HostSnapshot;
  spData: SpDataInput | null;
  defaultDayKey: string;
  entry?: ActivityLogEntry;
  existingNote?: string;
  initialStartSec?: number;
  initialEndSec?: number;
  onSave: (msg: HostMessage, successMsg: string) => void;
  onDelete: (key: string) => void;
  onSplit?: (key: string, splitAtSec: number) => void;
  onOpenNotes?: (payload: NotesDialogPayload) => void;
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

interface SuggestionsCacheEntry {
  tasksRef: SpDataInput['tasks'] | undefined;
  tasksLen: number;
  archivedRef: SpDataInput['archivedTasks'] | undefined;
  archivedLen: number;
  taskTitlesRef: Record<string, string> | undefined;
  taskNotesRef: Record<string, string> | undefined;
  projectTitlesRef: Record<string, string> | undefined;
  projectsRef: SpDataInput['projects'] | undefined;
  projectsLen: number;
  compiled: CompiledActivitySuggestions;
}

let cachedSuggestions: SuggestionsCacheEntry | null = null;
let entryDateField: DialogDateField | null = null;
let entryProjectSelect: CustomSelectController | null = null;
let entryStartPicker: TimePickerController | null = null;
let entryEndPicker: TimePickerController | null = null;
let entryCancelWired = false;
let activeEntryPopoverCheck: (() => boolean) | null = null;

function getEntryDateField(): DialogDateField {
  if (!entryDateField) {
    entryDateField = createDialogDateField('tiEntryDateBtn', 'tiEntryDateLabel', 'tiEntryDatePopover');
  }
  return entryDateField;
}

function getEntryProjectSelect(): CustomSelectController {
  if (!entryProjectSelect) {
    entryProjectSelect = createCustomSelect($('tiEntryProjectWrap'), 'No project', 'Project');
  }
  return entryProjectSelect;
}

function getEntryTimePickers(): { start: TimePickerController; end: TimePickerController } {
  if (!entryStartPicker) entryStartPicker = createTimePickerField($('tiEntryStartWrap'), 'Start time');
  if (!entryEndPicker) entryEndPicker = createTimePickerField($('tiEntryEndWrap'), 'End time');
  return { start: entryStartPicker, end: entryEndPicker };
}

function getCompiledSuggestions(opts: ActivityEditorOptions): CompiledActivitySuggestions {
  const tasksRef = opts.spData?.tasks;
  const archivedRef = opts.spData?.archivedTasks;
  const projectsRef = opts.spData?.projects;
  const taskTitlesRef = opts.snapshot.store.taskTitles;
  const taskNotesRef = opts.snapshot.store.taskNotes;
  const projectTitlesRef = opts.snapshot.store.projectTitles;
  const tasksLen = tasksRef?.length ?? 0;
  const archivedLen = archivedRef?.length ?? 0;
  const projectsLen = projectsRef?.length ?? 0;

  if (
    !cachedSuggestions ||
    cachedSuggestions.tasksRef !== tasksRef ||
    cachedSuggestions.tasksLen !== tasksLen ||
    cachedSuggestions.archivedRef !== archivedRef ||
    cachedSuggestions.archivedLen !== archivedLen ||
    cachedSuggestions.taskTitlesRef !== taskTitlesRef ||
    cachedSuggestions.taskNotesRef !== taskNotesRef ||
    cachedSuggestions.projectTitlesRef !== projectTitlesRef ||
    cachedSuggestions.projectsRef !== projectsRef ||
    cachedSuggestions.projectsLen !== projectsLen
  ) {
    cachedSuggestions = {
      tasksRef,
      tasksLen,
      archivedRef,
      archivedLen,
      taskTitlesRef,
      taskNotesRef,
      projectTitlesRef,
      projectsRef,
      projectsLen,
      compiled: buildActivitySuggestions({
        tasks: tasksRef,
        archivedTasks: archivedRef,
        projects: projectsRef,
        taskTitles: taskTitlesRef,
        taskNotes: taskNotesRef,
        projectTitles: projectTitlesRef,
      }),
    };
  }
  return cachedSuggestions.compiled;
}

export function openActivityEditorDialog(opts: ActivityEditorOptions): void {
  const dialog = $<HTMLDialogElement>('tiEntryDialog');
  const isStoredEdit = Boolean(opts.entry?.sessionKey);
  const isIdleEntry = opts.entry?.kind === 'idle';
  const isDerivedBreak = Boolean(opts.entry && !opts.entry.sessionKey && !isIdleEntry);
  const workBtn = $('tiEntryTypeWork');
  const breakBtn = $('tiEntryTypeBreak');
  const { start: startPicker, end: endPicker } = getEntryTimePickers();
  const durPills = $('tiDurPills');
  const titleInput = $<HTMLInputElement>('tiEntryTitle');
  const titleMenu = $('tiEntryTitleMenu');
  const projSelect = getEntryProjectSelect();
  const noteInput = $<HTMLTextAreaElement>('tiEntryNote');
  const noteViewBtn = $('tiEntryNoteViewBtn');
  const noteCopyBtn = $('tiEntryNoteCopyBtn');
  const taskFields = $('tiEntryTaskFields');
  const errEl = $('tiEntryError');
  const delBtn = $('tiEntryDeleteBtn');
  const splitBtn = $('tiEntrySplitBtn');
  const gapSection = $('tiGapSection');
  const gapList = $('tiGapPills');

  const projMap = new Map((opts.spData?.projects || []).map((p) => [p.id, p]));
  const { byTitle: suggestionsByTitle, sorted: sortedSuggestions } = getCompiledSuggestions(opts);

  let pickedTaskId: string | null = null;
  let noteDirty = false;
  let activeOptionIdx = -1;
  let currentMatches: typeof sortedSuggestions = [];

  const syncNoteButtons = () => {
    const hasNote = noteInput.value.trim().length > 0;
    noteViewBtn.classList.toggle('hidden', !hasNote);
    noteCopyBtn.classList.toggle('hidden', !hasNote);
  };

  const closeTitleMenu = () => {
    titleMenu.classList.add('hidden');
    titleInput.setAttribute('aria-expanded', 'false');
    titleInput.removeAttribute('aria-activedescendant');
    activeOptionIdx = -1;
  };

  const applySuggestion = (s: (typeof sortedSuggestions)[number]) => {
    titleInput.value = s.title;
    pickedTaskId = s.taskId;
    if (s.projectId) projSelect.setValue(s.projectId);
    if (!noteDirty) {
      noteInput.value = s.note || '';
      syncNoteButtons();
    }
    closeTitleMenu();
  };

  const setActiveOption = (idx: number) => {
    const buttons = titleMenu.querySelectorAll<HTMLButtonElement>('[role="option"]');
    if (buttons.length === 0) return;
    activeOptionIdx = ((idx % buttons.length) + buttons.length) % buttons.length;
    buttons.forEach((b, i) => {
      const selected = i === activeOptionIdx;
      b.setAttribute('aria-selected', String(selected));
      if (selected) {
        titleInput.setAttribute('aria-activedescendant', b.id);
        b.scrollIntoView({ block: 'nearest' });
      }
    });
  };

  const renderTitleMenu = () => {
    currentMatches = filterActivitySuggestions(sortedSuggestions, titleInput.value, 40);
    activeOptionIdx = -1;
    titleInput.removeAttribute('aria-activedescendant');
    if (currentMatches.length === 0) {
      closeTitleMenu();
      return;
    }
    const frag = document.createDocumentFragment();
    currentMatches.forEach((s, idx) => {
      const btn = el('button', 'ti-dropdown-option');
      btn.type = 'button';
      btn.id = `tiEntryTitleOpt_${idx}`;
      btn.setAttribute('role', 'option');
      btn.setAttribute('aria-selected', 'false');
      const left = el('span', 'ti-select-trigger-left');
      if (s.projectId) {
        const dot = el('span', 'ti-select-dot');
        dot.style.background = colorForKey(s.projectId, projMap.get(s.projectId)?.theme?.primary);
        left.append(dot);
      }
      left.append(el('span', 'ti-dropdown-option-label', s.title));
      btn.append(left);
      if (s.projectName) btn.append(el('span', 'ti-dropdown-meta', s.projectName));
      btn.addEventListener('mousedown', (e) => {
        e.preventDefault();
        applySuggestion(s);
      });
      frag.append(btn);
    });
    titleMenu.replaceChildren(frag);
    titleMenu.classList.remove('hidden');
    titleInput.setAttribute('aria-expanded', 'true');
  };

  noteInput.oninput = () => {
    noteDirty = true;
    syncNoteButtons();
  };

  noteCopyBtn.onclick = async () => {
    const text = noteInput.value;
    if (!text.trim()) return;
    try {
      await copyTextToClipboard(text);
      noteCopyBtn.textContent = 'Copied';
      setTimeout(() => {
        if (noteCopyBtn.textContent === 'Copied') noteCopyBtn.textContent = 'Copy';
      }, 1500);
    } catch {
      noteCopyBtn.textContent = 'Copy failed';
      setTimeout(() => {
        if (noteCopyBtn.textContent === 'Copy failed') noteCopyBtn.textContent = 'Copy';
      }, 1500);
    }
  };

  noteViewBtn.onclick = () => {
    const noteText = noteInput.value;
    if (!noteText.trim()) return;
    const dayKey = dateField.getDayKey() || opts.defaultDayKey;
    const startVal = startPicker.getValue();
    const endVal = endPicker.getValue();
    const projId = projSelect.getValue();
    const projName = projMap.get(projId)?.title || opts.entry?.projectName || '';
    const metaParts = [formatDisplayDate(dayKey), `${startVal}–${endVal}`];
    if (projName && projName !== '—') metaParts.push(projName);
    const payload: NotesDialogPayload = {
      title: titleInput.value.trim() || opts.entry?.title || 'Activity Notes',
      parentTitle: opts.entry?.parentTitle,
      meta: metaParts.join(' · '),
      noteText,
    };
    if (opts.onOpenNotes) {
      opts.onOpenNotes(payload);
    } else {
      openNotesDialog(payload, () => {});
    }
  };

  titleInput.onfocus = () => renderTitleMenu();
  titleInput.oninput = () => {
    pickedTaskId = null;
    renderTitleMenu();
    const match = suggestionsByTitle.get(titleInput.value.trim().toLowerCase());
    if (!match) return;
    if (match.projectId && !projSelect.getValue()) projSelect.setValue(match.projectId);
    if (match.note && !noteDirty && !noteInput.value) {
      noteInput.value = match.note;
      syncNoteButtons();
    }
  };
  titleInput.onblur = () => closeTitleMenu();
  titleInput.onkeydown = (e) => {
    const menuOpen = !titleMenu.classList.contains('hidden');
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      if (!menuOpen) renderTitleMenu();
      setActiveOption(activeOptionIdx + 1);
      return;
    }
    if (e.key === 'ArrowUp') {
      e.preventDefault();
      if (!menuOpen) renderTitleMenu();
      setActiveOption(activeOptionIdx - 1);
      return;
    }
    if (e.key === 'Enter' && menuOpen && activeOptionIdx >= 0 && currentMatches[activeOptionIdx]) {
      e.preventDefault();
      applySuggestion(currentMatches[activeOptionIdx]);
      return;
    }
    if (e.key === 'Escape' && menuOpen) {
      e.preventDefault();
      e.stopPropagation();
      closeTitleMenu();
    }
  };

  const dateField = getEntryDateField();
  const closePopovers = () => {
    dateField.close();
    projSelect.close();
    startPicker.close();
    endPicker.close();
    closeTitleMenu();
  };
  activeEntryPopoverCheck = () => {
    const anyOpen =
      !titleMenu.classList.contains('hidden') ||
      dateField.isOpen() ||
      projSelect.isOpen() ||
      startPicker.isOpen() ||
      endPicker.isOpen();
    if (anyOpen) closePopovers();
    return anyOpen;
  };
  if (!entryCancelWired) {
    entryCancelWired = true;
    dialog.addEventListener('cancel', (e) => {
      if (activeEntryPopoverCheck?.()) {
        e.preventDefault();
      }
    });
  }
  closePopovers();
  let selectedKind: SessionKind =
    opts.entry?.kind === 'break' ? SESSION_KIND.BREAK : SESSION_KIND.WORK;

  $('tiEntryHeading').textContent = isIdleEntry
    ? 'Recover or Delete Idle Entry'
    : isStoredEdit
      ? 'Edit Activity Entry'
      : isDerivedBreak
        ? 'Fill or Convert Gap'
        : 'Add Activity Entry';
  errEl.classList.add('hidden');
  errEl.textContent = '';

  projSelect.setOptions(
    [
      { value: '', label: 'No project' },
      ...(opts.spData?.projects || []).map((p) => ({
        value: p.id,
        label: p.title || p.id,
        color: colorForKey(p.id, p.theme?.primary),
      })),
    ],
    opts.entry?.projectId || '',
  );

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
  const durFrag = document.createDocumentFragment();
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
    durFrag.append(btn);
  }
  durPills.replaceChildren(durFrag);

  const renderSlots = (dayKey: string, autoPick: boolean) => {
    if (opts.entry) {
      gapList.replaceChildren();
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
      gapList.replaceChildren();
      gapSection.classList.add('hidden');
      return;
    }
    gapSection.classList.remove('hidden');
    const slotFrag = document.createDocumentFragment();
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
      slotFrag.append(btn);
    });
    gapList.replaceChildren(slotFrag);
    if (autoPick) {
      startPicker.setValue(formatClockTime(slots[0].startSec));
      endPicker.setValue(formatClockTime(slots[0].endSec));
    }
  };

  dateField.setOnChange((dayKey) => {
    if (!opts.entry) renderSlots(dayKey, true);
  });

  let initialTitleLower = '';
  let initialDayKey = '';
  let initialStartHhmm = '';
  let initialEndHhmm = '';

  const hasInitialTimes =
    !opts.entry &&
    opts.initialStartSec !== undefined &&
    opts.initialEndSec !== undefined &&
    Number.isFinite(opts.initialStartSec) &&
    Number.isFinite(opts.initialEndSec) &&
    opts.initialEndSec > opts.initialStartSec;

  if (opts.entry) {
    initialDayKey = opts.entry.dayKey;
    initialStartHhmm = formatClockTime(opts.entry.startSec);
    initialEndHhmm = formatClockTime(opts.entry.endSec);
    dateField.setDayKey(initialDayKey, opts.snapshot.dayContext.todayStr);
    startPicker.setValue(initialStartHhmm);
    endPicker.setValue(initialEndHhmm);
    let initialTitle = opts.entry.kind === 'break' ? '' : opts.entry.title;
    if (isIdleEntry) {
      if (initialTitle === 'Idle discarded') {
        initialTitle = '';
      } else if (initialTitle.endsWith(' (idle discarded)')) {
        initialTitle = initialTitle.slice(0, -' (idle discarded)'.length);
      }
    }
    titleInput.value = initialTitle;
    initialTitleLower = initialTitle.trim().toLowerCase();
    projSelect.setValue(opts.entry.projectId || '');
    noteInput.value = opts.existingNote || '';
    gapSection.classList.add('hidden');
    if (isStoredEdit) {
      delBtn.classList.remove('hidden');
      delBtn.onclick = () => {
        if (opts.entry?.sessionKey) opts.onDelete(opts.entry.sessionKey);
        closePopovers();
        dialog.close();
      };
      const canSplit = Boolean(
        !isIdleEntry && opts.onSplit && canSplitActivityEntry(opts.entry.durationSec),
      );
      splitBtn.classList.toggle('hidden', !canSplit);
      splitBtn.onclick = canSplit
        ? () => {
            if (!opts.entry?.sessionKey || !opts.onSplit) return;
            opts.onSplit(
              opts.entry.sessionKey,
              computeSplitMidpointSec(opts.entry.startSec, opts.entry.endSec),
            );
            closePopovers();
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
    const startSec = hasInitialTimes ? Math.floor(opts.initialStartSec!) : nowSec - 1800;
    const endSec = hasInitialTimes ? Math.floor(opts.initialEndSec!) : nowSec;
    dateField.setDayKey(opts.defaultDayKey, opts.snapshot.dayContext.todayStr);
    startPicker.setValue(formatClockTime(startSec));
    endPicker.setValue(formatClockTime(endSec));
    titleInput.value = '';
    projSelect.setValue('');
    noteInput.value = '';
    delBtn.classList.add('hidden');
    delBtn.onclick = null;
    splitBtn.classList.add('hidden');
    splitBtn.onclick = null;
    renderSlots(dateField.getDayKey(), !hasInitialTimes);
  }

  syncNoteButtons();
  syncKindUi();

  $('tiEntryCancelBtn').onclick = () => {
    closePopovers();
    dialog.close();
  };
  $('tiEntrySaveBtn').onclick = () => {
    if (!startPicker.isValid() || !endPicker.isValid()) {
      errEl.textContent = 'Please enter valid start and end times (HH:MM).';
      errEl.classList.remove('hidden');
      return;
    }
    const curDayKey = dateField.getDayKey();
    const curStartHhmm = startPicker.getValue();
    const curEndHhmm = endPicker.getValue();
    let finalStartSec: number;
    let finalDurationSec: number;

    if (
      isStoredEdit &&
      opts.entry &&
      curDayKey === initialDayKey &&
      curStartHhmm === initialStartHhmm &&
      curEndHhmm === initialEndHhmm &&
      opts.entry.durationSec > 0
    ) {
      finalStartSec = opts.entry.startSec;
      finalDurationSec = opts.entry.durationSec;
    } else {
      const range = resolveActivityTimeRange(curDayKey, curStartHhmm, curEndHhmm, dayCutoffMs);
      if (!range.ok) {
        errEl.textContent = range.error;
        errEl.classList.remove('hidden');
        return;
      }
      finalStartSec = range.startSec;
      finalDurationSec = range.durationSec;
    }

    const isBreak = selectedKind === SESSION_KIND.BREAK;
    const title = isBreak ? '' : titleInput.value.trim();
    if (!isBreak && !title) {
      errEl.textContent = 'Please enter a title for this activity.';
      errEl.classList.remove('hidden');
      return;
    }
    const titleLower = title.toLowerCase();
    const matched = !isBreak ? suggestionsByTitle.get(titleLower) : undefined;
    const taskId = isBreak
      ? ''
      : opts.entry?.taskId && opts.entry.taskId.length > 0 && titleLower === initialTitleLower
        ? opts.entry.taskId
        : pickedTaskId || matched?.taskId || `manual_${Date.now().toString(36)}`;
    const projectId = isBreak ? '' : projSelect.getValue();
    const projectTitle = isBreak ? '' : projMap.get(projectId)?.title || '';

    opts.onSave(
      {
        type: 'upsertSession',
        originalKey: opts.entry?.sessionKey || undefined,
        startSec: finalStartSec,
        durationSec: finalDurationSec,
        taskId,
        title,
        projectId,
        projectTitle,
        kind: selectedKind,
        note: isBreak ? undefined : noteInput.value,
      },
      isIdleEntry
        ? 'Recovered idle entry.'
        : isStoredEdit
          ? 'Updated activity entry.'
          : 'Added activity entry.',
    );
    closePopovers();
    dialog.close();
  };

  dialog.onclose = closePopovers;
  dialog.showModal();
}
