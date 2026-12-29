import { describe, expect, it } from 'vitest';
import type { Automation, Changes, DB, Notice, Project, Subtask, Task, Update } from '../types';
import { type Context, describeAutomation, occursOn, runOnChanges, runOnDates, sentence } from './automations';
import { withEffects } from './effects';
import { automationDefaults, buildSeed, groupDefaults, projectDefaults, subtaskDefaults, taskDefaults } from './logic';
import { dueReminder, morningChanges, newDay } from './morning';
import { applyChanges, toCollections } from './wire';

const TODAY = '2026-11-03'; // a Tuesday
const NOW = '2026-11-03T10:00:00.000Z';
const stamps = { createdAt: '2026-10-01T10:00:00.000Z', updatedAt: '2026-10-01T10:00:00.000Z' };

let ids = 0;
const context = (extra: Partial<Context> = {}): Context => ({
  me: 'ana', myName: 'Ana', accounts: true, today: TODAY, now: NOW, newId: () => `new${++ids}`, ...extra,
});

function setup(rules: Partial<Automation>[] = [], tasks: Partial<Task>[] = [{ id: 't' }]): DB {
  const seed = buildSeed(TODAY);
  const settings = {
    ...seed.settings,
    people: [
      { id: 'p-ana', name: 'Ana', color: 'blue', account: 'ana' },
      { id: 'p-ben', name: 'Ben', color: 'red', account: 'ben' },
      { id: 'p-luis', name: 'Luis', color: 'green' },
    ],
  };
  return {
    ...seed,
    settings,
    projects: ['p', 'q'].map((id) => ({ ...projectDefaults(), ...stamps, id, name: id.toUpperCase() })),
    groups: [['g1', 'p'], ['g2', 'p'], ['h', 'q']].map(([id, projectId], order) => ({ ...groupDefaults(), ...stamps, id, projectId, name: id, order })),
    tasks: tasks.map((t) => ({ ...taskDefaults(settings), ...stamps, id: 't', projectId: 'p', groupId: 'g1', title: 'Fix it', ...t })),
    automations: rules.map((r, order) => ({ ...automationDefaults(), ...stamps, id: `rule${order}`, order, ...r })),
    plans: {},
  };
}

const step = (extra: Partial<Subtask> = {}): Subtask => ({ ...subtaskDefaults(), id: 's', title: 'S', ...extra });
const edit = (db: DB, patch: Partial<Task>, id = 't'): Changes => ({ put: [{ c: 'tasks', d: { ...db.tasks.find((t) => t.id === id)!, ...patch } }], del: [] });
const run = (db: DB, patch: Partial<Task>, extra?: Partial<Context>) => {
  const outcome = runOnChanges(db, edit(db, patch), context(extra));
  return { ...outcome, task: outcome.changes.put.find((p) => p.d.id === 't')?.d as Task, after: applyChanges(db, outcome.changes) };
};

describe('automations on a change', () => {
  it('move a task to another group when it is done', () => {
    const db = setup([{ projectId: 'p', when: { on: 'status', value: 'done' }, then: [{ do: 'group', value: 'g2' }] }]);
    const { task, ran, after } = run(db, { statusId: 'done' });
    expect(task).toMatchObject({ statusId: 'done', groupId: 'g2' });
    expect(ran.map((r) => r.id)).toEqual(['rule0']);
    expect(after.automations[0]).toMatchObject({ runs: 1, lastRunAt: NOW });
  });

  it('leave other changes, other projects and switched-off rules alone', () => {
    const then: Automation['then'] = [{ do: 'priority', value: 'high' }];
    const when: Automation['when'] = { on: 'status', value: 'stuck' };
    const db = setup([{ projectId: 'q', when, then }, { enabled: false, when, then }, { when: { on: 'status', value: 'done' }, then }]);
    const changes = edit(db, { statusId: 'stuck' });
    expect(runOnChanges(db, changes, context())).toEqual({ changes, ran: [], messages: [] });
    const other = setup([{ when, then }]);
    expect(run(other, { title: 'Renamed' }).ran).toEqual([]);
  });

  it('only run when their conditions are met', () => {
    const db = setup([
      { when: { on: 'status', value: null }, if: [{ field: 'owner', is: true, value: null }, { field: 'tag', is: false, value: 'skip' }], then: [{ do: 'owner', value: 'p-ben' }] },
    ]);
    expect(run(db, { statusId: 'working' }).task.ownerId).toBe('p-ben');
    expect(run(db, { statusId: 'working', tags: ['skip'] }).task.ownerId).toBeNull();
    expect(run(setup(db.automations, [{ id: 't', ownerId: 'p-ana' }]), { statusId: 'working' }).task.ownerId).toBe('p-ana');
  });

  it('keep status and progress consistent', () => {
    const db = setup([{ when: { on: 'tag', value: 'shipped' }, then: [{ do: 'status', value: 'done' }] }]);
    expect(run(db, { tags: ['shipped'] }).task).toMatchObject({ statusId: 'done', progress: 100, completedAt: NOW });
  });

  it('set each other off, but stop instead of going round in circles', () => {
    const db = setup([
      { when: { on: 'status', value: 'stuck' }, then: [{ do: 'priority', value: 'high' }] },
      { when: { on: 'priority', value: 'high' }, then: [{ do: 'add-tag', value: 'urgent' }, { do: 'status', value: 'working' }] },
      { when: { on: 'status', value: 'working' }, then: [{ do: 'status', value: 'stuck' }] },
    ]);
    const { task, ran } = run(db, { statusId: 'stuck' });
    expect(task).toMatchObject({ priorityId: 'high', tags: ['urgent'], statusId: 'stuck' });
    expect(ran).toHaveLength(3);
  });

  it('cover new tasks, owners, groups and finished subtasks', () => {
    const then: Automation['then'] = [{ do: 'due', days: 7 }, { do: 'subtasks', titles: ['Ask', 'Do'] }];
    const created = runOnChanges(setup([{ when: { on: 'created' }, then }], []), { put: [{ c: 'tasks', d: setup().tasks[0] }], del: [] }, context());
    expect(created.changes.put[0].d).toMatchObject({ dueDate: '2026-11-10', subtasks: [{ title: 'Ask', done: false, statusId: null, dueDate: null }, { title: 'Do' }] });

    const tag: Automation['then'] = [{ do: 'add-tag', value: 'x' }];
    expect(run(setup([{ when: { on: 'owner', value: 'p-ben' }, then: tag }]), { ownerId: 'p-ben' }).task.tags).toEqual(['x']);
    expect(run(setup([{ when: { on: 'owner', value: null }, then: tag }], [{ ownerId: 'p-ben' }]), { ownerId: null }).task.tags).toEqual([]);
    expect(run(setup([{ when: { on: 'group', value: 'g2' }, then: tag }]), { groupId: 'g2' }).task.tags).toEqual(['x']);
    const db = setup([{ when: { on: 'subtasks-done' }, then: tag }], [{ subtasks: [step()] }]);
    expect(run(db, { subtasks: [step({ statusId: 'working', dueDate: TODAY })] }).task.tags).toEqual([]);
    expect(run(db, { subtasks: [step({ done: true })] }).task.tags).toEqual(['x']);
  });

  it('ignore statuses and groups that no longer fit', () => {
    const db = setup([{ when: { on: 'created' }, then: [{ do: 'status', value: 'deleted' }, { do: 'group', value: 'h' }] }], []);
    const { changes } = runOnChanges(db, { put: [{ c: 'tasks', d: setup().tasks[0] }], del: [] }, context());
    expect(changes.put[0].d).toMatchObject({ statusId: 'todo', groupId: 'g1' });
  });

  it('create a follow-up task', () => {
    const create = { do: 'create' as const, title: 'Check {task}', groupId: 'g2', ownerId: 'p-ben', priorityId: null, dueInDays: 2 };
    const { after } = run(setup([{ when: { on: 'status', value: 'done' }, then: [create] }]), { statusId: 'done' });
    expect(after.tasks[1]).toMatchObject({ title: 'Check Fix it', projectId: 'p', groupId: 'g2', ownerId: 'p-ben', dueDate: '2026-11-05', statusId: 'todo' });
  });

  it('notify the owner or someone else, but not you about your own change', () => {
    const when: Automation['when'] = { on: 'status', value: 'stuck' };
    const db = setup([{ when, then: [{ do: 'notify', to: 'owner', text: '' }, { do: 'notify', to: 'p-ana', text: 'x' }, { do: 'notify', to: 'p-luis', text: 'x' }] }], [{ ownerId: 'p-ben' }]);
    expect(run(db, { statusId: 'stuck' }).messages.map((m) => [m.to, m.text])).toEqual([['ben', '“Fix it” is now Stuck']]);
  });
});

describe('automations on a date', () => {
  const due = (days: number, then: Automation['then'] = [{ do: 'priority', value: 'critical' }]) => ({ when: { on: 'due' as const, days }, then });
  const taskAfter = (db: DB, extra?: Partial<Context>) => applyChanges(db, runOnDates(db, context(extra))!.changes).tasks[0];

  it('run on, before or after the due date, on open tasks', () => {
    expect(taskAfter(setup([due(0)], [{ dueDate: TODAY }])).priorityId).toBe('critical');
    expect(taskAfter(setup([due(-2)], [{ dueDate: '2026-11-05' }])).priorityId).toBe('critical');
    expect(taskAfter(setup([due(1)], [{ dueDate: '2026-11-02' }])).priorityId).toBe('critical');
    expect(taskAfter(setup([due(0)], [{ dueDate: '2026-11-04' }])).priorityId).toBeNull();
    expect(taskAfter(setup([due(0)], [{ dueDate: TODAY, statusId: 'done' }])).priorityId).toBeNull();
  });

  it('run once a day, and catch up on days nobody opened the app', () => {
    const db = setup([{ ...due(0), checkedOn: '2026-10-30' }], [{ dueDate: '2026-11-01' }]);
    const outcome = runOnDates(db, context())!;
    const after = applyChanges(db, outcome.changes);
    expect(after.tasks[0].priorityId).toBe('critical');
    expect(after.automations[0]).toMatchObject({ checkedOn: TODAY, runs: 1 });
    expect(runOnDates(after, context())).toBeNull();
  });

  it('notice tasks that nothing happened on', () => {
    const db = setup([{ when: { on: 'idle', days: 14 }, then: [{ do: 'add-tag', value: 'forgotten' }] }], [{ updatedAt: '2026-10-20T12:00:00.000Z' }]);
    expect(taskAfter(db).tags).toEqual(['forgotten']);
  });

  it('begin the day after they were switched on', () => {
    const db = setup([{ ...due(0), since: '2026-11-04' }], [{ dueDate: TODAY }]);
    expect(taskAfter(db).priorityId).toBeNull();
    const tomorrow = setup([{ ...due(0), since: '2026-11-04' }], [{ dueDate: '2026-11-04' }]);
    expect(taskAfter(tomorrow, { today: '2026-11-04' }).priorityId).toBe('critical');
  });

  it('reach private projects too, although whoever runs them first may not see those', () => {
    const all = setup([due(0)], [{ dueDate: TODAY }, { id: 'secret', projectId: 'q', groupId: 'h', dueDate: TODAY }]);
    all.projects = all.projects.map((p) => (p.id === 'q' ? { ...p, members: ['ben'] } : p));
    // Ana's Daily gets there first. It doesn't have project Q.
    const anas = { ...all, projects: all.projects.filter((p) => p.id !== 'q'), tasks: all.tasks.filter((t) => t.id !== 'secret') };
    const first = runOnDates(anas, context())!;
    expect(first.changes.put.map((p) => p.c)).toEqual(['tasks', 'automations']);
    const after = applyChanges(all, first.changes);
    const second = runOnDates(after, context({ me: 'ben' }))!;
    expect(second.changes.put.map((p) => p.d.id)).toEqual(['secret', 'rule0', 'q']);
    const done = applyChanges(after, second.changes);
    expect(done.tasks.map((t) => t.priorityId)).toEqual(['critical', 'critical']);
    expect(runOnDates(done, context({ me: 'ben' }))).toBeNull();
    expect(done.automations[0].runs).toBe(2);
  });

  it('create scheduled tasks, one each even when two devices do it', () => {
    const create = { do: 'create' as const, title: 'Check backups {date}', groupId: null, ownerId: null, priorityId: null, dueInDays: 0 };
    const db = setup([{ projectId: 'p', when: { on: 'schedule', every: 'week', day: 1 }, then: [create], checkedOn: '2026-10-25' }], []);
    const once = applyChanges(db, runOnDates(db, context())!.changes);
    const twice = applyChanges(once, runOnDates(db, context())!.changes);
    expect(twice.tasks.map((t) => [t.title, t.dueDate, t.groupId])).toEqual([
      ['Check backups Oct 26', '2026-10-26', 'g1'],
      ['Check backups Nov 2', '2026-11-02', 'g1'],
    ]);
  });

  it('rest while their project is archived, and don’t make up for that time later', () => {
    const create = { do: 'create' as const, title: 'Check backups', groupId: null, ownerId: null, priorityId: null, dueInDays: 0 };
    const db = setup([{ projectId: 'p', when: { on: 'schedule', every: 'day', day: 1 }, then: [create, { do: 'notify', to: 'p-ben', text: 'Check them' }], checkedOn: '2026-10-30' }], []);
    const status = (from: DB, value: Project['status']): DB => ({ ...from, projects: from.projects.map((p) => (p.id === 'p' ? { ...p, status: value } : p)) });
    const archived = status(db, 'archived');
    const outcome = runOnDates(archived, context())!;
    expect([outcome.ran, outcome.messages, outcome.changes.put.map((p) => p.c)]).toEqual([[], [], ['automations']]);
    const back = status(applyChanges(archived, outcome.changes), 'active');
    expect(runOnDates(back, context())).toBeNull();
    expect(applyChanges(back, runOnDates(back, context({ today: '2026-11-04' }))!.changes).tasks.map((t) => t.dueDate)).toEqual(['2026-11-04']);
  });

  it('know their days', () => {
    const at = (every: 'day' | 'weekday' | 'week' | 'month', day: number, date: string) => occursOn({ on: 'schedule', every, day }, date);
    expect([at('weekday', 0, '2026-11-07'), at('weekday', 0, TODAY)]).toEqual([false, true]);
    expect([at('week', 2, TODAY), at('week', 3, TODAY)]).toEqual([true, false]);
    expect([at('month', 31, '2026-11-30'), at('month', 31, '2026-10-30'), at('month', 3, TODAY)]).toEqual([true, false, true]);
  });
});

describe('a new day', () => {
  it('lets date-based automations set off others, and reminds you of what is due', () => {
    const db = setup(
      [
        { when: { on: 'due', days: 0 }, then: [{ do: 'status', value: 'stuck' }] },
        { when: { on: 'status', value: 'stuck' }, then: [{ do: 'notify', to: 'owner', text: '' }] },
      ],
      [{ dueDate: TODAY, ownerId: 'p-ben' }, { id: 'mine', dueDate: TODAY, ownerId: 'p-ana', title: 'My task' }],
    );
    const changes = newDay(db, context())!;
    expect(changes.notify!.map((n) => [n.to, n.d.text])).toEqual([['ben', '“Fix it” is now Stuck']]);
    const inbox = changes.put.filter((p) => p.c === 'inbox').map((p) => (p.d as Notice).text);
    expect(inbox).toEqual(['“My task” is due today']);
    expect(newDay(applyChanges(db, changes), context())).toBeNull();
  });

  it('sums up several due tasks, and only counts your own', () => {
    const tasks = [
      { id: 'a', dueDate: TODAY, ownerId: 'p-ana' },
      { id: 'b', dueDate: TODAY },
      { id: 'c', dueDate: '2026-11-02' },
      { id: 'd', dueDate: TODAY, ownerId: 'p-ben' },
      { id: 'e', dueDate: '2026-10-01' },
    ];
    expect(dueReminder(setup([], tasks), context())!.text).toBe('2 tasks are due today, 1 task was due yesterday');
    expect(dueReminder(setup([], tasks), context({ me: 'someone new' }))).toBeNull();
    expect(dueReminder(setup([], [{ dueDate: '2026-10-01' }]), context())).toBeNull();
  });

  it('counts subtasks with a date of their own, until they or their task are done', () => {
    const remind = (...tasks: Partial<Task>[]) => dueReminder(setup([], tasks.map((t, i) => ({ id: `t${i}`, ...t }))), context());
    const due = step({ title: 'Call them', dueDate: TODAY });
    expect(remind({ dueDate: '2026-12-01', subtasks: [due] })).toMatchObject({ text: '“Call them” in “Fix it” is due today', taskId: 't0' });
    expect(remind({ subtasks: [step({ dueDate: '2026-11-02' })] })!.text).toBe('“S” in “Fix it” was due yesterday');
    expect(remind({ dueDate: TODAY, subtasks: [due] })).toMatchObject({ text: '1 task and 1 subtask are due today', taskId: null });
    expect(remind({ subtasks: [due, { ...due, id: 's2' }] }, { dueDate: '2026-11-02' })!.text).toBe('2 subtasks are due today, 1 task was due yesterday');
    expect(remind({ subtasks: [{ ...due, done: true }] })).toBeNull();
    expect(remind({ statusId: 'done', subtasks: [due] })).toBeNull();
    expect(remind({ ownerId: 'p-ben', subtasks: [due] })).toBeNull();
  });

  it('works from stored records, for the server’s daily job', () => {
    const db = setup([{ when: { on: 'due', days: 0 }, then: [{ do: 'notify', to: 'owner', text: '' }] }], [{ dueDate: TODAY, ownerId: 'p-ana' }]);
    const stored = JSON.parse(JSON.stringify(toCollections(db)));
    const changes = morningChanges(stored, { me: 'ana', now: new Date(2026, 10, 3, 6) })!;
    expect(changes.put.map((p) => p.c).sort()).toEqual(['automations', 'inbox', 'inbox']);
    // Only what changed, so nothing that people edit at the same moment is overwritten.
    expect(changes.put.find((p) => p.c === 'automations')).toMatchObject({ patch: true, d: { id: 'rule0', checkedOn: TODAY, runs: 1 } });
    expect(changes.notify ?? []).toEqual([]);
  });
});

describe('what a change brings along', () => {
  it('creates the next occurrence of a repeating task', () => {
    const files = [{ id: 'f', name: 'August.pdf', size: 1, by: null, addedAt: NOW }];
    const db = setup([], [{ dueDate: '2026-08-31', startDate: '2026-08-29', files, repeat: { every: 1, unit: 'month', day: 31 }, subtasks: [step({ done: true, statusId: 'done', dueDate: '2026-08-30' })] }]);
    const { changes, next } = withEffects(db, edit(db, { statusId: 'done', completedAt: NOW }), context());
    const after = applyChanges(db, changes);
    expect(next).toHaveLength(1);
    expect(after.tasks[0]).toMatchObject({ statusId: 'done', repeat: null, files });
    expect(after.tasks[1].files).toEqual([]); // They stay with the one that was done.
    expect(after.tasks[1]).toMatchObject({ statusId: 'todo', dueDate: '2026-11-30', startDate: '2026-11-28', subtasks: [step({ dueDate: '2026-11-29' })], repeat: { day: 31 } });
  });

  it('moves the dates of subtasks along to the next occurrence, but never into the past', () => {
    const next = (dueDate: string | null, subtaskDue: string) => {
      const db = setup([], [{ dueDate, repeat: { every: 1, unit: 'week' }, subtasks: [step({ dueDate: subtaskDue })] }]);
      return withEffects(db, edit(db, { statusId: 'done' }), context()).next[0];
    };
    expect(next('2026-11-06', '2026-11-04')).toMatchObject({ dueDate: '2026-11-13', subtasks: [{ dueDate: '2026-11-11' }] });
    // Finished late: the next one is due tomorrow, and its first step was for last week.
    expect(next('2026-10-28', '2026-10-20')).toMatchObject({ dueDate: '2026-11-04', subtasks: [{ dueDate: TODAY }] });
    // Without a due date there is nothing to measure from.
    expect(next(null, '2026-11-02')).toMatchObject({ dueDate: '2026-11-10', subtasks: [{ dueDate: null }] });
  });

  it('tells people about tasks they are given and changes to theirs, summing up many', () => {
    const db = setup([], [{ ownerId: 'p-ben' }, ...['a', 'b', 'c', 'd'].map((id) => ({ id }))]);
    const one = withEffects(db, edit(db, { statusId: 'stuck' }), context()).changes.notify!;
    expect(one.map((n) => [n.to, n.d.kind, n.d.text])).toEqual([['ben', 'status', 'Ana changed “Fix it” to Stuck']]);
    const many: Changes = { put: ['a', 'b', 'c', 'd'].flatMap((id) => edit(db, { ownerId: 'p-ben' }, id).put), del: [] };
    expect(withEffects(db, many, context()).changes.notify!.map((n) => n.d.text)).toEqual(['Ana assigned you 4 tasks']);
    expect(withEffects(db, many, context({ me: 'ben' })).changes.notify ?? []).toEqual([]);
    expect(withEffects(db, many, context({ accounts: false })).changes.notify).toBeUndefined();
  });

  it('shortens long names in what it tells people, because the server refuses a notification that is too long', () => {
    const db = setup([], [{ title: 'word '.repeat(500) }]);
    const given = withEffects(db, edit(db, { ownerId: 'p-ben' }), context()).changes.notify!;
    expect(given[0].d.text).toBe(`Ana assigned you “${'word '.repeat(40).trim()}…”`);
    const mine = withEffects(applyChanges(db, edit(db, { ownerId: 'p-ben' })), edit(db, { ownerId: 'p-ben', statusId: 'stuck' }), context()).changes.notify!;
    expect(mine[0].d.text).toMatch(/^Ana changed “word .*…” to Stuck$/);
    const shared: Changes = { put: [{ c: 'projects', d: { ...db.projects[0], name: 'x'.repeat(3000), members: ['ana', 'ben'] } as Project }], del: [] };
    const hidden = applyChanges(db, { put: [{ c: 'projects', d: { ...db.projects[0], members: ['ana'] } as Project }], del: [] });
    expect(withEffects(hidden, shared, context()).changes.notify![0].d.text.length).toBeLessThan(200);
  });

  it('tells people what others write on their tasks, and whoever is mentioned', () => {
    const db = setup([], [{ ownerId: 'p-ben' }]);
    const update: Update = { ...stamps, id: 'u', taskId: 't', projectId: 'p', by: 'ana', text: 'Called  them.\nThey agree.' };
    const heard = (from: DB, d: Update, extra?: Partial<Context>) => withEffects(from, { put: [{ c: 'updates', d }], del: [] }, context(extra)).changes.notify?.map((n) => [n.to, n.d.id, n.d.kind, n.d.text]) ?? [];
    expect(heard(db, update)).toEqual([['ben', 'u', 'update', 'Ana wrote on “Fix it”: Called them. They agree.']]);
    expect(heard(db, { ...update, text: '@Ben and @Luis' })).toEqual([['ben', 'u', 'update', 'Ana mentioned you on “Fix it”: @Ben and @Luis']]);
    expect(heard(db, update, { me: 'ben' })).toEqual([]);
    expect(heard(db, update, { accounts: false })).toEqual([]);
    expect(heard({ ...db, tasks: [] }, update)).toEqual([]);
    // An edit is no news, except for someone who wasn't mentioned before.
    const written = { ...db, updates: [update] };
    expect(heard(written, { ...update, text: 'Called them. They agreed.' })).toEqual([]);
    expect(heard(written, { ...update, text: '@ben: called them.' }).map(([to]) => to)).toEqual(['ben']);
    const long = withEffects(db, { put: [{ c: 'updates', d: { ...update, text: 'word '.repeat(100) } as Update }], del: [] }, context()).changes.notify![0].d.text;
    expect(long).toBe(`Ana wrote on “Fix it”: ${'word '.repeat(24).trim()}…`);
  });

  it('deletes updates with their task, and tells nobody when they move along with it', () => {
    const db = { ...setup([], [{ ownerId: 'p-ben' }, { id: 't2' }]), updates: ['t', 't2'].map((taskId) => ({ ...stamps, id: `on ${taskId}`, taskId, projectId: 'p', by: 'ana', text: '@ben' })) };
    const moved = withEffects(db, edit(db, { projectId: 'q', groupId: 'h' }), context()).changes;
    expect(moved.notify).toBeUndefined();
    expect(applyChanges(db, moved).updates.map((u) => u.projectId)).toEqual(['q', 'p']);
    const deletion: Changes = { put: [], del: [{ c: 'tasks', id: 't' }] };
    expect(withEffects(db, deletion, context()).changes.del).toEqual([{ c: 'tasks', id: 't' }, { c: 'updates', id: 'on t' }]);
  });

  it('tells people a project was shared with them', () => {
    const db = setup();
    const share = (members: string[] | null): Changes => ({ put: [{ c: 'projects', d: { ...db.projects[0], members } as Project }], del: [] });
    const hidden = applyChanges(db, share(['ana']));
    const texts = withEffects(hidden, share(['ana', 'ben']), context()).changes.notify!.map((n) => [n.to, n.d.text]);
    expect(texts).toEqual([['ben', 'Ana shared the project “P” with you']]);
  });
});

describe('automations in words', () => {
  const say = (rule: Partial<Automation>) => sentence(describeAutomation({ ...automationDefaults(), ...rule }, setup()));

  it('read as a sentence', () => {
    expect(say({ when: { on: 'status', value: 'done' }, then: [{ do: 'group', value: 'g2' }] })).toBe('When the status becomes “Done”, move it to “g2”');
    expect(
      say({
        when: { on: 'due', days: -2 },
        if: [{ field: 'owner', is: true, value: null }, { field: 'tag', is: false, value: 'x' }],
        then: [{ do: 'owner', value: 'p-ben' }, { do: 'notify', to: 'owner', text: '' }],
      }),
    ).toBe('2 days before a due date, if the owner is not set and it doesn’t have #x, assign it to Ben and notify its owner');
    expect(say({ when: { on: 'schedule', every: 'month', day: 22 }, then: [{ do: 'create', title: 'Report', groupId: null, ownerId: null, priorityId: null, dueInDays: null }] })).toBe(
      'On the 22nd of every month, create the task “Report”',
    );
  });

  it('say when something they use was deleted', () => {
    const description = describeAutomation({ ...automationDefaults(), when: { on: 'status', value: 'gone' }, then: [{ do: 'owner', value: 'p-ben' }] }, setup());
    expect(description).toMatchObject({ broken: true, when: 'When the status becomes (deleted)' });
  });
});
