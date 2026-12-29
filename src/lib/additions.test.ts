import { describe, expect, it } from 'vitest';
import type { Automation, DB, Group, Project, Settings, Task, Update } from '../types';
import { type Adder, additions, describeAdding, describeLeftOut } from './additions';
import { activityDefaults, automationDefaults, buildSeed, groupDefaults, projectDefaults, subtaskDefaults, taskDefaults } from './logic';
import { applyChanges, toStore } from './wire';

const TODAY = '2026-11-03';
const stamps = { createdAt: '2026-10-01T10:00:00.000Z', updatedAt: '2026-10-01T10:00:00.000Z' };
const carlos = { id: 'owner', name: 'Carlos Duarte' };
const adder: Adder = { user: carlos, accounts: [carlos, { id: 'priya', name: 'Priya' }], today: TODAY };
const alone: Adder = { ...adder, accounts: null };

const project = (id: string, extra: Partial<Project> = {}): Project => ({ ...projectDefaults(), ...stamps, id, name: id, ...extra });
const group = (id: string, projectId: string, extra: Partial<Group> = {}): Group => ({ ...groupDefaults(), ...stamps, id, projectId, name: id, ...extra });
const task = (id: string, projectId: string, groupId: string, extra: Partial<Task> = {}): Task => ({ ...taskDefaults(buildSeed(TODAY).settings), ...stamps, id, title: id, projectId, groupId, ...extra });
const update = (id: string, taskId: string, extra: Partial<Update> = {}): Update => ({ ...stamps, id, taskId, projectId: 'home', by: null, text: id, ...extra });
const rule = (id: string, extra: Partial<Automation>): Automation => ({ ...automationDefaults(), ...stamps, id, ...extra });

/** What is online: Carlos' own Inbox and tour, and a project that Priya works in too. */
function online(): DB {
  const seed = buildSeed(TODAY, { ...carlos, login: 'c@example.com', role: 'admin' });
  return {
    ...seed,
    projects: [...seed.projects, project('team', { order: 7 })],
    groups: [...seed.groups, group('team-g', 'team')],
    tasks: [...seed.tasks, task('team-t', 'team', 'team-g')],
    routineChecks: { [TODAY]: ['seed-r2'] },
    dayNotes: { [TODAY]: 'Written online' },
  };
}

/** What is on Carlos' own computer: the same start, and a project of his own. */
function atHome(): DB {
  const seed = buildSeed(TODAY);
  return {
    ...seed,
    settings: {
      ...seed.settings,
      statuses: [{ id: 'todo', name: 'Not started', color: 'gray', kind: 'todo' }, { id: 'stuck', name: 'Waiting', color: 'red', kind: 'active' }, { id: 'unused', name: 'Unused', color: 'red', kind: 'todo' }, { id: 'done', name: 'done ', color: 'good', kind: 'done' }],
      people: [{ id: 'carlos', name: 'Carlos', color: 'blue' }, { id: 'luis', name: 'Luis', color: 'red' }, { id: 'priya', name: 'priya', color: 'green' }, { id: 'nobody', name: 'Not needed', color: 'gray' }],
      views: [{ id: 'v', name: 'Luis waits', query: 'status=stuck&owner=luis&owner=none&project=home&sort=title' }],
    },
    projects: [...seed.projects, project('home', { order: 2, favorite: true, color: 'red' })],
    groups: [...seed.groups, group('g1', 'home'), group('g2', 'home', { order: 1, collapsed: true })],
    tasks: [
      ...seed.tasks,
      task('a', 'home', 'g1', { statusId: 'stuck', priorityId: 'high', ownerId: 'carlos', plannedFor: TODAY, notes: 'Text' }),
      task('b', 'home', 'g2', { ownerId: 'luis', subtasks: [{ ...subtaskDefaults(), id: 's', title: 'S', statusId: 'stuck', dueDate: TODAY }] }),
      task('c', 'home', 'g2', { statusId: 'done', ownerId: 'priya', progress: 100, completedAt: stamps.updatedAt, order: 1 }),
      task('i', 'seed-inbox', 'seed-inbox-tasks'),
    ],
    updates: [update('on a', 'a'), update('on i', 'i', { projectId: 'seed-inbox' }), update('on the tour', 'seed-t1', { projectId: 'seed-tour' }), update('lost', 'deleted task')],
    kept: { b: '2026-11-01', 'seed-t1': '2026-11-01' },
    activities: [{ ...activityDefaults(), ...stamps, id: 'time', date: TODAY, title: 'Worked', projectId: 'home', taskId: 'a' }],
    routineChecks: { [TODAY]: ['seed-r1'] },
    dayNotes: { [TODAY]: 'Written at home', '2026-11-02': 'The day before' },
  };
}

const add = (here: DB, file: DB, who = adder) => {
  const adding = additions(here, file, who);
  return { ...adding, after: applyChanges(here, toStore(here, adding.changes)) };
};
const named = <T extends { name: string }>(list: T[], name: string) => list.find((x) => x.name === name)!;
const titled = (db: DB, title: string) => db.tasks.find((t) => t.title === title)!;
const nameOf = (list: Settings['people'], id: string | null) => list.find((l) => l.id === id)?.name;

describe('adding a file', () => {
  const here = online();
  const { after, added, known, labels, changes } = add(here, atHome());
  const home = named(after.projects, 'home');

  it('brings everything that isn’t here, in projects only you see', () => {
    expect(added).toEqual({ projects: 1, tasks: 4, updates: 3, activities: 1, routines: 0, notes: 2, automations: 0, views: 1 });
    expect(known).toEqual({ projects: 2, tasks: 8 });
    expect(home).toMatchObject({ members: ['owner'], color: 'red', order: 8, createdAt: stamps.createdAt });
    expect(after.groups.filter((g) => g.projectId === home.id).map((g) => [g.name, g.order])).toEqual([['g1', 0], ['g2', 1]]);
    expect(['a', 'b', 'c'].map((t) => after.groups.find((g) => g.id === titled(after, t).groupId)!.name)).toEqual(['g1', 'g2', 'g2']);
    expect(titled(after, 'c')).toMatchObject({ projectId: home.id, progress: 100, completedAt: stamps.updatedAt, order: 1 });
    expect(after.settings.favorites).toEqual([home.id]);
    expect(after.settings.collapsed).toEqual([titled(after, 'b').groupId]);
  });

  it('leaves everything as it is that was here', () => {
    expect(changes.del).toEqual([]);
    for (const list of ['projects', 'groups', 'tasks', 'automations', 'routines'] as const) {
      const [now, before]: unknown[][] = [after[list], here[list]];
      expect(now).toEqual(expect.arrayContaining(before));
    }
    const before = new Set([...here.projects, ...here.groups, ...here.tasks].map((r) => r.id));
    expect(changes.put.filter((p) => before.has(p.d.id))).toEqual([]);
    expect(after.dayNotes).toEqual({ [TODAY]: 'Written online\n\nWritten at home', '2026-11-02': 'The day before' });
  });

  it('puts your Inbox tasks in your Inbox, and links what belongs together', () => {
    expect(titled(after, 'i')).toMatchObject({ projectId: 'seed-inbox', groupId: 'seed-inbox-tasks' });
    expect(after.activities[0]).toMatchObject({ projectId: home.id, taskId: titled(after, 'a').id });
    expect(after.plans[titled(after, 'a').id]).toBe(TODAY);
    expect(after.kept).toEqual({ [titled(after, 'b').id]: '2026-11-01' }); // Nothing about a task that was here.
    expect(after.routineChecks[TODAY]).toEqual(['seed-r2', 'seed-r1']);
    const query = new URLSearchParams(after.settings.views[0].query);
    expect([query.getAll('owner'), query.get('project'), query.get('sort')]).toEqual([[titled(after, 'b').ownerId, 'none'], home.id, 'title']);
    expect(query.get('status')).toBe(titled(after, 'a').statusId);
  });

  it('brings updates, also those on tasks that are here already, as written by you back then', () => {
    const on = (u: Update) => after.tasks.find((t) => t.id === u.taskId)!;
    expect(after.updates.map((u) => [u.text, on(u).title, u.by, u.createdAt])).toEqual([
      ['on a', 'a', 'owner', stamps.createdAt], ['on i', 'i', 'owner', stamps.createdAt], ['on the tour', 'Click a status to change it', 'owner', stamps.createdAt],
    ]);
    expect(after.updates.every((u) => u.projectId === on(u).projectId)).toBe(true);
    expect(after.updates[2]).toMatchObject({ taskId: 'seed-t1', projectId: 'seed-tour' });
  });

  it('goes by the names of statuses and people, and adds only those it needs', () => {
    const { statuses, people } = after.settings;
    expect(labels).toEqual(['Waiting', 'Luis', 'priya']);
    expect(statuses.map((s) => s.name)).toEqual(['Not started', 'Working on it', 'Stuck', 'Waiting', 'Done']);
    expect([titled(after, 'a').statusId, titled(after, 'b').subtasks[0].statusId].map((id) => nameOf(statuses, id))).toEqual(['Waiting', 'Waiting']);
    expect(titled(after, 'c').statusId).toBe('done');
    // "Carlos" is who signs in here as Carlos Duarte, and Priya has an account too.
    expect(people.map((p) => [p.name, p.account ?? null])).toEqual([['Carlos Duarte', 'owner'], ['Luis', null], ['priya', 'priya']]);
    expect(['a', 'b', 'c'].map((t) => nameOf(people, titled(after, t).ownerId))).toEqual(['Carlos Duarte', 'Luis', 'priya']);
  });

  it('adds nothing the second time, whatever happened to it here since', () => {
    expect(add(after, atHome()).changes.put).toEqual([]);
    const edited = { ...after, tasks: after.tasks.map((t) => (t.title === 'a' ? { ...t, title: 'Renamed here', projectId: 'team', groupId: 'team-g' } : t)) };
    expect(add(edited, atHome()).changes.put).toEqual([]);
  });

  it('never adds to a project that others see', () => {
    const shared = { ...after, projects: after.projects.map((p) => (p.name === 'home' ? { ...p, members: null } : p)) };
    const more = atHome();
    more.tasks.push(task('d', 'home', 'g1'));
    more.updates.push(update('more on a', 'a'), update('on d', 'd'));
    const next = add(shared, more);
    expect([next.added.projects, next.added.tasks, next.added.updates, next.updatesLeftOut]).toEqual([1, 1, 1, 1]);
    expect(describeAdding(next, true)).toMatch(/ 1 update is left out, because other people see its task\.$/);
    const copy = named(next.after.projects, 'home (imported)');
    expect(next.after.updates.at(-1)).toMatchObject({ text: 'on d', taskId: titled(next.after, 'd').id, projectId: copy.id });
    expect([copy.members, titled(next.after, 'd').projectId]).toEqual([['owner'], copy.id]);
    expect(next.after.groups).toEqual(expect.arrayContaining(shared.groups));
    // Even when that one is shared as well.
    more.tasks.push(task('e', 'home', 'g1'));
    const both = { ...next.after, projects: next.after.projects.map((p) => ({ ...p, members: p.id === copy.id ? ['owner', 'priya'] : p.members })) };
    const last = add(both, more).after;
    expect(last.projects.find((p) => p.id === titled(last, 'e').projectId)!.members).toEqual(['owner']);
  });
});

describe('an Inbox that others can see', () => {
  it('gets nothing from a file', () => {
    // As it was for the first person before Inboxes were private, when others had joined already.
    const here: DB = { ...buildSeed(TODAY), settings: online().settings };
    const { after } = add(here, atHome());
    const inbox = after.projects.find((p) => p.id === titled(after, 'i').projectId)!;
    expect([inbox.name, inbox.members]).toEqual(['Inbox (imported)', ['owner']]);
  });
});

describe('a file with surprises', () => {
  it('doesn’t take over what has the same id here', () => {
    const file = atHome();
    file.projects.push(project('team', { name: 'Taken over', members: ['someone else'] }));
    file.groups.push(group('team-g', 'team', { name: 'Taken over' }));
    file.tasks.push(task('team-t', 'team', 'team-g', { title: 'Taken over' }), task('t2', 'team', 'team-g'));
    const here = online();
    const { after } = add(here, file);
    expect(after.projects).toEqual(expect.arrayContaining(here.projects));
    expect(after.tasks.some((t) => t.title === 'Taken over')).toBe(false);
    expect(after.projects.find((p) => p.id === titled(after, 't2').projectId)).toMatchObject({ name: 'Taken over (imported)', members: ['owner'] });
  });

  it('keeps starter tasks and projects that were made into something else', () => {
    const file = atHome();
    file.projects = file.projects.map((p) => (p.id === 'seed-tour' ? { ...p, name: 'Moving house' } : p));
    file.tasks = file.tasks.map((t) => (t.id === 'seed-t2' ? { ...t, title: 'Pack the books' } : t));
    const { after } = add(online(), file);
    expect(named(after.projects, 'Getting started').id).toBe('seed-tour');
    expect(titled(after, 'Pack the books').projectId).toBe(named(after.projects, 'Moving house').id);
  });

  it('doesn’t take the first person of another Daily for you', () => {
    const file = atHome();
    file.settings.people = [{ id: 'luis', name: 'Jorge', color: 'red', account: 'owner' }];
    file.updates = [update('on b', 'b', { by: 'owner' })];
    const { after } = add(online(), file);
    expect(after.updates).toMatchObject([{ by: null, text: 'Jorge: on b' }]);
    expect(after.settings.people.map((p) => [p.name, p.account ?? null])).toEqual([['Carlos Duarte', 'owner'], ['Jorge', null]]);
    expect(nameOf(after.settings.people, titled(after, 'b').ownerId)).toBe('Jorge');
  });

  it('goes by names for who wrote an update too, and keeps the name of someone who has no account here', () => {
    const file = atHome();
    file.settings.people = [['Carlos', 'x1'], ['PRIYA', 'x2'], ['Jorge', 'x3']].map(([name, account]) => ({ id: name, name, color: 'red', account }));
    file.updates = [update('mine', 'a', { by: 'x1' }), update('hers', 'a', { by: 'x2' }), update('his', 'a', { by: 'x3' }), update('whose?', 'a', { by: 'x4' })];
    const who = (here: DB, adding?: Adder) => add(here, file, adding).after.updates.map((u) => [u.by, u.text]);
    expect(who(online())).toEqual([['owner', 'mine'], ['priya', 'hers'], [null, 'Jorge: his'], [null, 'whose?']]);
    expect(who(buildSeed(TODAY), alone)).toEqual([[null, 'Carlos: mine'], [null, 'PRIYA: hers'], [null, 'Jorge: his'], [null, 'whose?']]);
  });

  it('finds a place for tasks whose group or project is gone', () => {
    const file = atHome();
    file.projects.push(project('bare'));
    file.tasks.push(task('no group', 'home', 'gone'), task('no project', 'gone', 'gone'), task('no groups', 'bare', 'gone'));
    const { after } = add(online(), file);
    const placeOf = (title: string) => {
      const g = after.groups.find((x) => x.id === titled(after, title).groupId)!;
      return [after.projects.find((p) => p.id === g.projectId)!.name, g.name, g.projectId === titled(after, title).projectId];
    };
    expect([placeOf('no group'), placeOf('no project'), placeOf('no groups')]).toEqual([['home', 'g1', true], ['Inbox', 'Tasks', true], ['bare', 'Tasks', true]]);
    // Also when the file has no Inbox itself.
    const lost = { ...atHome(), projects: [], groups: [], tasks: [task('lost', 'gone', 'gone')] };
    expect(titled(add(online(), lost).after, 'lost')).toMatchObject({ projectId: 'seed-inbox', groupId: 'seed-inbox-tasks' });
    const withoutInbox = { ...online(), projects: [], groups: [] };
    expect(add(withoutInbox, lost).after.projects.map((p) => [p.name, p.members])).toEqual([['Inbox', ['owner']]]);
  });

  it('puts tasks behind those that are in the Inbox already', () => {
    const here = online();
    here.tasks.push(task('first', 'seed-inbox', 'seed-inbox-tasks', { order: 4 }));
    expect(titled(add(here, atHome()).after, 'i').order).toBe(5);
  });
});

describe('automations in a file', () => {
  const file = atHome();
  file.automations = [
    rule('r1', {
      projectId: 'home', when: { on: 'status', value: 'stuck' }, if: [{ field: 'owner', is: false, value: 'carlos' }, { field: 'tag', is: true, value: 'x' }], runs: 9,
      then: [{ do: 'group', value: 'g2' }, { do: 'notify', to: 'luis', text: '' }, { do: 'notify', to: 'owner', text: '' }, { do: 'add-tag', value: 'y' }, { do: 'create', title: 'N', groupId: 'g1', ownerId: 'luis', priorityId: 'high', dueInDays: 1 }],
    }),
    rule('r2', { projectId: 'home', when: { on: 'due', days: 0 }, then: [{ do: 'priority', value: null }], checkedOn: '2026-10-01', order: 1 }),
    rule('all', { when: { on: 'created' }, then: [{ do: 'add-tag', value: 'z' }], order: 2 }),
    rule('lost', { projectId: 'deleted', when: { on: 'created' }, then: [{ do: 'add-tag', value: 'z' }] }),
  ];

  it('work on what the file brings, and never on what others have', () => {
    const { after, leftOut, added } = add(online(), file);
    expect([added.automations, leftOut]).toEqual([2, 1]);
    const [one, two] = after.automations;
    const { people, statuses } = after.settings;
    const [luis, waiting] = [named(people, 'Luis').id, named(statuses, 'Waiting').id];
    const groupOf = (name: string) => named(after.groups, name).id;
    expect(one).toMatchObject({ projectId: named(after.projects, 'home').id, when: { on: 'status', value: waiting }, runs: 0 });
    expect(one.if).toEqual([{ field: 'owner', is: false, value: named(people, 'Carlos Duarte').id }, { field: 'tag', is: true, value: 'x' }]);
    expect(one.then).toEqual([
      { do: 'group', value: groupOf('g2') }, { do: 'notify', to: luis, text: '' }, { do: 'notify', to: 'owner', text: '' }, { do: 'add-tag', value: 'y' },
      { do: 'create', title: 'N', groupId: groupOf('g1'), ownerId: luis, priorityId: 'high', dueInDays: 1 },
    ]);
    // Otherwise it would go through all the tasks it brings at once.
    expect(two).toMatchObject({ since: '2026-11-04', checkedOn: TODAY });
    expect(add(after, file).changes.put).toEqual([]);
  });

  it('aren’t added to a project that others see', () => {
    const shared = { ...atHome(), projects: [project('team')], groups: [], tasks: [], automations: [rule('new', { projectId: 'team', then: [{ do: 'add-tag', value: 'z' }] })] };
    const { after, leftOut } = add(online(), shared);
    expect([after.automations, after.projects.length, leftOut]).toEqual([[], 3, 1]);
  });

  it('are mentioned when there is nothing else in the file that could be added', () => {
    const only = { ...atHome(), projects: [project('team')], groups: [group('team-g', 'team')], tasks: [task('team-t', 'team', 'team-g')], updates: ['one', 'two'].map((id) => update(id, 'team-t')), automations: [rule('all', { when: { on: 'created' } })], activities: [], routines: [], routineChecks: {}, dayNotes: {}, settings: { ...atHome().settings, views: [] } };
    const adding = additions(online(), only, adder);
    expect([adding.changes.put, describeLeftOut(adding)]).toEqual([
      [], '1 automation is left out, because it would also work on other people’s projects. 2 updates are left out, because other people see their tasks.',
    ]);
    expect(describeLeftOut(additions(online(), { ...only, updates: [], automations: [] }, adder))).toBe('');
  });

  it('all come along when nobody else is there', () => {
    const { after, leftOut } = add(buildSeed(TODAY), file, alone);
    expect([after.automations.map((a) => a.projectId === null), leftOut]).toEqual([[false, false, true], 0]);
    expect(named(after.projects, 'home').members).toBeNull();
  });
});

describe('the question before adding a file', () => {
  it('says what is new, what stays, who sees it, and what everyone gets to see', () => {
    const file = atHome();
    file.automations = [rule('all', {})];
    expect(describeAdding(additions(online(), file, adder), true)).toBe(
      'This adds 1 project, 4 tasks, 3 updates on tasks, 1 logged activity, 2 daily notes and 1 saved view. Nothing that is here now is changed or removed. ' +
        '2 projects and 8 tasks in the file are here already and stay as they are. Only you will see the new projects, until you share them. ' +
        'Also added to the statuses, priorities and people that everyone shares: Waiting, Luis, priya. ' +
        '1 automation is left out, because it would also work on other people’s projects.',
    );
    const small = { ...buildSeed(TODAY), dayNotes: { [TODAY]: 'x' } };
    small.tasks = [];
    small.projects = small.projects.slice(0, 1);
    expect(describeAdding(additions(buildSeed(TODAY), small, alone), false)).toBe('This adds 1 daily note. Nothing that is here now is changed or removed. 1 project in the file is here already and stays as it is.');
  });
});
