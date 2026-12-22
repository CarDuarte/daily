import { describe, expect, it } from 'vitest';
import type { DB, Project, Task, User } from '../types';
import { activityDefaults, buildSeed, byOrder, groupDefaults, projectDefaults, taskDefaults } from './logic';
import { ownStart, quickProject } from './start';
import { applyChanges, toStore } from './wire';

const TODAY = '2026-11-03';
const stamps = { createdAt: '2026-10-01T10:00:00.000Z', updatedAt: '2026-10-01T10:00:00.000Z' };
const eva: User = { id: 'eva', name: 'Eva', login: 'eva@example.com', role: 'member' };
const project = (id: string, extra: Partial<Project> = {}): Project => ({ ...projectDefaults(), ...stamps, id, name: id, ...extra });

/** What Eva sees when she first signs in to a Daily that others already use. */
function shared(projects: Project[] = [project('p')]): DB {
  const seed = buildSeed(TODAY);
  return {
    ...seed,
    settings: { ...seed.settings, inboxProject: null },
    projects,
    groups: projects.map((p) => ({ ...groupDefaults(), ...stamps, id: `${p.id}-g`, projectId: p.id })),
    tasks: [],
    routines: [],
    plans: {},
  };
}
const start = (db: DB, alone = false) => applyChanges(db, toStore(db, ownStart(db, eva, alone, TODAY)));

describe('starting out', () => {
  it('gives someone new an Inbox and a tour that only they see, before everything else', () => {
    const db = start(shared());
    const mine = db.projects.filter((p) => p.id !== 'p');
    expect(mine.map((p) => [p.name, p.members])).toEqual([['Inbox', ['eva']], ['Getting started', ['eva']]]);
    expect([...db.projects].sort(byOrder).map((p) => p.name)).toEqual(['Inbox', 'Getting started', 'p']);
    expect(db.settings.inboxProject).toBe(mine[0].id);
    // Every task and group is in one of these projects, so nobody else sees those either.
    const groups = new Map(db.groups.map((g) => [g.id, g.projectId]));
    expect(db.tasks).toHaveLength(8);
    for (const t of db.tasks) expect([mine[1].id, groups.get(t.groupId)]).toEqual([t.projectId, t.projectId]);
    expect(db.routines).toHaveLength(2);
    expect(db.tasks.filter((t) => t.plannedFor === TODAY)).toHaveLength(1);
    expect(db.projects.find((p) => p.id === 'p')).toEqual(project('p'));
  });

  it('makes the same records when two devices do it at once', () => {
    const [one, two] = [0, 1].map(() => ownStart(shared(), eva, false, TODAY).put.map((p) => `${p.c}/${p.d.id}`));
    expect(one).toEqual(two);
    expect(new Set(one).size).toBe(one.length);
  });

  it('gives only the Inbox to someone who has been using Daily', () => {
    const db = start({ ...shared(), activities: [{ ...activityDefaults(), ...stamps, id: 'a', date: TODAY }] });
    expect(db.projects.map((p) => p.name)).toEqual(['p', 'Inbox']);
    expect([db.tasks.length, db.routines.length]).toEqual([0, 0]);
  });

  it('uses labels that exist, when the usual ones were replaced', () => {
    const db = shared();
    db.settings = { ...db.settings, statuses: [{ id: 'new', name: 'New', color: 'gray', kind: 'todo' }], priorities: [] };
    expect([...new Set(start(db).tasks.map((t) => `${t.statusId}/${t.priorityId}`))]).toEqual(['new/null']);
  });
});

describe('an Inbox from when projects started out shared', () => {
  const inbox = project('seed-inbox', { name: 'Inbox' });
  const tour = project('seed-tour', { name: 'Getting started' });
  const task: Task = { ...taskDefaults(shared().settings), ...stamps, id: 't', projectId: 'seed-inbox', groupId: 'seed-inbox-g', title: 'Mine' };

  it('becomes private while nobody else has used it, with what is in it', () => {
    const db = start({ ...shared([inbox, tour, project('p')]), tasks: [task] }, true);
    expect(db.projects.map((p) => p.members)).toEqual([['eva'], ['eva'], null]);
    expect(db.settings.inboxProject).toBe('seed-inbox');
    expect(db.tasks).toEqual([task]);
  });

  it('stays as it is when others may have tasks in it', () => {
    const db = start({ ...shared([inbox, tour]), tasks: [task] });
    expect(db.projects.find((p) => p.id === 'seed-inbox')!.members).toBeNull();
    expect(db.projects.find((p) => p.id === db.settings.inboxProject)).toMatchObject({ name: 'My Inbox', members: ['eva'] });
  });

  it('is kept when it was made private by hand', () => {
    const db = start(shared([{ ...inbox, members: ['eva'] }, project('p')]));
    expect(db.projects).toHaveLength(2);
    expect(db.settings.inboxProject).toBe('seed-inbox');
  });
});

describe('the project for a quick task', () => {
  const open = [project('team'), project('few', { members: ['ana', 'eva'] }), project('own', { members: ['eva'] }), project('in', { members: ['eva'] })];
  const db = { ...shared(open), settings: { ...shared().settings, inboxProject: 'in' } };

  it('is your Inbox, or the last one used if only you see it', () => {
    expect(quickProject(db, open, null, true)).toBe('in');
    expect(quickProject(db, open, 'own', true)).toBe('own');
  });

  it('is never one that others see, unless there is nothing else', () => {
    expect(quickProject(db, open, 'team', true)).toBe('in');
    expect(quickProject(db, open, 'few', true)).toBe('in');
    expect(quickProject(db, open.filter((p) => p.id !== 'in'), 'team', true)).toBe('own');
    expect(quickProject(db, open.slice(0, 2), 'gone', true)).toBe('team');
    expect(quickProject(db, [], null, true)).toBeUndefined();
  });

  it('is the last one used when there are no accounts', () => {
    expect(quickProject(db, open, 'team', false)).toBe('team');
    expect(quickProject({ ...db, settings: { ...db.settings, inboxProject: null } }, [project('a'), project('seed-inbox')], null, false)).toBe('seed-inbox');
  });
});
