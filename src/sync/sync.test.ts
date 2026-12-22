// What happens to edits when the connection, the server or other people get in between. The
// server is replaced by a small one in memory that keeps versions the way the real one does.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { buildSeed } from '../lib/logic';
import { applyChanges, everything, fromServer, toCollections } from '../lib/wire';
import type { Changes, DB, RawCollections, SessionInfo, Task, WireRecord } from '../types';

vi.mock('./cache', () => ({ load: async () => null, save: async () => undefined, clear: async () => undefined }));

/** localStorage as far as the outbox uses it: its entries are ordinary keys of the object. */
function fakeStorage() {
  const methods = {
    getItem: (key: string) => (key in store ? store[key] : null),
    setItem: (key: string, value: string) => void (store[key] = value),
    removeItem: (key: string) => void delete store[key],
  };
  const store: Record<string, string> = Object.create(methods);
  return store;
}

const session: SessionInfo = { accounts: true, user: { id: 'me', name: 'Me', login: 'me@example.com', role: 'admin' }, setup: null, configError: null };
let server: { db: DB; version: number; batches: Changes[]; fail: null | (() => Error) };
let modules: { sync: typeof import('./sync'); outbox: typeof import('./outbox'); state: typeof import('../state'); api: typeof import('./api') };

beforeEach(async () => {
  vi.resetModules();
  vi.useFakeTimers();
  vi.stubGlobal('localStorage', fakeStorage());
  vi.stubGlobal('BroadcastChannel', undefined);
  modules = { sync: await import('./sync'), outbox: await import('./outbox'), state: await import('../state'), api: await import('./api') };
  server = { db: buildSeed('2026-11-03'), version: 1, batches: [], fail: null };
  const { api } = modules.api;
  const wire = (db: DB) => JSON.parse(JSON.stringify(toCollections(db))) as RawCollections;
  vi.spyOn(api, 'batch').mockImplementation(async (changes) => {
    if (server.fail) throw server.fail();
    const refused = changes.put.some((p) => (p.d as unknown as Task).title === 'refuse me');
    if (refused) throw new modules.api.ApiError('Record is too large', 413, true);
    server.batches.push(structuredClone(changes));
    server.db = applyChanges(server.db, structuredClone(changes));
    server.version += 1;
    return { base: String(server.version - 1), version: String(server.version) };
  });
  vi.spyOn(api, 'state').mockImplementation(async (since) => {
    if (server.fail) throw server.fail();
    if (since === String(server.version)) return { unchanged: true, version: since };
    return { version: String(server.version), collections: wire(server.db), storage: { kind: 'postgres', location: null } };
  });
  modules.sync.openFor(session);
  await modules.sync.loadAll();
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const offline = () => new modules.api.ApiError('Could not reach the server.', 0);
const screen = () => modules.state.dbAtom.get()!;
const status = () => modules.state.syncAtom.get();
const titleOf = (db: DB, id = 'seed-t1') => db.tasks.find((t) => t.id === id)?.title;
const rename = (title: string, id = 'seed-t1') => modules.sync.save({ put: [{ c: 'tasks', d: { ...screen().tasks.find((t) => t.id === id)!, title } as Task }], del: [] });
/** Someone else saves something directly on the server. */
const elsewhere = (title: string, id: string) => {
  server.db = applyChanges(server.db, { put: [{ c: 'tasks', d: { ...server.db.tasks.find((t) => t.id === id)!, title } as Task }], del: [] });
  server.version += 1;
};

describe('saving', () => {
  it('shows an edit at once and delivers it', async () => {
    rename('Edited');
    expect(titleOf(screen())).toBe('Edited');
    expect(modules.outbox.size()).toBe(1);
    await modules.sync.sync();
    expect(titleOf(server.db)).toBe('Edited');
    expect(modules.outbox.size()).toBe(0);
    expect(status().state).toBe('saved');
  });

  it('keeps edits while the server can’t be reached and delivers the last version by itself', async () => {
    server.fail = offline;
    rename('First');
    await modules.sync.sync();
    rename('Second');
    rename('Other task', 'seed-t2');
    await modules.sync.sync();
    expect(status()).toMatchObject({ state: 'waiting', problem: expect.stringContaining('reach the server') });
    expect(titleOf(screen())).toBe('Second');

    server.fail = null;
    await vi.advanceTimersByTimeAsync(61_000);
    expect(titleOf(server.db)).toBe('Second');
    expect(titleOf(server.db, 'seed-t2')).toBe('Other task');
    expect(server.batches).toHaveLength(1);
    expect(status().state).toBe('saved');
  });

  it('finds waiting edits again after the page was closed', async () => {
    server.fail = offline;
    rename('Before closing');
    await modules.sync.sync();
    server.fail = null;
    modules.state.dbAtom.set(null); // A new page starts without data...
    await modules.sync.loadAll(); // ...and delivers what was left before loading.
    expect(titleOf(server.db)).toBe('Before closing');
    expect(titleOf(screen())).toBe('Before closing');
  });

  it('drops only the change the server refuses, and shows what is really stored', async () => {
    server.fail = offline;
    rename('Fine');
    rename('refuse me', 'seed-t2');
    rename('Also fine', 'seed-t3');
    server.fail = null;
    await modules.sync.sync('refresh');
    expect([titleOf(server.db), titleOf(server.db, 'seed-t3')]).toEqual(['Fine', 'Also fine']);
    expect(titleOf(screen(), 'seed-t2')).toBe(titleOf(server.db, 'seed-t2'));
    expect(modules.outbox.size()).toBe(0);
    expect(modules.state.toastsAtom.get().map((t) => t.message).join()).toMatch(/couldn’t be saved/);
  });

  it('keeps each person’s waiting edits apart', async () => {
    server.fail = offline;
    rename('Mine');
    await modules.sync.sync();
    server.fail = null;
    modules.sync.openFor({ ...session, user: { ...session.user!, id: 'someone-else' } });
    expect(modules.outbox.size()).toBe(0);
    await modules.sync.loadAll();
    expect(server.batches).toHaveLength(0);
    modules.sync.openFor(session);
    expect(modules.outbox.size()).toBe(1);
  });
});

describe('other people and devices', () => {
  it('are noticed when saving, and their changes loaded', async () => {
    elsewhere('Changed elsewhere', 'seed-t2');
    rename('Mine');
    await modules.sync.sync();
    expect(titleOf(screen(), 'seed-t2')).toBe('Changed elsewhere');
    expect(titleOf(screen())).toBe('Mine');
  });

  it('don’t overwrite edits still on their way', async () => {
    elsewhere('Changed elsewhere', 'seed-t2');
    const { api } = modules.api;
    vi.mocked(api.state).mockImplementationOnce(async () => {
      rename('Typed while loading');
      return { version: String(server.version), collections: toCollections(server.db) as RawCollections, storage: { kind: 'postgres', location: null } };
    });
    await modules.sync.sync('refresh');
    expect(titleOf(screen())).toBe('Typed while loading');
    expect(titleOf(screen(), 'seed-t2')).toBe('Changed elsewhere');
    await modules.sync.sync();
    expect(titleOf(server.db)).toBe('Typed while loading');
  });
});

describe('the outbox', () => {
  it('splits what is too large for one request, with notifications last', () => {
    const all = everything(buildSeed('2026-11-03'));
    const parts = modules.sync.inParts({ ...all, notify: [{ to: 'x', d: { id: 'n' } as never }] }, 1500);
    expect(parts.length).toBeGreaterThan(2);
    expect(parts.flatMap((p) => p.put)).toEqual(all.put);
    expect(parts.map((p) => p.notify?.length ?? 0)).toEqual([...parts.slice(1).map(() => 0), 1]);
  });

  it('merges entries so the last change of each record counts', () => {
    const put = (id: string, title: string) => ({ c: 'tasks' as const, d: { id, title } as WireRecord });
    const merged = modules.outbox.merge([
      { key: '1', changes: { put: [put('a', 'one'), put('b', 'one')], del: [] } },
      { key: '2', changes: { put: [put('a', 'two')], del: [{ c: 'tasks', id: 'b' }] } },
      { key: '3', changes: { put: [put('c', 'back')], del: [{ c: 'tasks', id: 'c' }] } },
    ]);
    expect(merged).toEqual({ put: [put('a', 'two'), put('c', 'back')], del: [{ c: 'tasks', id: 'b' }], notify: [] });
  });

  it('keeps changes in memory when the browser has no room for them', async () => {
    server.fail = offline;
    vi.stubGlobal('localStorage', { ...fakeStorage(), setItem: () => { throw new Error('QuotaExceededError'); } });
    rename('No room');
    expect(modules.outbox.hasUnstored()).toBe(true);
    server.fail = null;
    await modules.sync.sync();
    expect(titleOf(server.db)).toBe('No room');
  });
});

describe('undo', () => {
  const load = async () => import('../actions');
  const open = () => screen().tasks.find((t) => t.id === 'seed-t1')!;

  it('takes back a change with everything that followed from it, and redoes it', async () => {
    const { saveAutomation, setTaskDone, undo, redo } = await load();
    saveAutomation({ when: { on: 'status', value: 'done' }, then: [{ do: 'group', value: 'seed-tour-next' }] });
    const before = open();
    setTaskDone('seed-t1', true);
    expect(open()).toMatchObject({ statusId: 'done', groupId: 'seed-tour-next' });
    undo();
    expect(open()).toEqual(before);
    redo();
    expect(open()).toMatchObject({ statusId: 'done', groupId: 'seed-tour-next' });
  });

  it('brings back a deleted project with its groups, tasks and logged time', async () => {
    const { createActivity, deleteProject, undo } = await load();
    createActivity({ date: '2026-11-03', projectId: 'seed-tour', taskId: 'seed-t1' });
    const before = screen();
    deleteProject('seed-tour');
    expect(screen().tasks).toEqual([]);
    expect(screen().activities[0]).toMatchObject({ projectId: null, taskId: null });
    undo();
    for (const key of ['projects', 'groups', 'tasks', 'activities'] as const) {
      expect([...screen()[key]].sort((a, b) => a.id.localeCompare(b.id))).toEqual([...before[key]].sort((a, b) => a.id.localeCompare(b.id)));
    }
  });

  it('leaves alone what someone else changed since', async () => {
    const { updateTasks, undo } = await load();
    updateTasks(['seed-t1', 'seed-t2'], { priorityId: 'critical' });
    await modules.sync.sync();
    const theirs = { ...server.db.tasks.find((t) => t.id === 'seed-t2')!, title: 'Theirs', updatedAt: '2030-01-01T00:00:00.000Z' };
    server.db = applyChanges(server.db, { put: [{ c: 'tasks', d: theirs }], del: [] });
    server.version += 1;
    await modules.sync.sync('refresh');
    undo();
    expect(open().priorityId).toBe('high');
    expect(screen().tasks.find((t) => t.id === 'seed-t2')).toMatchObject({ title: 'Theirs', priorityId: 'critical' });
  });

  it('treats a burst of typing as one step', async () => {
    const { updateTask, undo } = await load();
    for (const notes of ['T', 'Ty', 'Typing']) updateTask('seed-t1', { notes });
    undo();
    expect(open().notes).toBe('');
  });
});

it('reads what it writes', () => {
  expect(fromServer(JSON.parse(JSON.stringify(toCollections(screen()))) as RawCollections)).toEqual(screen());
});
