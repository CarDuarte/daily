// Postgres runs on PGlite, a real Postgres compiled to WebAssembly, so the SQL used on Vercel is
// tested without a database server. What both kinds of storage do for one person must be the
// same, so those tests run against each.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createInProcessPostgres } from '../in-process-postgres.js';
import { createFileStorage } from './file.js';
import { createPostgresStorage } from './postgres.js';
import { OWNER } from './records.js';

const cleanups = [];
afterEach(async () => {
  while (cleanups.length) await cleanups.pop()();
});

const database = createInProcessPostgres();
beforeAll(() => database.empty(), 30_000);
afterAll(() => database.close());

const clock = { day: '2026-11-03' };
const today = () => clock.day;
beforeEach(() => {
  clock.day = '2026-11-03';
});

const STORAGES = {
  file: async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'daily-store-'));
    cleanups.push(() => fs.rmSync(dir, { recursive: true, force: true }));
    return createFileStorage(dir, { today });
  },
  postgres: async () => createPostgresStorage(await database.empty(), { today }),
};

const project = (id, members) => ({ c: 'projects', d: { id, name: id, ...(members ? { members } : {}) } });
const task = (id, projectId = 'p', title = id) => ({ c: 'tasks', d: { id, projectId, title } });
const update = (id, taskId, projectId = 'p') => ({ c: 'updates', d: { id, taskId, projectId, text: id } });
const patch = (c, d) => ({ c, d, patch: true });
const change = (...put) => ({ put, del: [] });
const remove = (...ids) => ({ put: [], del: ids.map((id) => ({ c: id.startsWith('p') ? 'projects' : 'tasks', id })) });
const titlesOf = async (store) => (await store.state()).collections.tasks.map((t) => t.title).sort();

describe.each(Object.keys(STORAGES))('%s storage, for one person', (kind) => {
  const open = async () => (await STORAGES[kind]()).open(OWNER);

  it('starts empty, then upserts, deletes and lists records', async () => {
    const store = await open();
    expect((await store.state()).collections.tasks).toEqual([]);
    await store.apply(change(task('a', 'p', 'One'), task('b', 'p', 'Two'), { c: 'activities', d: { id: 'a', title: 'Same id' } }));
    await store.apply({ put: [task('a', 'p', 'One, renamed')], del: [{ c: 'tasks', id: 'b' }] });
    const { collections } = await store.state();
    expect(collections.tasks).toEqual([{ id: 'a', projectId: 'p', title: 'One, renamed' }]);
    expect(collections.activities).toEqual([{ id: 'a', title: 'Same id' }]);
    expect(collections.meta).toEqual([]);
  });

  it('gives every change a new version, and nothing to those who have the latest', async () => {
    const store = await open();
    const start = (await store.state()).version;
    const first = await store.apply(change(task('a')));
    expect(first.base).toBe(start);
    const second = await store.apply(remove('a'));
    expect(second.base).toBe(first.version);
    expect(await store.state(second.version)).toEqual({ version: second.version, collections: null });
    expect((await store.state(first.version)).version).toBe(second.version);
  });

  it('changes single fields, and leaves what someone else changed on the same record', async () => {
    const store = await open();
    await store.apply(change({ c: 'tasks', d: { id: 'a', projectId: 'p', title: 'Old', notes: '', tags: ['x'] } }));
    await store.apply(change(patch('tasks', { id: 'a', notes: 'From the phone' })));
    const { refused } = await store.apply(change(patch('tasks', { id: 'a', title: 'From the laptop', tags: [] })));
    expect(refused).toEqual([]);
    expect((await store.state()).collections.tasks).toEqual([{ id: 'a', projectId: 'p', title: 'From the laptop', notes: 'From the phone', tags: [] }]);
  });

  it('doesn’t bring back a deleted record for a late edit, and says so', async () => {
    const store = await open();
    await store.apply(change(task('a'), task('b')));
    await store.apply(remove('a'));
    const late = await store.apply(change(patch('tasks', { id: 'a', title: 'Late' }), patch('tasks', { id: 'b', title: 'In time' }), patch('tasks', { id: 'never', title: '?' })));
    expect(late.refused).toEqual([{ c: 'tasks', id: 'a' }, { c: 'tasks', id: 'never' }]);
    expect(await titlesOf(store)).toEqual(['In time']);
    // Undoing the deletion sends the whole record, which does bring it back.
    expect((await store.apply(change(task('a', 'p', 'Back')))).refused).toEqual([]);
    expect(await titlesOf(store)).toEqual(['Back', 'In time']);
  });

  it('makes settings that don’t exist yet out of the first field changed', async () => {
    const store = await open();
    await store.apply(change(patch('meta', { id: 'prefs', favorites: ['p'] })));
    await store.apply(change(patch('meta', { id: 'prefs', weekStartsOn: 0 })));
    expect((await store.state()).collections.meta).toEqual([{ id: 'prefs', favorites: ['p'], weekStartsOn: 0 }]);
  });

  it('keeps updates in the project of their task, also when a browser moves only the task or doesn’t know that it moved', async () => {
    const store = await open();
    const places = async () => (await store.state()).collections.updates.map((u) => [u.id, u.projectId, u.text]).sort();
    await store.apply(change(project('p'), project('q'), task('a'), task('b'), update('a1', 'a'), update('b1', 'b')));
    await store.apply(change(patch('tasks', { id: 'a', projectId: 'q' })));
    await store.apply(change(update('a2', 'a', 'p')));
    expect(await places()).toEqual([['a1', 'q', 'a1'], ['a2', 'q', 'a2'], ['b1', 'p', 'b1']]);
    await store.apply(change(patch('tasks', { id: 'a', projectId: 'p' }), patch('updates', { id: 'a1', projectId: 'p', text: 'Edited' })));
    expect(await places()).toEqual([['a1', 'p', 'Edited'], ['a2', 'p', 'a2'], ['b1', 'p', 'b1']]);
  });

  it('keeps a copy of how things were before each day’s first change', async () => {
    const store = await open();
    await store.apply(change(task('monday')));
    clock.day = '2026-11-04';
    await store.apply(change(task('tuesday')));
    await store.apply(change(task('later')));
    const daily = (await store.backups()).filter((b) => b.kind === 'daily');
    expect(daily[0].counts.tasks).toBe(1);
    expect((await store.readBackup(daily[0].id)).tasks).toEqual([{ id: 'monday', projectId: 'p', title: 'monday' }]);
  });

  it('keeps the last 14 daily copies', async () => {
    const store = await open();
    for (let day = 1; day <= 20; day++) {
      clock.day = `2026-11-${String(day).padStart(2, '0')}`;
      await store.apply(change(task(`day${day}`)));
    }
    const daily = (await store.backups()).filter((b) => b.kind === 'daily');
    expect(daily).toHaveLength(14);
    expect(Math.max(...daily.map((b) => b.counts.tasks))).toBe(19);
  });

  it('goes back to a backup, and forward again to how it was before that', async () => {
    const store = await open();
    const settings = { c: 'meta', d: { id: 'settings', statuses: [] } };
    await store.apply(change(project('p'), task('mine'), settings, { c: 'meta', d: { id: 'timer', timer: null } }));
    const backup = await store.backup();
    await store.apply({ put: [project('q'), task('later', 'q')], del: [{ c: 'projects', id: 'p' }, { c: 'tasks', id: 'mine' }] });
    expect(await titlesOf(store)).toEqual(['later']);

    const { version } = await store.restore(backup);
    expect(await titlesOf(store)).toEqual(['mine']);
    expect((await store.state()).collections.meta.map((m) => m.id).sort()).toEqual(['settings', 'timer']);
    expect((await store.state(version)).collections).toBeNull();

    const beforeRestore = (await store.backups()).find((b) => b.kind === 'before-restore');
    await store.restore(beforeRestore.id);
    expect(await titlesOf(store)).toEqual(['later']);
  });

  it('makes a backup on request, and refuses to restore one that doesn’t exist', async () => {
    const store = await open();
    await store.apply(change(task('a')));
    const id = await store.backup();
    expect((await store.backups()).find((b) => b.id === id)).toMatchObject({ kind: 'manual', counts: { tasks: 1 } });
    for (const missing of ['nope', '../db.json', '..\\db.json']) {
      await expect(store.restore(missing)).rejects.toMatchObject({ status: 404 });
      await expect(store.readBackup(missing)).rejects.toMatchObject({ status: 404 });
    }
    expect(await titlesOf(store)).toEqual(['a']);
  });
});
