import { describe, expect, it } from 'vitest';
import type { Automation, Changes, DB, Group, Project, Put, RawCollections, RawRecord, Task, Update, WireRecord } from '../types';
import { automationDefaults, buildSeed, defaultSettings, projectDefaults } from './logic';
import { applyChanges, applyStored, combine, everything, fromServer, normalizeSettings, recordOf, toCollections, toStore } from './wire';

const load = (db: DB) => fromServer(JSON.parse(JSON.stringify(toCollections(db))) as RawCollections)!;
const seed = buildSeed('2026-11-03');
const update: Update = { id: 'u1', taskId: 'seed-t1', projectId: 'seed-tour', by: 'owner', text: 'Called them', createdAt: '2026-11-03T09:00:00.000Z', updatedAt: '2026-11-03T09:30:00.000Z' };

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
        inboxProject: 'seed-inbox',
      },
      projects: seed.projects.map((p) => (p.id === 'seed-tour' ? { ...p, favorite: true, members: ['owner'] } : p)),
      groups: seed.groups.map((g) => (g.id === 'seed-tour-next' ? { ...g, collapsed: true } : g)),
      tasks: seed.tasks.map((t, i) => (i === 0 ? { ...t, ownerId: 'carlos', repeat: { every: 2, unit: 'week' as const } } : t)),
      updates: [update],
      routineChecks: { '2026-11-03': ['seed-r1'] },
      dayNotes: { '2026-11-03': 'A good day' },
      timer: { title: 'Writing', projectId: 'seed-tour', taskId: null, startedAt: '2026-11-03T09:00:00.000Z' },
      inbox: [{ id: 'n1', kind: 'assigned', text: 'Hello', at: '2026-11-03T09:00:00.000Z', taskId: null, projectId: null, from: 'x', read: false }],
      kept: { 'seed-t1': '2026-10-20' },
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

  it('goes on using preferences from before there were accounts, except those changed since', () => {
    const db = fromServer({
      meta: [{ id: 'settings', weekStartsOn: 0, dailyGoalMinutes: 60 }, { id: 'prefs', dailyGoalMinutes: 90 }],
      projects: [{ id: 'p', name: 'P', favorite: true }],
    })!;
    expect(db.settings).toMatchObject({ weekStartsOn: 0, dailyGoalMinutes: 90, favorites: ['p'] });
  });

  it('gives values nobody can use their default, so one odd record doesn’t break everyone’s screen', () => {
    const odd = { id: 'x', projectId: 'p', groupId: 'g', title: null, tags: ['ok', 5, null], subtasks: [null, { id: 's', title: 'Fine', done: 'yes', statusId: {}, dueDate: 'soon' }, 'no'], dueDate: 'soon', progress: '50', updatedAt: 'whenever' };
    const rule = (id: string, extra: object) => ({ id, ...automationDefaults(), createdAt: 'x', updatedAt: 'x', ...extra }) as unknown as RawRecord;
    const db = fromServer({
      meta: [{ id: 'settings' }],
      projects: [{ id: 'p', name: 7, icon: {}, members: 'ana', checks: 'x' }],
      tasks: [odd],
      updates: [{ id: 'u', taskId: 'x', projectId: 'p', text: null, by: {}, updatedAt: 'whenever' }],
      automations: [
        rule('fine', { when: { on: 'due', days: 1 }, then: [{ do: 'priority', value: null }] }),
        rule('no trigger', { when: null }),
        rule('unknown trigger', { when: { on: 'constructor' } }),
        rule('unknown action', { then: [{ do: 'explode' }, { do: 'add-tag', value: 'x' }] }),
        rule('odd condition', { if: [{ field: 'status' }] }),
      ],
    })!;
    expect(db.tasks[0]).toMatchObject({ title: 'New task', tags: ['ok'], subtasks: [{ id: 's', title: 'Fine', done: false, statusId: null, dueDate: null }], dueDate: null, progress: 0 });
    expect(Number.isNaN(Date.parse(db.tasks[0].updatedAt))).toBe(false);
    expect(db.updates[0]).toMatchObject({ text: '', by: null, createdAt: new Date(0).toISOString(), updatedAt: new Date(0).toISOString() });
    expect(db.projects[0]).toMatchObject({ name: projectDefaults().name, icon: projectDefaults().icon, members: null, checks: {} });
    expect(db.automations.map((a) => a.enabled)).toEqual([true, false, false, false, false]);
    expect(db.automations[3].then).toEqual([{ do: 'add-tag', value: 'x' }]);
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

  it('keeps updates in the project of their task, but takes what the server has as it is', () => {
    const on = (id: string, taskId: string, projectId: string) => ({ ...update, id, taskId, projectId });
    const db = { ...seed, updates: [on('with it', 'seed-t1', 'seed-tour'), on('not with it', 'seed-t1', 'somewhere else'), on('on another', 'seed-t2', 'seed-tour')] };
    const places = (state: DB) => state.updates.map((u) => u.projectId);
    const move: Changes = { put: [{ c: 'tasks', patch: true, d: { id: 'seed-t1', projectId: 'seed-inbox' } as WireRecord }], del: [] };
    const moved = applyChanges(db, move);
    expect(places(moved)).toEqual(['seed-inbox', 'somewhere else', 'seed-tour']);
    // Written on a screen that still showed the task where it was.
    const late: Changes = { put: [{ c: 'updates', d: on('late', 'seed-t1', 'seed-tour') }], del: [] };
    expect(places(applyChanges(moved, late)).at(-1)).toBe('seed-inbox');
    expect(places(applyStored(moved, late)).at(-1)).toBe('seed-tour');
    const renamed = applyChanges(db, { put: [{ c: 'tasks', patch: true, d: { id: 'seed-t1', title: 'Renamed' } as WireRecord }], del: [] });
    expect(renamed.updates).toBe(db.updates);
  });

  it('leaves out what only a newer version knows', () => {
    const newer = { put: [{ c: 'reactions', d: { id: seed.tasks[0].id, date: '2026-11-03' } }], del: [{ c: 'reactions', id: 'x' }] } as unknown as Changes;
    expect(applyStored(seed, newer)).toEqual(seed);
  });

  it('leaves out a kind of record it doesn’t know, which a newer version on another device may store', () => {
    const unknown = { put: [{ c: 'later', d: { id: seed.tasks[0].id, date: '2026-11-05' } }], del: [{ c: 'later', id: 'x' }] } as unknown as Changes;
    expect(applyChanges(seed, unknown)).toEqual(seed);
  });
});

describe('personal fields on shared records', () => {
  const [task] = seed.tasks;
  const [project] = seed.projects;

  it('are stored apart, so planning a task doesn’t touch the task others see', () => {
    const changes = toStore(seed, { put: [{ c: 'tasks', d: { ...task, plannedFor: '2026-11-05', updatedAt: 'later' } as Task }], del: [] });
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

  it('have a companion in what you kept in a review, which never touches the task', () => {
    const keep: Changes = { put: [{ c: 'kept', d: { id: task.id, keptOn: '2026-11-03' } as WireRecord }], del: [] };
    const changes = toStore(seed, keep);
    expect(changes).toEqual(keep);
    const kept = applyChanges(seed, changes);
    expect(kept.tasks).toBe(seed.tasks);
    expect([kept.kept, load(kept).kept]).toEqual([{ [task.id]: '2026-11-03' }, { [task.id]: '2026-11-03' }]);
    expect(applyChanges(kept, { put: [], del: [{ c: 'kept', id: task.id }] }).kept).toEqual({});
    expect(toStore(kept, keep).put).toEqual([]);
  });

  it('cover starred projects and folded groups', () => {
    const changes = toStore(seed, {
      put: [
        { c: 'projects', d: { ...project, favorite: true } as never },
        { c: 'groups', d: { ...seed.groups[0], collapsed: true, name: 'Renamed' } as never },
      ],
      del: [],
    });
    expect(changes.put).toEqual([
      { c: 'groups', patch: true, d: { id: seed.groups[0].id, name: 'Renamed', updatedAt: seed.groups[0].updatedAt } },
      { c: 'meta', patch: true, d: { id: 'prefs', favorites: [project.id], collapsed: [seed.groups[0].id] } },
    ]);
    const next = applyChanges(seed, changes);
    expect(next.settings).toMatchObject({ favorites: [project.id], collapsed: [seed.groups[0].id] });
    expect(next.projects[0].favorite).toBe(true);
    expect(next.groups[0]).toMatchObject({ collapsed: true, name: 'Renamed' });
    expect(recordOf(next, 'projects', project.id)).not.toHaveProperty('favorite');
  });
});

describe('what is stored of a change', () => {
  const [task, other] = seed.tasks;
  const edit = (db: DB, patch: Partial<Task>, id = task.id): Changes =>
    toStore(db, { put: [{ c: 'tasks', d: { ...db.tasks.find((t) => t.id === id)!, updatedAt: 'later', ...patch } as Task }], del: [] });

  it('is only the fields that differ', () => {
    expect(edit(seed, { title: 'New', tags: [...task.tags] }).put).toEqual([{ c: 'tasks', patch: true, d: { id: task.id, title: 'New', updatedAt: 'later' } }]);
    expect(edit(seed, {}).put).toEqual([]);
    const added = { ...task, id: 'new' };
    expect(toStore(seed, { put: [{ c: 'tasks', d: added }], del: [] }).put).toEqual([{ c: 'tasks', d: recordOf(applyChanges(seed, { put: [{ c: 'tasks', d: added }], del: [] }), 'tasks', 'new') }]);
  });

  it('is also the time of a task alone, when someone writes an update on it', () => {
    const touch = (db: DB, put: Put[], del: Changes['del'] = []) => toStore(db, { put: [{ c: 'tasks', d: { ...task, updatedAt: 'later' } as Task }, ...put], del }).put.filter((p) => p.c === 'tasks');
    const time = [{ c: 'tasks', patch: true, d: { id: task.id, updatedAt: 'later' } }];
    expect(touch(seed, [{ c: 'updates', d: update }])).toEqual(time);
    expect(touch({ ...seed, updates: [update] }, [], [{ c: 'updates', id: update.id }])).toEqual(time);
    expect(touch(seed, [{ c: 'updates', d: { ...update, taskId: other.id } as Update }])).toEqual([]);
  });

  it('leaves what others changed at the same time, whoever saves first', () => {
    const mine = edit(seed, { statusId: 'done', progress: 100 });
    const theirs = edit(seed, { notes: 'Found the cause', title: 'Better title' });
    for (const order of [[mine, theirs], [theirs, mine]]) {
      expect(order.reduce(applyChanges, seed).tasks[0]).toMatchObject({ statusId: 'done', progress: 100, notes: 'Found the cause', title: 'Better title' });
    }
  });

  it('doesn’t open up a project again that someone made private meanwhile', () => {
    const [project] = seed.projects;
    const renamed = toStore(seed, { put: [{ c: 'projects', d: { ...project, name: 'Renamed' } as Project }], del: [] });
    const madePrivate = applyChanges(seed, toStore(seed, { put: [{ c: 'projects', d: { ...project, members: ['ana'] } as Project }], del: [] }));
    expect(applyChanges(madePrivate, renamed).projects[0]).toMatchObject({ name: 'Renamed', members: ['ana'] });
  });

  it('doesn’t bring back what someone deleted meanwhile', () => {
    const without = applyChanges(seed, { put: [], del: [{ c: 'tasks', id: task.id }] });
    expect(applyChanges(without, edit(seed, { title: 'Too late' })).tasks.map((t) => t.id)).not.toContain(task.id);
  });

  it('joins what a person and an automation change on the same record', () => {
    const rule = { ...automationDefaults(), id: 'r', createdAt: '', updatedAt: '' } as Automation;
    const db = { ...seed, automations: [rule] };
    const put: Put[] = [{ c: 'automations', d: { ...rule, then: [{ do: 'add-tag', value: 'new name' }] } as Automation }, { c: 'automations', d: { ...rule, runs: 1 } as Automation }];
    expect(applyChanges(db, toStore(db, { put, del: [] })).automations[0]).toMatchObject({ then: [{ value: 'new name' }], runs: 1 });
  });

  it('gives the same when joined as when done one by one', () => {
    let state = 11;
    const random = (n: number) => (state = (state * 48271) % 2147483647) % n;
    const ids = [task.id, other.id, 'new1', 'new2'];
    const fields = ['title', 'notes', 'ownerId'] as const;
    const step = (): Changes => {
      const id = ids[random(ids.length)];
      const value = { [fields[random(3)]]: String(random(50)) };
      const { plannedFor: _, ...whole } = { ...task, id };
      const change = [
        { put: [{ c: 'tasks' as const, d: { ...whole, ...value } as WireRecord }], del: [] },
        { put: [{ c: 'tasks' as const, d: { id, ...value }, patch: true as const }], del: [] },
        { put: [], del: [{ c: 'tasks' as const, id }] },
        { put: [{ c: 'meta' as const, d: { id: 'prefs', weekStartsOn: random(2) } as WireRecord, patch: true as const }], del: [] },
      ];
      return change[[0, 1, 1, 1, 2, 3][random(6)]];
    };
    const content = (db: DB) => [[...db.tasks].sort((a, b) => (a.id < b.id ? -1 : 1)), db.settings];
    for (let round = 0; round < 300; round++) {
      const steps = Array.from({ length: 1 + random(7) }, step);
      expect(content(applyChanges(seed, combine(steps)))).toEqual(content(steps.reduce(applyChanges, seed)));
    }
  });

  it('works for groups and projects too', () => {
    const [group] = seed.groups;
    const changes = toStore(seed, { put: [{ c: 'groups', d: { ...group, color: 'red' } as Group }], del: [] });
    expect(changes.put[0]).toMatchObject({ c: 'groups', patch: true, d: { id: group.id, color: 'red' } });
  });
});
