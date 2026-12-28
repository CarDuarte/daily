// What someone finds in Daily when they begin. Everyone has an Inbox that only they can see, and
// someone new also gets the same tour and routines as the first person.

import type { Changes, DB, Project, User } from '../types';
import { buildSeed, defaultStatusId } from './logic';
import { prefsOf } from './wire';

export const FIRST_INBOX = 'seed-inbox';
const FIRST_TOUR = 'seed-tour';

/** Nobody else can see it. Without accounts there is nobody else. */
export const isOnlyMine = (project: Project, accounts: boolean) => !accounts || project.members?.length === 1;

/** Someone's own Inbox. Data from before that was remembered has it under its first id. */
export const inboxOf = ({ projects, settings }: DB): Project | undefined =>
  projects.find((p) => p.id === settings.inboxProject) ?? projects.find((p) => p.id === FIRST_INBOX && p.name.trim().toLowerCase() === 'inbox');

/**
 * Where a quick task goes unless you say otherwise: the project you chose last time, or your Inbox.
 * One that others can see has to be chosen each time, so nothing ends up there by accident.
 */
export function quickProject(db: DB, open: Project[], lastUsed: string | null, accounts: boolean): string | undefined {
  const mine = open.filter((p) => isOnlyMine(p, accounts));
  return [lastUsed, db.settings.inboxProject, FIRST_INBOX].find((id) => mine.some((p) => p.id === id)) ?? mine[0]?.id ?? open[0]?.id;
}

const hasNothing = ({ settings, timer, activities, routines, routineChecks, dayNotes, plans }: DB) =>
  !timer && ![activities, routines, settings.favorites, settings.views].some((list) => list.length) && ![routineChecks, dayNotes, plans].some((days) => Object.keys(days).length);

/**
 * Gives someone their Inbox. Projects used to start out shared: while nobody else has used Daily
 * (`alone`), the first person's Inbox and tour simply become private.
 */
export function ownStart(db: DB, user: User, alone: boolean, today: string): Changes {
  const now = new Date().toISOString();
  const start = (inboxProject: string) => ({ c: 'meta' as const, d: { id: 'prefs', ...prefsOf(db.settings), inboxProject } });
  const first = db.projects.find((p) => p.id === FIRST_INBOX);
  if (first && (first.members?.length === 1 || (!first.members && alone))) {
    const shared = db.projects.filter((p) => [FIRST_INBOX, FIRST_TOUR].includes(p.id) && !p.members && alone);
    return { put: [start(FIRST_INBOX), ...shared.map((p) => ({ c: 'projects' as const, d: { ...p, members: [user.id], updatedAt: now } }))], del: [] };
  }

  // Fixed ids, so two devices starting at the same moment don't make two of everything.
  const own = (id: string) => `${id}-${user.id}`;
  const seed = buildSeed(today, user);
  const isNew = hasNothing(db);
  const wanted = (projectId: string) => isNew || projectId === FIRST_INBOX;
  const before = Math.min(0, ...db.projects.map((p) => p.order)) - seed.projects.length;
  const taken = db.projects.some((p) => p.name.trim().toLowerCase() === 'inbox');
  const { statuses, priorities } = db.settings;
  return {
    put: [
      start(own(FIRST_INBOX)),
      ...seed.projects
        .filter((p) => wanted(p.id))
        .map((p, i) => ({ c: 'projects' as const, d: { ...p, id: own(p.id), name: p.id === FIRST_INBOX && taken ? 'My Inbox' : p.name, order: before + i } })),
      ...seed.groups.filter((g) => wanted(g.projectId)).map((g) => ({ c: 'groups' as const, d: { ...g, id: own(g.id), projectId: own(g.projectId) } })),
      ...seed.tasks
        .filter((t) => wanted(t.projectId))
        .map((t) => ({
          c: 'tasks' as const,
          d: {
            ...t,
            id: own(t.id),
            projectId: own(t.projectId),
            groupId: own(t.groupId),
            // The labels are everyone's, and may no longer be the ones Daily came with.
            statusId: statuses.some((s) => s.id === t.statusId) ? t.statusId : defaultStatusId(db.settings),
            priorityId: priorities.some((p) => p.id === t.priorityId) ? t.priorityId : null,
          },
        })),
      ...(isNew ? seed.routines.map((r) => ({ c: 'routines' as const, d: { ...r, id: own(r.id) } })) : []),
    ],
    del: [],
  };
}
