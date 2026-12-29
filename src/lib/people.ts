import type { Account, DB, Label, Settings, Task } from '../types';

/** The person an account stands for in the list of task owners. */
export const personOf = (settings: Settings, accountId: string): Label | null =>
  settings.people.find((p) => p.account === accountId) ?? null;

export const accountOf = (settings: Settings, personId: string | null): string | null =>
  settings.people.find((p) => p.id === personId)?.account ?? null;

/** What to call an account: the name it has among the task owners, or its own. Null when neither is known. */
export const nameOf = (settings: Settings, accounts: Pick<Account, 'id' | 'name'>[], accountId: string): string | null =>
  personOf(settings, accountId)?.name ?? accounts.find((a) => a.id === accountId)?.name ?? null;

/**
 * Whether a task is someone's to do: it belongs to them, or to nobody yet. Without accounts there
 * is only one person looking, so everything is.
 */
export function isMine(settings: Settings, task: Task, accountId: string): boolean {
  const me = personOf(settings, accountId);
  return !me || task.ownerId === null || task.ownerId === me.id || !settings.people.some((p) => p.id === task.ownerId);
}

/** The person an account most likely is, going by name: the same one, or the same first name. */
export function likelyPerson(people: Label[], name: string): Label | undefined {
  const plain = (text: string) => text.normalize('NFD').replace(/\p{M}/gu, '').trim().toLowerCase();
  const free = people.filter((p) => !p.account);
  return free.find((p) => plain(p.name) === plain(name)) ?? free.find((p) => plain(p.name).split(' ')[0] === plain(name).split(' ')[0]);
}

/** Accounts that can see a project, out of the given ones. */
export function canSee(db: DB, projectId: string | null, accountId: string): boolean {
  const project = db.projects.find((p) => p.id === projectId);
  return !project?.members || project.members.includes(accountId);
}
