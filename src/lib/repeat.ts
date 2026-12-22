import type { Repeat, Settings, Task } from '../types';
import { diffDays, fromKey, toKey } from './dates';
import { defaultStatusId } from './logic';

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
  const shift = task.dueDate ? diffDays(dueDate, task.dueDate) : 0;
  const start = task.startDate && task.dueDate ? fromKey(task.startDate) : null;
  start?.setDate(start.getDate() + shift);
  return {
    ...task,
    id,
    statusId: defaultStatusId(settings),
    progress: 0,
    startDate: start ? toKey(start) : null,
    dueDate,
    plannedFor: null,
    files: [], // They belong to the one that was done.
    subtasks: task.subtasks.map((s) => ({ ...s, done: false })),
    createdAt: now,
    updatedAt: now,
    completedAt: null,
  };
}

const UNIT_NAMES: Record<Repeat['unit'], string> = { day: 'day', week: 'week', month: 'month', year: 'year' };

export function describeRepeat({ every, unit }: Repeat): string {
  return every === 1 ? `Every ${UNIT_NAMES[unit]}` : `Every ${every} ${UNIT_NAMES[unit]}s`;
}
