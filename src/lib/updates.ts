import type { Task, Update } from '../types';

/**
 * Looks up what was written on a task, newest first. An update that isn't in its task's project is
 * left out: the server takes them along when a task moves, so that one is from someone who can't
 * see the task.
 */
export function updatesOn(updates: Update[]): (task: Pick<Task, 'id' | 'projectId'>) => Update[] {
  const found = new Map<string, Update[]>();
  for (const update of updates) {
    const key = `${update.projectId}/${update.taskId}`;
    const list = found.get(key);
    if (list) list.push(update);
    else found.set(key, [update]);
  }
  for (const list of found.values()) list.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  return (task) => found.get(`${task.projectId}/${task.id}`) ?? [];
}
