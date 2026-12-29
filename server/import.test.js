// The promise of an import: whatever is in the file, nothing changes for anyone else, and nothing
// that was there is lost. Here the app's rules and the real SQL work together.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { additions } from '../src/lib/additions.ts';
import { fromServer, toCollections, toStore } from '../src/lib/wire.ts';
import { createInProcessPostgres } from './in-process-postgres.js';
import { createPostgresStorage } from './storage/postgres.js';
import { parseChanges } from './storage/records.js';

const database = createInProcessPostgres();
beforeAll(() => database.empty(), 30_000);
afterAll(() => database.close());

const people = [{ id: 'owner', name: 'Ana' }, { id: 'ben', name: 'Ben' }];
const stamps = { createdAt: '2026-10-01T10:00:00.000Z', updatedAt: '2026-10-01T10:00:00.000Z' };
const project = (id, members) => [
  { c: 'projects', d: { ...stamps, id, name: `Project ${id}`, members } },
  { c: 'groups', d: { ...stamps, id: `${id}-g`, projectId: id, name: 'Tasks' } },
  { c: 'tasks', d: { ...stamps, id: `${id}-t`, projectId: id, groupId: `${id}-g`, title: `Task in ${id}`, statusId: 'todo', ownerId: 'p-ben' } },
  { c: 'updates', d: { ...stamps, id: `${id}-u`, projectId: id, taskId: `${id}-t`, by: 'ben', text: `Update in ${id}` } },
  { c: 'automations', d: { ...stamps, id: `${id}-r`, projectId: id, when: { on: 'created' }, if: [], then: [{ do: 'owner', value: 'p-ben' }] } },
];

async function team() {
  const storage = createPostgresStorage(await database.empty(), { today: () => '2026-11-03' });
  await storage.accounts.addOwner({ id: 'owner', login: 'ana', name: 'Ana', role: 'admin', password: 'x' });
  await storage.accounts.add({ id: 'ben', login: 'ben', name: 'Ben', role: 'member' });
  const [ana, ben] = [storage.open('owner'), storage.open('ben')];
  const statuses = [{ id: 'todo', name: 'Not started', color: 'gray', kind: 'todo' }, { id: 'done', name: 'Done', color: 'good', kind: 'done' }];
  const list = [{ id: 'p-ana', name: 'Ana', color: 'blue', account: 'owner' }, { id: 'p-ben', name: 'Ben', color: 'red', account: 'ben' }];
  await ana.apply({ put: [{ c: 'meta', d: { id: 'settings', statuses, priorities: [], people: list } }, ...project('anas', ['owner'])], del: [] });
  await ben.apply({
    put: [
      ...project('open', null), ...project('both', ['ben', 'owner']), ...project('bens', ['ben']),
      { c: 'automations', d: { ...stamps, id: 'everywhere', projectId: null, when: { on: 'created' }, if: [], then: [{ do: 'add-tag', value: 'x' }] } },
      { c: 'activities', d: { ...stamps, id: 'a', date: '2026-11-03', title: 'Ben’s time', minutes: 5 } },
      { c: 'routines', d: { ...stamps, id: 'r', name: 'Ben’s routine', days: [1] } },
      { c: 'dayNotes', d: { id: '2026-11-03', text: 'Ben’s note' } },
      { c: 'plans', d: { id: 'open-t', date: '2026-11-03' } },
    ],
    del: [],
  });
  const seenBy = async (store) => (await store.state()).collections;
  /** What the app does when this person adds a file. */
  const importAs = async (store, user, file) => {
    const here = fromServer(await seenBy(store));
    const adding = additions(here, fromServer(structuredClone(file)), { user, accounts: people, today: '2026-11-03' });
    const { refused } = await store.apply(parseChanges(JSON.parse(JSON.stringify(toStore(here, adding.changes)))));
    return { ...adding, refused };
  };
  return { ana, ben, seenBy, importAs };
}

/** Records by id, without the shared lists of labels, which may get longer. */
const records = (collections) => Object.fromEntries(Object.entries(collections).map(([c, list]) => [c, list.filter((d) => d.id !== 'settings').sort((a, b) => (a.id < b.id ? -1 : 1))]));

describe('importing a file', () => {
  it('that has everything someone else has, changed, leaves all of theirs as it was', async () => {
    const { ana, ben, seenBy, importAs } = await team();
    const [bens, anas] = [await seenBy(ben), await seenBy(ana)];
    // Every id is one that Ben uses, also in the project that Ana can't see.
    const file = JSON.parse(JSON.stringify(bens).replaceAll('Project ', 'Taken over: ').replaceAll('Task in ', 'Taken over: ').replaceAll('Update in ', 'Taken over: ').replaceAll('Ben’s', 'Ana’s'));
    file.tasks.push(...file.projects.map((p) => ({ ...file.tasks[0], id: `${p.id}-t2`, projectId: p.id, groupId: `${p.id}-g`, title: 'One more' })));
    file.automations.push({ ...file.automations.find((r) => r.projectId === null), id: 'another one for every project' });

    const { refused, added, leftOut } = await importAs(ana, people[0], file);
    expect(refused).toEqual([]);
    expect(added).toMatchObject({ projects: 3, tasks: 4, updates: 1, activities: 1, routines: 1, notes: 1 });
    expect(leftOut).toBe(1); // It would work on Ben's tasks from now on.
    expect(records(await seenBy(ben))).toEqual(records(bens));

    const after = await seenBy(ana);
    for (const [c, list] of Object.entries(records(anas))) expect(after[c]).toEqual(expect.arrayContaining(list));
    const fresh = after.projects.filter((p) => !anas.projects.some((x) => x.id === p.id));
    expect(fresh.map((p) => [p.name, p.members])).toEqual([
      ['Taken over: both (imported)', ['owner']], ['Taken over: open (imported)', ['owner']], ['Taken over: bens', ['owner']],
    ].sort((a, b) => fresh.findIndex((p) => p.name === a[0]) - fresh.findIndex((p) => p.name === b[0])));

    // The updates on tasks that Ben has too stay as they are. The other one comes with its task.
    const [update] = after.updates.filter((u) => u.text.startsWith('Taken over'));
    expect([after.updates.length, update.by, after.tasks.find((t) => t.id === update.taskId)]).toMatchObject([anas.updates.length + 1, 'ben', { title: 'Taken over: bens', projectId: update.projectId }]);

    // A second time there is nothing left to add, and Ben can add the same file for himself.
    expect((await importAs(ana, people[0], file)).changes.put).toEqual([]);
    const mine = records(await seenBy(ana));
    expect((await importAs(ben, people[1], file)).refused).toEqual([]);
    expect(records(await seenBy(ana))).toEqual(mine);
  });

  it('keeps the labels everyone has, and only adds what the file needs', async () => {
    const { ana, ben, seenBy, importAs } = await team();
    const settingsOf = async () => (await seenBy(ben)).meta.find((m) => m.id === 'settings');
    const before = await settingsOf();
    const file = toCollections(fromServer(await seenBy(ana)));
    file.meta[0] = { ...file.meta[0], statuses: [{ id: 'todo', name: 'Waiting', kind: 'todo' }, { id: 'done', name: 'Finished', kind: 'done' }], people: [{ id: 'p-ben', name: 'Eva' }] };
    file.tasks = [{ ...file.tasks[0], id: 'new' }];
    await importAs(ana, people[0], file);
    const after = await settingsOf();
    expect(after.statuses.map((s) => s.name)).toEqual(['Not started', 'Waiting', 'Done']);
    expect(after.people.map((p) => p.name)).toEqual(['Ana', 'Ben', 'Eva']);
    for (const list of ['statuses', 'priorities', 'people']) expect(after[list]).toEqual(expect.arrayContaining(before[list]));
  });
});
