import { describe, expect, it } from 'vitest';
import type { DB, RawCollections, Task } from '../types';
import { buildSeed, defaultSettings } from './logic';
import { applyChanges, everything, fromServer, normalizeSettings, recordOf, splitPersonal, toCollections } from './wire';

const load = (db: DB) => fromServer(JSON.parse(JSON.stringify(toCollections(db))) as RawCollections)!;
const seed = buildSeed('2026-11-03');

describe('wire format', () => {
  it('round-trips the whole database through the server records', () => {
    const db: DB = {
      ...seed,
      settings: {
        ...seed.settings,
        people: [{ id: 'carlos', name: 'Carlos', color: 'blue', account: 'owner' }],
        views: [{ id: 'v1', name: 'Stuck', query: 'status=stuck' }],
        favorites: ['seed-tour'],
        collapsed: ['seed-tour-next'],
      },
      projects: seed.projects.map((p) => (p.id === 'seed-tour' ? { ...p, favorite: true, members: ['owner'] } : p)),
      groups: seed.groups.map((g) => (g.id === 'seed-tour-next' ? { ...g, collapsed: true } : g)),
      tasks: seed.tasks.map((t, i) => (i === 0 ? { ...t, ownerId: 'carlos', repeat: { every: 2, unit: 'week' as const } } : t)),
      routineChecks: { '2026-11-03': ['seed-r1'] },
      dayNotes: { '2026-11-03': 'A good day' },
      timer: { title: 'Writing', projectId: 'seed-tour', taskId: null, startedAt: '2026-11-03T09:00:00.000Z' },
      inbox: [{ id: 'n1', kind: 'assigned', text: 'Hello', at: '2026-11-03T09:00:00.000Z', taskId: null, projectId: null, from: 'x', read: false }],
    };
    expect(load(db)).toEqual(db);
  });

  it('loads data stored before there were accounts: one settings record, and personal fields on shared ones', () => {
    const db = fromServer({
      meta: [{ id: 'settings', statuses: defaultSettings().statuses, priorities: [], weekStartsOn: 0, dailyGoalMinutes: 60 }],
      projects: [{ id: 'p', name: 'P', favorite: true }],
      groups: [{ id: 'g', projectId: 'p', name: 'G', collapsed: true }],
      tasks: [{ id: 't1', projectId: 'p', groupId: 'g', title: 'Old task', statusId: 'todo', priorityId: null, plannedFor: '2026-11-03' }],
      plans: [],
    })!;
    expect(db.settings).toMatchObject({ people: [], priorities: [], weekStartsOn: 0, dailyGoalMinutes: 60, favorites: ['p'], collapsed: ['g'] });
    expect(db.tasks[0]).toMatchObject({ ownerId: null, repeat: null, plannedFor: '2026-11-03' });
    expect(db.projects[0]).toMatchObject({ favorite: true, members: null });
    expect(db.groups[0].collapsed).toBe(true);
  });

  it('keeps stored people, dropping malformed ones', () => {
    const settings = normalizeSettings({
      people: [{ id: 'jorge', name: 'Jorge', color: 'orange' }, { id: 'x' }, { id: 'luis', name: 'Luis' }],
    });
    expect(settings.people).toEqual([
      { id: 'jorge', name: 'Jorge', color: 'orange' },
      { id: 'luis', name: 'Luis', color: 'gray' },
    ]);
  });

  it('reports a first run when there are no settings yet', () => {
    expect(fromServer({})).toBeNull();
  });

  it('stores every seed record on first run', () => {
    const changes = everything(seed);
    expect(changes.put.filter((p) => p.c === 'tasks')).toHaveLength(8);
    expect(changes.put.filter((p) => p.c === 'meta').map((p) => p.d.id)).toEqual(['settings', 'prefs', 'timer']);
    expect(changes.put.filter((p) => p.c === 'plans').map((p) => p.d)).toEqual([{ id: 'seed-t5', date: '2026-11-03' }]);
  });

  it('applies a batch the same way the server stores it', () => {
    const renamed = { ...seed.tasks[0], title: 'Renamed' };
    const next = applyChanges(seed, {
      put: [
        { c: 'tasks', d: renamed },
        { c: 'dayNotes', d: { id: '2026-11-03', text: 'hi' } as never },
      ],
      del: [{ c: 'tasks', id: seed.tasks[1].id }],
    });
    expect(next.tasks).toHaveLength(seed.tasks.length - 1);
    expect(next.tasks.find((t) => t.id === renamed.id)?.title).toBe('Renamed');
    expect(next.tasks.some((t) => t.id === seed.tasks[1].id)).toBe(false);
    expect(next.dayNotes['2026-11-03']).toBe('hi');
    expect(seed.tasks[0].title).not.toBe('Renamed');
  });
});

describe('personal fields on shared records', () => {
  const [task] = seed.tasks;
  const [project] = seed.projects;

  it('are stored apart, so planning a task doesn’t touch the task others see', () => {
    const changes = splitPersonal(seed, { put: [{ c: 'tasks', d: { ...task, plannedFor: '2026-11-05', updatedAt: 'later' } as Task }], del: [] });
    expect(changes.put).toEqual([{ c: 'plans', d: { id: task.id, date: '2026-11-05' } }]);
    const planned = applyChanges(seed, changes);
    expect(planned.tasks[0].plannedFor).toBe('2026-11-05');
    expect(load(planned).tasks[0].plannedFor).toBe('2026-11-05');
  });

  it('survive someone else changing the shared record', () => {
    const mine = applyChanges(seed, { put: [{ c: 'plans', d: { id: task.id, date: '2026-11-05' } as never }], del: [] });
    const { plannedFor: _, ...fromServerRecord } = { ...task, title: 'Edited by someone else' };
    const next = applyChanges(mine, { put: [{ c: 'tasks', d: fromServerRecord }], del: [] });
    expect(next.tasks[0]).toMatchObject({ title: 'Edited by someone else', plannedFor: '2026-11-05' });
  });

  it('cover starred projects and folded groups', () => {
    const changes = splitPersonal(seed, {
      put: [
        { c: 'projects', d: { ...project, favorite: true } as never },
        { c: 'groups', d: { ...seed.groups[0], collapsed: true, name: 'Renamed' } as never },
      ],
      del: [],
    });
    expect(changes.put.map((p) => p.c)).toEqual(['groups', 'meta']);
    expect(changes.put[0].d).not.toHaveProperty('collapsed');
    const next = applyChanges(seed, changes);
    expect(next.settings).toMatchObject({ favorites: [project.id], collapsed: [seed.groups[0].id] });
    expect(next.projects[0].favorite).toBe(true);
    expect(next.groups[0]).toMatchObject({ collapsed: true, name: 'Renamed' });
    expect(recordOf(next, 'projects', project.id)).not.toHaveProperty('favorite');
  });
});
