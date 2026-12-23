// Subtasks: the steps of a task, each with a status and a due date of its own.

import type { Label, Settings, Subtask, Task } from '../types';
import { defaultStatusId, firstOfKind, isDone, kindOf, statusOf } from './logic';

/**
 * The status a subtask shows. When it doesn't agree with `done`, that is what counts: the status
 * was removed, or someone ticked the subtask in a version from before they had one.
 */
export function subtaskStatus(settings: Settings, { done, statusId }: Pick<Subtask, 'done' | 'statusId'>): Label {
  const chosen = settings.statuses.find((s) => s.id === statusId);
  if (chosen && (chosen.kind === 'done') === done) return chosen;
  return (done && firstOfKind(settings, 'done')) || statusOf(settings, defaultStatusId(settings));
}

/** Finished or not follows from the status, like on a task. */
export const withStatus = (settings: Settings, subtask: Subtask, statusId: string): Subtask => ({
  ...subtask,
  statusId,
  done: kindOf(settings, statusId) === 'done',
});

/** "2 tasks and 1 subtask", leaving out what there is none of. */
export const countWork = (tasks: number, subtasks: number): string =>
  [[tasks, 'task'] as const, [subtasks, 'subtask'] as const]
    .filter(([n]) => n > 0)
    .map(([n, name]) => `${n} ${name}${n === 1 ? '' : 's'}`)
    .join(' and ');

export interface DueSubtask {
  task: Task;
  subtask: Subtask;
  dueDate: string;
}

/** What is still to do in these tasks by a certain day. In a finished task nothing is. */
export const dueSubtasks = (tasks: Task[], settings: Settings): DueSubtask[] =>
  tasks
    .filter((task) => !isDone(settings, task))
    .flatMap((task) => task.subtasks.flatMap((subtask) => (subtask.dueDate && !subtask.done ? [{ task, subtask, dueDate: subtask.dueDate }] : [])));

/** Every day something about an unfinished task is due: the task itself, or one of its subtasks. */
export const dueDatesOf = (task: Task): string[] =>
  [task.dueDate, ...task.subtasks.map((s) => (s.done ? null : s.dueDate))].filter((date) => date !== null);
