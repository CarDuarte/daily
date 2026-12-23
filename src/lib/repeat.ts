import type { Repeat, Settings, Task } from '../types';
import { addDays, diffDays, fromKey, toKey } from './dates';
import { defaultStatusId, subtaskDefaults } from './logic';

/** The date one step later. Months keep their day where they can: Jan 31, Feb 28, Mar 31. */
export function nextDate(date: string, { every, unit, day }: Repeat): string {
  const d = fromKey(date);
  if (unit === 'day' || unit === 'week') {
    d.setDate(d.getDate() + every * (unit === 'week' ? 7 : 1));
    return toKey(d);
  }
  const months = unit === 'year' ? every * 12 : every;
  const lastDay = new Date(d.getFullYear(), d.getMonth() + months + 1, 0);
  return toKey(new Date(lastDay.getFullYear(), lastDay.getMonth(), Math.min(day ?? d.getDate(), lastDay.getDate())));
}

/** A repeat that remembers which day of the month to aim for. */
export function repeatFrom(repeat: Repeat, dueDate: string | null): Repeat {
  const { every, unit } = repeat;
  return dueDate && (unit === 'month' || unit === 'year') ? { every, unit, day: fromKey(dueDate).getDate() } : { every, unit };
}

/** The next occurrence of a repeating task that was just finished: due on the first date after today. */
export function nextOccurrence(task: Task, settings: Settings, today: string, id: string, now: string): Task {
  const repeat = task.repeat!;
  let dueDate = nextDate(task.dueDate ?? today, repeat);
  while (dueDate <= today) dueDate = nextDate(dueDate, repeat);
  /** Other dates stay as far from the due date as they were. */
  const moved = (date: string | null) => (date && task.dueDate ? addDays(date, diffDays(dueDate, task.dueDate)) : null);
  /** A subtask can't be late in a task that has only just begun. */
  const fromToday = (date: string | null) => (date && date < today ? today : date);
  return {
    ...task,
    id,
    statusId: defaultStatusId(settings),
    progress: 0,
    startDate: moved(task.startDate),
    dueDate,
    plannedFor: null,
    files: [], // They belong to the one that was done.
    subtasks: task.subtasks.map((s) => ({ ...s, ...subtaskDefaults(), dueDate: fromToday(moved(s.dueDate)) })),
    createdAt: now,
    updatedAt: now,
    completedAt: null,
  };
}

const UNIT_NAMES: Record<Repeat['unit'], string> = { day: 'day', week: 'week', month: 'month', year: 'year' };

export function describeRepeat({ every, unit }: Repeat): string {
  return every === 1 ? `Every ${UNIT_NAMES[unit]}` : `Every ${every} ${UNIT_NAMES[unit]}s`;
}
