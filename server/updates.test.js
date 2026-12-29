// An update on its way to the others: the app's rules and the real SQL together.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { withEffects } from '../src/lib/effects.ts';
import { updatesOn } from '../src/lib/updates.ts';
import { fromServer, toStore } from '../src/lib/wire.ts';
import { createInProcessPostgres } from './in-process-postgres.js';
import { createPostgresStorage } from './storage/postgres.js';
import { parseChanges } from './storage/records.js';

const database = createInProcessPostgres();
beforeAll(() => database.empty(), 30_000);
afterAll(() => database.close());

const NOW = '2026-11-03T10:00:00.000Z';
const stamps = { createdAt: '2026-10-01T10:00:00.000Z', updatedAt: '2026-10-01T10:00:00.000Z' };

/** Ana, Ben and Eva, and a project that Eva can't see, with a task of Ben's. */
async function team(title = 'Fix it') {
  const storage = createPostgresStorage(await database.empty(), { today: () => '2026-11-03' });
  for (const id of ['ana', 'ben', 'eva']) await storage.accounts.add({ id, login: id, name: id, role: 'member' });
  const people = ['ana', 'ben', 'eva'].map((id) => ({ id: `p-${id}`, name: id, color: 'blue', account: id }));
  const [ana, ben, eva] = ['ana', 'ben', 'eva'].map((me) => {
    const store = storage.open(me);
    const see = async () => fromServer((await store.state()).collections);
    return {
      see,
      /** Writes on Ben's task, or changes what `id` says there, the way the app does it. */
      write: async (id, text) => {
        const db = await see();
        const task = db.tasks.find((t) => t.id === 't');
        const before = db.updates.find((u) => u.id === id);
        const update = before ? { ...before, text, updatedAt: NOW } : { id, taskId: task.id, projectId: task.projectId, by: me, text, createdAt: NOW, updatedAt: NOW };
        const { changes } = withEffects(db, { put: [{ c: 'tasks', d: { ...task, updatedAt: NOW } }, { c: 'updates', d: update }], del: [] }, { me, myName: me, accounts: true, today: '2026-11-03', now: NOW, newId: () => 'new' });
        return store.apply(parseChanges(JSON.parse(JSON.stringify(toStore(db, changes)))));
      },
    };
  });
  await storage.open('ana').apply({
    put: [
      { c: 'meta', d: { id: 'settings', statuses: [{ id: 'todo', name: 'Not started', color: 'gray', kind: 'todo' }], priorities: [], people } },
      { c: 'projects', d: { ...stamps, id: 'p', name: 'P', members: ['ana', 'ben'] } },
      { c: 'groups', d: { ...stamps, id: 'g', projectId: 'p', name: 'G' } },
      { c: 'tasks', d: { ...stamps, id: 't', projectId: 'p', groupId: 'g', title, statusId: 'todo', ownerId: 'p-ben' } },
    ],
    del: [],
  });
  return { ana, ben, eva };
}

describe('an update', () => {
  it('reaches whoever sees the task, and is news for its owner', async () => {
    const { ana, ben, eva } = await team();
    expect((await ana.write('u1', 'Done,\n@eva and @ana: thanks')).notified).toEqual(['ben']);
    const seen = await ben.see();
    expect(updatesOn(seen.updates)(seen.tasks[0])).toMatchObject([{ by: 'ana', text: 'Done,\n@eva and @ana: thanks', createdAt: NOW }]);
    expect(seen.tasks[0].updatedAt).toBe(NOW);
    expect(seen.inbox).toEqual([{ id: 'u1', kind: 'update', text: 'ana wrote on “Fix it”: Done, @eva and @ana: thanks', at: NOW, taskId: 't', projectId: 'p', from: 'ana', read: false }]);
    // Eva is mentioned, but can't see the project.
    expect(await eva.see()).toMatchObject({ projects: [], tasks: [], updates: [], inbox: [] });
  });

  it('that mentions someone tells them once, also when that is added later', async () => {
    const { ana, ben } = await team();
    expect((await ben.write('u1', 'Ready')).notified).toEqual([]);
    expect((await ben.write('u1', 'Ready, @ana')).notified).toEqual(['ana']);
    expect((await ben.write('u1', '@ana it is ready')).notified).toEqual([]);
    await ana.write('u2', '@ben thanks');
    expect((await ana.see()).inbox.map((n) => n.text)).toEqual(['ben mentioned you on “Fix it”: Ready, @ana']);
    expect((await ben.see()).inbox.map((n) => n.text)).toEqual(['ana mentioned you on “Fix it”: @ben thanks']);
  });

  it('is never too long for its notification, which would drop the whole change', async () => {
    for (const long of ['"\\'.repeat(3000), '👩‍👩‍👧‍👦'.repeat(500), '\u0001\u001b'.repeat(2000), 'word '.repeat(2000)]) {
      const { ana, ben } = await team(long);
      expect(await ana.write('u1', `@ben ${long}`)).toMatchObject({ refused: [], notified: ['ben'] });
      const { updates, inbox } = await ben.see();
      expect(updates[0].text).toBe(`@ben ${long}`);
      expect(inbox[0].text.length).toBeLessThan(600);
    }
  });
});
