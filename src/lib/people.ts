import type { DB, Label, Settings, Task } from '../types';

/** The person an account stands for in the list of task owners. */
export const personOf = (settings: Settings, accountId: string): Label | null =>
  settings.people.find((p) => p.account === accountId) ?? null;

export const accountOf = (settings: Settings, personId: string | null): string | null =>
  settings.people.find((p) => p.id === personId)?.account ?? null;

/**
 * Whether a task is someone's to do: it belongs to them, or to nobody yet. Without accounts there
 * is only one person looking, so everything is.
 */
export function isMine(settings: Settings, task: Task, accountId: string): boolean {
  const me = personOf(settings, accountId);
  return !me || task.ownerId === null || task.ownerId === me.id || !settings.people.some((p) => p.id === task.ownerId);
}

/** Accounts that can see a project, out of the given ones. */
export function canSee(db: DB, projectId: string | null, accountId: string): boolean {
  const project = db.projects.find((p) => p.id === projectId);
  return !project?.members || project.members.includes(accountId);
}
