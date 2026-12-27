import type { HostMessage, HostSnapshot } from '../../../domain/types';
import type { HabitAnalyticsItem } from '../../../domain/interfaces';
import { $ } from '../core/dom';
import { createDialogDateField, DialogDateField } from '../components/datePicker';

let habitDateField: DialogDateField | null = null;

function getHabitDateField(): DialogDateField {
  if (!habitDateField) {
    habitDateField = createDialogDateField('tiHabitEditDateBtn', 'tiHabitEditDateLabel', 'tiHabitEditDatePopover');
  }
  return habitDateField;
}

export interface HabitEditorOptions {
  snapshot: HostSnapshot;
  habit: HabitAnalyticsItem;
  defaultDayKey: string;
  onSave: (msg: HostMessage, successMsg: string) => void;
}

export function openHabitEditorDialog(opts: HabitEditorOptions): void {
  const dialog = $<HTMLDialogElement>('tiHabitEditDialog');
  const titleInput = $<HTMLInputElement>('tiHabitEditTitle');
  const valueInput = $<HTMLInputElement>('tiHabitEditValue');
  const valueLabel = $('tiHabitEditValueLabel');
  const dateField = getHabitDateField();
  dateField.close();

  const isStopwatch = opts.habit.isStopwatch;
  $('tiHabitEditHeading').textContent = `Edit Habit: ${opts.habit.title}`;
  titleInput.value = opts.habit.title;
  dateField.setDayKey(opts.defaultDayKey, opts.snapshot.dayContext.todayStr);
  valueLabel.textContent = isStopwatch ? 'Minutes on selected date' : 'Count on selected date';

  const loadValueForDate = () => {
    const raw = opts.snapshot.store.habits?.[opts.habit.id]?.countOnDay?.[dateField.getDayKey()] || 0;
    valueInput.value = String(isStopwatch ? Math.round(raw / 60000) : raw);
  };
  loadValueForDate();
  dateField.setOnChange(loadValueForDate);

  $('tiHabitDecBtn').onclick = () => {
    const cur = Number(valueInput.value) || 0;
    valueInput.value = String(Math.max(0, cur - 1));
  };
  $('tiHabitIncBtn').onclick = () => {
    const cur = Number(valueInput.value) || 0;
    valueInput.value = String(cur + 1);
  };

  $('tiHabitEditCancelBtn').onclick = () => {
    dateField.close();
    dialog.close();
  };
  $('tiHabitEditSaveBtn').onclick = () => {
    const dayKey = dateField.getDayKey();
    if (!dayKey) return;
    const numVal = Math.max(0, Math.round(Number(valueInput.value) || 0));
    const spValue = isStopwatch ? numVal * 60000 : numVal;
    const newTitle = titleInput.value.trim() || opts.habit.title;

    opts.onSave(
      {
        type: 'editHabit',
        habitId: opts.habit.id,
        title: newTitle,
        dayKey,
        value: spValue,
      },
      `Updated "${newTitle}".`,
    );
    dateField.close();
    dialog.close();
  };

  dialog.onclose = () => dateField.close();
  dialog.showModal();
}
