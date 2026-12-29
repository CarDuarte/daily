// What happens to edits when the connection, the server or other people get in between. The
// server is replaced by a small one in memory that keeps versions the way the real one does.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { automationDefaults, buildSeed } from '../lib/logic';
import { applyChanges, everything, fromServer, recordOf, toCollections, toStore } from '../lib/wire';
import type { Changes, DB, RawCollections, SessionInfo, Task, Update, WireRecord } from '../types';

vi.mock('./cache', () => ({ load: vi.fn(async () => null), save: async () => undefined, clear: async () => undefined }));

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

const session: SessionInfo = { accounts: true, user: { id: 'me', name: 'Me', login: 'me@example.com', role: 'admin' }, setup: null, configError: null, maxFileBytes: 25_000_000 };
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
    const late = changes.put.filter((p) => p.patch && !recordOf(server.db, p.c, p.d.id)).map((p) => ({ c: p.c, id: p.d.id }));
    server.db = applyChanges(server.db, structuredClone(changes));
    server.version += 1;
    return { base: String(server.version - 1), version: String(server.version), refused: late };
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
const editTask = (db: DB, id: string, patch: Partial<Task>) => toStore(db, { put: [{ c: 'tasks', d: { ...db.tasks.find((t) => t.id === id)!, ...patch } as Task }], del: [] });
const rename = (title: string, id = 'seed-t1') => modules.sync.save(editTask(screen(), id, { title }));
/** Someone else saves something directly on the server. */
const others = (changes: Changes) => {
  server.db = applyChanges(server.db, changes);
  server.version += 1;
};
const elsewhere = (title: string, id: string) => others(editTask(server.db, id, { title }));
const messages = () => modules.state.toastsAtom.get().map((t) => t.message).join('\n');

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
    expect(messages()).toMatch(/couldn’t be saved/);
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

describe('the copy in this browser', () => {
  const update: Update = { id: 'u', taskId: 'seed-t1', projectId: 'seed-tour', by: 'eva', text: 'Hello', createdAt: '2026-11-03T10:00:00.000Z', updatedAt: '2026-11-03T10:00:00.000Z' };
  /** Opens the page again, with what it had kept when it last heard from the server. */
  const openAgain = async (collections: RawCollections) => {
    const cache = await import('./cache');
    vi.mocked(cache.load).mockResolvedValueOnce({ version: String(server.version), collections, storage: null, session });
    modules.state.dbAtom.set(null);
    vi.mocked(modules.api.api.state).mockClear();
    expect(await modules.sync.showCopy()).toBe(true);
  };
  /** Opens it again and looks for what is new. Returns the version that is asked for then. */
  const reopen = async (collections: RawCollections) => {
    await openAgain(collections);
    await modules.sync.sync('refresh');
    return vi.mocked(modules.api.api.state).mock.lastCall![0];
  };

  it('is shown at once, and only what is newer is loaded', async () => {
    others({ put: [{ c: 'updates', d: update }], del: [] });
    await openAgain(toCollections(server.db) as RawCollections);
    expect(screen().updates).toEqual([update]);
    await modules.sync.sync('refresh');
    expect(modules.api.api.state).toHaveBeenCalledWith(String(server.version));
  });

  it('is loaded again completely when an earlier version of Daily made it, because that one left out what it didn’t know', async () => {
    others({ put: [{ c: 'updates', d: update }], del: [] });
    const { updates: _, ...known } = toCollections(server.db) as RawCollections;
    await openAgain(known);
    expect(titleOf(screen())).toBe(titleOf(server.db));
    // Also when a change is still waiting, and the server wants everything loaded again after it.
    const { api } = modules.api;
    const batch = vi.mocked(api.batch).getMockImplementation()!;
    vi.mocked(api.batch).mockImplementationOnce(async (changes) => ({ ...(await batch(changes)), base: null }));
    rename('Changed while offline');
    await modules.sync.sync('refresh');
    expect(api.state).toHaveBeenCalledWith(null);
    expect(screen().updates).toEqual([update]);
    expect(titleOf(screen())).toBe('Changed while offline');
  });

  it('is brought up to date with only what changed since', async () => {
    expect(await reopen(toCollections(server.db) as RawCollections)).toBe(String(server.version));
  });

  it('is loaded again when a version of the app made it that didn’t know every kind of record yet', async () => {
    server.db = { ...server.db, kept: { 'seed-t1': '2026-11-03' } };
    const { kept: _, ...before } = toCollections(server.db) as RawCollections;
    expect(await reopen(before)).toBeNull();
    expect(screen().kept).toEqual({ 'seed-t1': '2026-11-03' });
  });

  it('is loaded again even if an edit that was still waiting goes first, and changes who sees a project', async () => {
    server.fail = offline;
    rename('Waiting');
    await modules.sync.sync();
    server.fail = null;
    vi.mocked(modules.api.api.batch).mockImplementationOnce(async () => ({ base: null, version: String(++server.version) }));
    const { kept: _, ...before } = toCollections(server.db) as RawCollections;
    expect(await reopen(before)).toBeNull();
  });
});

describe('two people working on the same things', () => {
  it('both keep what they changed on a task', async () => {
    others(editTask(server.db, 'seed-t1', { notes: 'Theirs', statusId: 'done' }));
    rename('Mine'); // on a screen that doesn't show their edit yet
    await modules.sync.sync();
    for (const db of [server.db, screen()]) expect(db.tasks[0]).toMatchObject({ title: 'Mine', notes: 'Theirs', statusId: 'done' });
  });

  it('hear when what they edit was deleted, and it stays deleted', async () => {
    others({ put: [], del: [{ c: 'tasks', id: 'seed-t1' }] });
    rename('Too late');
    rename('In time', 'seed-t2');
    await modules.sync.sync();
    for (const db of [server.db, screen()]) expect([titleOf(db), titleOf(db, 'seed-t2')]).toEqual([undefined, 'In time']);
    expect(messages()).toMatch(/“Too late” was deleted or is no longer shared with you/);
    expect(modules.outbox.size()).toBe(0);
  });

  it('hear when what they write on a task, or wrote, is gone', async () => {
    const { addUpdate, editUpdate } = await import('../actions');
    addUpdate('seed-t1', 'First');
    addUpdate('seed-t2', 'Second');
    await modules.sync.sync();
    const [first, second] = screen().updates;
    others({ put: [], del: [{ c: 'tasks', id: 'seed-t1' }, { c: 'updates', id: first.id }] });
    vi.advanceTimersByTime(1000);
    addUpdate('seed-t1', 'Too late');
    await modules.sync.sync();
    expect(messages()).toMatch(/“Click a status to change it” was deleted or is no longer shared with you/);

    others({ put: [], del: [{ c: 'updates', id: second.id }] });
    editUpdate(second.id, 'Too late as well');
    await modules.sync.sync();
    expect(messages()).toMatch(/Some changes weren’t saved/);
    expect(screen().updates.filter((u) => u.taskId === 'seed-t2')).toEqual([]);
  });

  it('see what was written on a task that moved meanwhile, wherever that is', async () => {
    const { addUpdate } = await import('../actions');
    others(editTask(server.db, 'seed-t1', { projectId: 'seed-inbox', groupId: 'seed-inbox-tasks' }));
    addUpdate('seed-t1', 'Written where it was');
    await modules.sync.sync();
    for (const db of [server.db, screen()]) expect(db.updates.map((u) => [u.text, u.projectId])).toEqual([['Written where it was', 'seed-inbox']]);
  });

  it('move a task without a word about an update that someone deleted meanwhile', async () => {
    const { addUpdate, moveTask } = await import('../actions');
    addUpdate('seed-t1', 'First');
    await modules.sync.sync();
    others({ put: [], del: [{ c: 'updates', id: screen().updates[0].id }] });
    moveTask('seed-t1', 'seed-inbox-tasks', null);
    await modules.sync.sync();
    expect([screen().tasks.find((t) => t.id === 'seed-t1')!.projectId, screen().updates, messages()]).toEqual(['seed-inbox', [], '']);
  });

  it('aren’t bothered about things that only are theirs', async () => {
    server.db = { ...server.db, routines: [] };
    server.version += 1;
    const [routine] = screen().routines;
    modules.sync.save(toStore(screen(), { put: [{ c: 'routines', d: { ...routine, name: 'Renamed' } as WireRecord }], del: [] }));
    await modules.sync.sync();
    expect(screen().routines).toEqual([]);
    expect(messages()).toBe('');
  });
});

describe('someone else signing in on this browser', () => {
  const eva: SessionInfo = { ...session, user: { ...session.user!, id: 'eva' } };
  const later = <T,>() => {
    let resolve!: (value: T) => void;
    return { promise: new Promise<T>((r) => (resolve = r)), resolve: (value: T) => resolve(value) };
  };

  it('doesn’t get to see an answer that was meant for the person before', async () => {
    const answer = later<Awaited<ReturnType<typeof modules.api.api.state>>>();
    vi.mocked(modules.api.api.state).mockReturnValueOnce(answer.promise);
    const loading = modules.sync.sync('refresh');
    await vi.advanceTimersByTimeAsync(1);
    modules.sync.signedOut();
    modules.sync.openFor(eva);
    answer.resolve({ version: '99', collections: toCollections(server.db) as RawCollections, storage: { kind: 'postgres', location: null } });
    await loading;
    expect(modules.state.dbAtom.get()).toBeNull();
    expect(status().problem).toBeNull();
    await modules.sync.loadAll();
    expect(screen().tasks).toHaveLength(8);
  });

  it('starts from their own version, whatever was still being saved', async () => {
    const answer = later<Awaited<ReturnType<typeof modules.api.api.batch>>>();
    vi.mocked(modules.api.api.batch).mockReturnValueOnce(answer.promise);
    rename('Ana’s last edit');
    await vi.advanceTimersByTimeAsync(1);
    modules.sync.openFor(eva);
    answer.resolve({ base: '1', version: '2' });
    await vi.advanceTimersByTimeAsync(1);
    vi.mocked(modules.api.api.state).mockClear();
    await modules.sync.loadAll();
    expect(modules.api.api.state).toHaveBeenCalledWith(null);
    // The edit is still in Ana's outbox, in case it didn't arrive.
    modules.sync.openFor(session);
    expect(modules.outbox.size()).toBe(1);
  });
});

describe('an update that isn’t finished', () => {
  it('stays in this browser until it is added, or you sign out', async () => {
    const { keepDraft, readDraft } = await import('./drafts');
    keepDraft('me.seed-t1', 'Half a sen');
    keepDraft('me.seed-t2', 'Something else');
    keepDraft('me.seed-t2', '');
    expect([readDraft('me.seed-t1'), readDraft('me.seed-t2')]).toEqual(['Half a sen', '']);
    rename('Waiting');
    modules.sync.signedOut(); // The session ended by itself, so all of it is for later.
    expect(readDraft('me.seed-t1')).toBe('Half a sen');
    modules.sync.eraseLocal();
    expect(readDraft('me.seed-t1')).toBe('');
  });
});

describe('an Inbox of your own', () => {
  const people = (...others: object[]) => modules.state.accountsAtom.set([{ id: 'me', name: 'Me', disabled: false }, ...others] as never);
  const begin = async () => {
    server.db = { ...server.db, settings: { ...server.db.settings, inboxProject: null } };
    server.version += 1;
    await modules.sync.sync('refresh');
    return import('../actions/store');
  };
  const members = (db: DB, id = 'seed-inbox') => db.projects.find((p) => p.id === id)?.members;

  it('is the shared one you had, as long as nobody else has signed in', async () => {
    const { settleIn } = await begin();
    settleIn();
    expect(screen().settings.inboxProject).toBeNull(); // Who else there is isn't known yet.
    people({ id: 'eva', name: 'Eva', disabled: false, waiting: true });
    settleIn();
    await modules.sync.sync();
    for (const db of [server.db, screen()]) {
      expect(db.settings.inboxProject).toBe('seed-inbox');
      expect(members(db)).toEqual(['me']);
    }
    expect(messages()).toMatch(/Only you can see your Inbox now/);
  });

  it('is a new one when others work here already, and doesn’t come back once deleted', async () => {
    const { settleIn } = await begin();
    people({ id: 'eva', name: 'Eva', disabled: false });
    settleIn();
    const own = screen().settings.inboxProject!;
    expect([members(screen()), members(screen(), own)]).toEqual([null, ['me']]);
    const { deleteProject } = await import('../actions');
    deleteProject(own);
    await modules.sync.sync('refresh');
    settleIn();
    expect(screen().projects.some((p) => p.id === own)).toBe(false);
  });

  it('waits until this tab shows what the server has', async () => {
    const { settleIn } = await begin();
    people();
    server.fail = offline;
    await modules.sync.sync('refresh');
    settleIn();
    expect(screen().settings.inboxProject).toBeNull();
  });
});

describe('importing', () => {
  /** Data from someone's own computer: what everyone starts with, and a project of their own. */
  function fromHome(): DB {
    const seed = buildSeed('2026-11-03');
    const stamps = { createdAt: '2026-10-01T10:00:00.000Z', updatedAt: '2026-10-01T10:00:00.000Z' };
    return {
      ...seed,
      projects: [...seed.projects, { ...seed.projects[1], ...stamps, id: 'home', name: 'Home' }],
      groups: [...seed.groups, { ...seed.groups[0], ...stamps, id: 'home-g', projectId: 'home' }],
      tasks: [...seed.tasks, ...['Paint', 'Repair'].map((title) => ({ ...seed.tasks[0], ...stamps, id: title, title, projectId: 'home', groupId: 'home-g' }))],
    };
  }
  /** Chooses a file and says yes. Returns the question, or null when there was nothing to ask. */
  async function importFile(db: DB): Promise<string | null> {
    const { importData } = await import('../actions');
    let ended = false;
    const done = importData(new File([JSON.stringify({ collections: toCollections(db) })], 'daily.json')).finally(() => (ended = true));
    await vi.waitFor(() => expect(ended || modules.state.confirmAtom.get() !== null).toBe(true));
    const question = modules.state.confirmAtom.get();
    question?.resolve(true);
    await done;
    await modules.sync.sync();
    return question?.message ?? null;
  }

  it('adds what isn’t here for only you to see, without automations or a word to others, and can be undone', async () => {
    const rule = { ...automationDefaults(), id: 'r', when: { on: 'created' as const }, then: [{ do: 'add-tag' as const, value: 'new' }], createdAt: '', updatedAt: '' };
    modules.sync.save({ put: [{ c: 'automations', d: rule }], del: [] });
    const before = screen();
    expect(await importFile(fromHome())).toMatch(/^This adds 1 project and 2 tasks\. .* Only you will see the new projects/);
    const [added] = screen().projects.filter((p) => !before.projects.includes(p));
    expect([added.name, added.members]).toEqual(['Home', ['me']]);
    expect(server.db.tasks.filter((t) => t.projectId === added.id).map((t) => [t.title, t.tags])).toEqual([['Paint', []], ['Repair', []]]);
    expect(server.batches.flatMap((b) => b.notify ?? [])).toEqual([]);
    expect(messages()).toMatch(/1 project and 2 tasks added\./);
    const { undo } = await import('../actions');
    undo();
    await modules.sync.sync();
    expect([server.db.projects, server.db.tasks]).toEqual([before.projects, before.tasks]);
  });

  it('adds nothing twice, and nothing while the server doesn’t answer', async () => {
    server.fail = offline;
    expect(await importFile(fromHome())).toBeNull();
    expect(messages()).toMatch(/nothing was added/);
    server.fail = null;
    await importFile(fromHome());
    const { projects, tasks } = server.db;
    expect(await importFile(fromHome())).toBeNull();
    expect(messages()).toMatch(/Everything in that file is here already/);
    expect([server.db.projects, server.db.tasks]).toEqual([projects, tasks]);
  });
});

describe('going back to a backup', () => {
  it('waits until all edits reached the server, because they belong to the old data', async () => {
    const { restoreBackup } = await import('../actions');
    const restore = vi.spyOn(modules.api.api, 'restore').mockResolvedValue({ base: null, version: '9' });
    server.fail = offline;
    rename('Not saved yet');
    const attempt = async () => {
      const done = restoreBackup({ id: 'b', kind: 'manual', savedAt: '2026-11-03T10:00:00.000Z', counts: {} });
      modules.state.confirmAtom.get()!.resolve(true);
      return done;
    };
    expect(await attempt()).toBe(false);
    expect(restore).not.toHaveBeenCalled();
    expect(messages()).toMatch(/haven’t reached the server yet/);
    server.fail = null;
    await modules.sync.sync();
    expect(await attempt()).toBe(true);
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

  it('counts in bytes, because that is what the limits are about', () => {
    const put = (id: string) => ({ c: 'tasks' as const, d: { id, title: '日本語'.repeat(100) } as WireRecord });
    expect(modules.sync.inParts({ put: [put('a'), put('b')], del: [] }, 1500)).toHaveLength(2);
  });

  it('merges entries so the last change of each record counts', () => {
    const put = (id: string, title: string) => ({ c: 'tasks' as const, d: { id, title } as WireRecord });
    const merged = modules.outbox.merge([
      { key: '1', changes: { put: [put('a', 'one'), put('b', 'one')], del: [] } },
      { key: '2', changes: { put: [put('a', 'two')], del: [{ c: 'tasks', id: 'b' }] } },
      { key: '3', changes: { put: [put('c', 'back')], del: [{ c: 'tasks', id: 'c' }] } },
    ]);
    expect(merged).toEqual({ put: [put('a', 'two'), put('c', 'back')], del: [{ c: 'tasks', id: 'b' }] });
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

it('copies a task without its files, which stay with the original', async () => {
  const { duplicateTask } = await import('../actions');
  server.db = { ...server.db, tasks: server.db.tasks.map((t) => (t.id === 'seed-t1' ? { ...t, files: [{ id: 'f', name: 'Contract.pdf', size: 1, by: 'me', addedAt: '2026-11-03T10:00:00.000Z' }] } : t)) };
  server.version += 1;
  await modules.sync.sync('refresh');
  expect(screen().tasks[0].files).toHaveLength(1);
  expect(duplicateTask('seed-t1')).toMatchObject({ title: expect.stringMatching(/copy/), files: [] });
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

  it('leaves alone what someone else changed since, and takes back the rest', async () => {
    const { updateTasks, undo } = await load();
    updateTasks(['seed-t1', 'seed-t2', 'seed-t3'], { priorityId: 'critical' });
    await modules.sync.sync();
    const at = '2030-01-01T00:00:00.000Z';
    others(editTask(server.db, 'seed-t2', { priorityId: null, updatedAt: at }));
    others(editTask(server.db, 'seed-t3', { title: 'Theirs', updatedAt: at }));
    await modules.sync.sync('refresh');
    undo();
    expect(open().priorityId).toBe('high');
    expect(screen().tasks.find((t) => t.id === 'seed-t2')!.priorityId).toBeNull();
    // Another title is no reason to keep the priority.
    expect(screen().tasks.find((t) => t.id === 'seed-t3')).toMatchObject({ title: 'Theirs', priorityId: 'medium' });
    expect(messages()).toMatch(/Some of it was changed again since/);
  });

  it('doesn’t mind that an automation ran again for someone else', async () => {
    const { saveAutomation, setTaskDone, undo } = await load();
    const rule = saveAutomation({ when: { on: 'status', value: 'done' }, then: [{ do: 'group', value: 'seed-tour-next' }] });
    const before = open();
    setTaskDone('seed-t1', true);
    others({ put: [{ c: 'automations', d: { id: rule.id, runs: 7 } as WireRecord, patch: true }], del: [] });
    await modules.sync.sync();
    undo();
    expect(open()).toEqual(before);
    expect(messages()).not.toMatch(/changed again/);
  });

  it('gives back a deleted task as it was', async () => {
    const { deleteTasks, undo } = await load();
    const before = open();
    deleteTasks(['seed-t1']);
    await modules.sync.sync();
    expect(titleOf(server.db)).toBeUndefined();
    undo();
    await modules.sync.sync();
    expect(open()).toEqual(before);
    expect(recordOf(server.db, 'tasks', 'seed-t1')).toEqual(recordOf(screen(), 'tasks', 'seed-t1'));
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
