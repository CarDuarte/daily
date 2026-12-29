// Which open tasks to go through in a review. Most tasks have no due date, so nothing else brings
// back the ones that were forgotten.

import type { DB, Task } from '../types';
import { diffDays, isoToKey } from './dates';
import { isDone } from './logic';
import { isMine } from './people';
import { dueDatesOf } from './subtasks';

/** A task is up for review once nothing happened on it for this many days. */
export const IDLE_DAYS = 14;
/** One that you keep as it is comes back after this many days. */
export const KEEP_DAYS = 30;

/** Days since anyone changed a task. Planning or keeping it is only yours, so that doesn't count. */
export const idleDays = (task: Task, today: string): number => diffDays(today, isoToKey(task.updatedAt));

/**
 * Whether a review can leave out an open task: something happened on it lately, it comes up by itself
 * because it is planned or due today or later, or you kept it not long ago.
 */
export function isReviewed(task: Task, keptOn: string | undefined, today: string): boolean {
  return (
    idleDays(task, today) < IDLE_DAYS ||
    [task.plannedFor, ...dueDatesOf(task)].some((date) => date !== null && date >= today) ||
    (keptOn !== undefined && diffDays(today, keptOn) < KEEP_DAYS)
  );
}

/** Your open tasks, and those of nobody, that are up for review: the one untouched for longest first. */
export function toReview(db: DB, me: string, today: string): Task[] {
  const { settings, kept } = db;
  const archived = new Set(db.projects.filter((p) => p.status === 'archived').map((p) => p.id));
  return (
    db.tasks
      .filter((t) => !isDone(settings, t) && !archived.has(t.projectId) && isMine(settings, t, me) && !isReviewed(t, kept[t.id], today))
      // Tasks changed together have the same time. The rest makes one that comes back with undo take its old place.
      .sort((a, b) => a.updatedAt.localeCompare(b.updatedAt) || a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id))
  );
}
