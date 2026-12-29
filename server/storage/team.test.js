// Postgres storage with several people: what is shared, what is personal, and what is hidden.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { updatesOn } from '../../src/lib/updates.ts';
import { createInProcessPostgres } from '../in-process-postgres.js';
import { createPostgresStorage } from './postgres.js';
import { OWNER } from './records.js';

const database = createInProcessPostgres();
beforeAll(() => database.empty(), 30_000);
afterAll(() => database.close());

const today = () => '2026-11-03';

const project = (id, members) => ({ c: 'projects', d: { id, name: id, ...(members ? { members } : {}) } });
const task = (id, projectId = 'p', title = id) => ({ c: 'tasks', d: { id, projectId, title } });
const update = (id, taskId, projectId = 'p', text = id) => ({ c: 'updates', d: { id, taskId, projectId, text } });
const patch = (c, d) => ({ c, d, patch: true });
const change = (...put) => ({ put, del: [] });
const remove = (...ids) => ({ put: [], del: ids.map((id) => ({ c: id.startsWith('p') ? 'projects' : 'tasks', id })) });
const titlesOf = async (store) => (await store.state()).collections.tasks.map((t) => t.title).sort();
/** The updates the app shows: those that are with their task. */
const shown = ({ tasks, updates }) => tasks.flatMap(updatesOn(updates.map((u) => ({ createdAt: '', ...u }))));
const updatesOf = async (store) => shown((await store.state()).collections).map((u) => u.text).sort();

describe('Postgres storage, shared by several people', () => {
  /** A storage with three accounts and what each of them sees. */
  async function team() {
    const storage = createPostgresStorage(await database.empty(), { today });
    for (const id of ['ana', 'ben', 'eva']) await storage.accounts.add({ id, login: id, name: id, role: 'member' });
    return { storage, ana: storage.open('ana'), ben: storage.open('ben'), eva: storage.open('eva') };
  }

  it('shares projects, tasks and labels, and keeps everything else personal', async () => {
    const { ana, ben } = await team();
    await ana.apply(
      change(project('p'), task('shared'), { c: 'meta', d: { id: 'settings', people: [] } }, { c: 'meta', d: { id: 'timer', timer: 1 } },
        { c: 'activities', d: { id: 'a1' } }, { c: 'dayNotes', d: { id: '2026-11-03', text: 'Private thought' } }, { c: 'plans', d: { id: 'shared', date: '2026-11-03' } },
        { c: 'kept', d: { id: 'shared', keptOn: '2026-11-03' } }),
    );
    const seen = (await ben.state()).collections;
    expect(seen.tasks).toHaveLength(1);
    expect(seen.meta).toEqual([{ id: 'settings', people: [] }]);
    expect([...seen.activities, ...seen.dayNotes, ...seen.plans, ...seen.kept]).toEqual([]);
    expect((await ana.state()).collections.kept).toEqual([{ id: 'shared', keptOn: '2026-11-03' }]);
    // The same key in someone else's space is another record.
    await ben.apply(change({ c: 'dayNotes', d: { id: '2026-11-03', text: 'Mine' } }));
    expect((await ana.state()).collections.dayNotes).toEqual([{ id: '2026-11-03', text: 'Private thought' }]);
  });

  it('sends others only what changed since they last looked', async () => {
    const { ana, ben } = await team();
    await ana.apply(change(project('p'), task('one'), task('two'), task('three')));
    const { version } = await ben.state();
    await ana.apply({ put: [task('one', 'p', 'One, edited')], del: [{ c: 'tasks', id: 'two' }] });
    const next = await ben.state(version);
    expect(next.collections).toBeUndefined();
    expect(next.changes).toEqual({ put: [task('one', 'p', 'One, edited')], del: [{ c: 'tasks', id: 'two' }] });
    expect(await ben.state(next.version)).toEqual({ version: next.version, collections: null });
  });

  it('tells a browser that someone else saved in between', async () => {
    const { ana, ben } = await team();
    const mine = (await ana.apply(change(project('p')))).version;
    const other = await ben.apply(change(task('from ben')));
    expect(other.base).not.toBe((await ben.state('0.0.0')).version);
    const next = await ana.apply(change(task('from ana')));
    expect(next.base).not.toBe(mine);
    expect((await ana.state(mine)).changes.put.map((p) => p.d.id).sort()).toEqual(['from ana', 'from ben']);
  });

  it('hides a private project and everything in it from others', async () => {
    const { ana, ben, eva } = await team();
    await ana.apply(change(project('p', ['ana', 'eva']), task('secret'), { c: 'groups', d: { id: 'g', projectId: 'p' } }));
    expect((await ben.state()).collections).toMatchObject({ projects: [], tasks: [], groups: [] });
    expect((await eva.state()).collections.tasks).toHaveLength(1);
    expect((await ben.state('0.0.0')).changes).toBeUndefined();
  });

  it('refuses changes to a private project by someone who can’t see it', async () => {
    const { ana, ben } = await team();
    await ana.apply(change(project('p', ['ana']), task('secret'), project('open'), task('visible', 'open')));
    await ben.apply(change(project('p', ['ana', 'ben']))); // letting himself in
    await ben.apply(change(task('secret', 'open', 'Stolen'))); // moving a task out
    await ben.apply(change(task('planted', 'p'))); // putting one in
    await ben.apply(change(task('visible', 'p', 'Pushed in'))); // moving one in
    await ben.apply(remove('p', 'secret'));
    const { collections } = await ana.state();
    expect(collections.projects.find((p) => p.id === 'p').members).toEqual(['ana']);
    expect(collections.tasks.map((t) => [t.id, t.projectId, t.title]).sort()).toEqual([
      ['secret', 'p', 'secret'],
      ['visible', 'open', 'visible'],
    ]);
  });

  it('shows and hides a project’s older records when sharing changes', async () => {
    const { ana, ben } = await team();
    await ana.apply(change(project('p', ['ana']), task('old')));
    const before = (await ben.state()).version;
    expect((await ana.apply(change(project('p')))).base).toBeNull();
    const shared = await ben.state(before);
    expect(shared.collections.tasks).toHaveLength(1);
    await ana.apply(change(project('p', ['ana'])));
    expect((await ben.state(shared.version)).collections.tasks).toEqual([]);
  });

  it('takes a task off other people’s screens when it moves into a private project', async () => {
    const { ana, ben } = await team();
    await ana.apply(change(project('open'), project('p', ['ana']), task('t', 'open')));
    const { version } = await ben.state();
    expect((await ana.apply(change(patch('tasks', { id: 't', projectId: 'p' })))).base).toBeNull();
    expect((await ben.state(version)).collections.tasks).toEqual([]);
    expect((await ben.apply(change(patch('tasks', { id: 't', title: 'Too late' })))).refused).toEqual([{ c: 'tasks', id: 't' }]);
    expect((await ana.state()).collections.tasks).toEqual([{ id: 't', projectId: 'p', title: 't' }]);
  });

  it('doesn’t make everyone start over when a task moves between projects they all see', async () => {
    const { ana, ben } = await team();
    await ana.apply(change(project('one'), project('two'), task('t', 'one')));
    const { version } = await ben.state();
    expect((await ana.apply(change(patch('tasks', { id: 't', projectId: 'two' })))).base).not.toBeNull();
    expect((await ben.state(version)).changes.put).toEqual([task('t', 'two')]);
  });

  it('keeps a project private when someone edits it on a screen from before', async () => {
    const { ana, ben, eva } = await team();
    await ana.apply(change(project('p')));
    await ana.apply(change(patch('projects', { id: 'p', members: ['ana', 'eva'] })));
    await eva.apply(change(patch('projects', { id: 'p', name: 'Renamed' })));
    expect((await ana.state()).collections.projects).toEqual([{ id: 'p', name: 'Renamed', members: ['ana', 'eva'] }]);
    expect((await ben.apply(change(patch('projects', { id: 'p', members: null })))).refused).toEqual([{ c: 'projects', id: 'p' }]);
    expect((await ben.state()).collections.projects).toEqual([]);
  });

  it('shows updates to whoever sees their task, and to nobody else', async () => {
    const { ana, ben, eva } = await team();
    await ana.apply(change(project('p', ['ana', 'ben']), task('t'), update('u', 't')));
    await ben.apply(change(update('from ben', 't')));
    expect([await updatesOf(ana), await updatesOf(ben)]).toEqual([['from ben', 'u'], ['from ben', 'u']]);
    expect((await eva.state()).collections.updates).toEqual([]);
    expect((await eva.apply(change(patch('updates', { id: 'u', text: 'Changed' }), update('new', 't')))).refused).toEqual([{ c: 'updates', id: 'u' }, { c: 'updates', id: 'new' }]);
    await eva.apply({ put: [], del: [{ c: 'updates', id: 'u' }] });
    expect(await updatesOf(ana)).toEqual(['from ben', 'u']);
  });

  it('takes all updates along when their task moves to where others can’t see it, and back', async () => {
    const { ana, ben } = await team();
    await ana.apply(change(project('open'), project('p', ['ana']), task('t', 'open'), update('known', 't', 'open'), task('other', 'open'), update('stays', 'other', 'open')));
    await ben.apply(change(update('from ben', 't', 'open')));
    const { version } = await ben.state();
    // What Ana's browser sends when it hasn't heard of Ben's update yet.
    await ana.apply(change(patch('tasks', { id: 't', projectId: 'p' }), patch('updates', { id: 'known', projectId: 'p' })));
    const seen = (await ben.state(version)).collections;
    expect(seen.updates.map((u) => u.text)).toEqual(['stays']);
    expect(await updatesOf(ana)).toEqual(['from ben', 'known', 'stays']);
    await ana.apply(change(patch('tasks', { id: 't', projectId: 'open' })));
    expect(await updatesOf(ben)).toEqual(['from ben', 'known', 'stays']);
  });

  it('doesn’t move updates when their task isn’t moved either', async () => {
    const { ana, ben } = await team();
    await ana.apply(change(project('open'), project('p', ['ana']), task('t', 'open'), update('u', 't', 'open')));
    expect((await ben.apply(change(patch('tasks', { id: 't', projectId: 'p' })))).refused).toEqual([{ c: 'tasks', id: 't' }]);
    expect(await updatesOf(ben)).toEqual(['u']);
  });

  it('keeps an update on a task that moved before its old project was deleted, or was closed to the writer', async () => {
    const { ana, ben } = await team();
    await ana.apply(change(project('a'), project('b'), project('c'), task('t', 'a'), task('t2', 'b')));
    await ana.apply(change(patch('tasks', { id: 't', projectId: 'c' }), patch('tasks', { id: 't2', projectId: 'c' })));
    await ana.apply({ put: [patch('projects', { id: 'b', members: ['ana'] })], del: [{ c: 'projects', id: 'a' }] });
    // Ben was offline all that time. He still sees both tasks.
    expect((await ben.apply(change(update('one', 't', 'a'), update('two', 't2', 'b')))).refused).toEqual([]);
    expect([await updatesOf(ana), await updatesOf(ben)]).toEqual([['one', 'two'], ['one', 'two']]);
  });

  it('puts an update where its task is by now, unless the person writing can’t see that any more', async () => {
    const { ana, ben, eva } = await team();
    await ana.apply(change(project('open'), project('p', ['ana', 'eva']), task('t', 'open')));
    await ana.apply(change(patch('tasks', { id: 't', projectId: 'p' })));
    // Eva and Ben were offline all that time.
    const written = (id) => change(patch('tasks', { id: 't', updatedAt: 'now' }), update(id, 't', 'open'));
    expect((await eva.apply(written('from eva'))).refused).toEqual([]);
    expect((await ben.apply(written('from ben'))).refused).toEqual([{ c: 'tasks', id: 't' }]);
    expect(await updatesOf(ana)).toEqual(['from eva']);
    // That stays so when Ana goes on with the task.
    await ana.apply(change(patch('tasks', { id: 't', updatedAt: 'later' }), update('from ana', 't')));
    await ana.apply(change(project('p2', ['ana']), patch('tasks', { id: 't', projectId: 'p2' })));
    expect(await updatesOf(ana)).toEqual(['from ana', 'from eva']);
    // And when she goes back to a backup.
    await ana.restore(await ana.backup());
    expect(await updatesOf(ana)).toEqual(['from ana', 'from eva']);
  });

  it('takes updates along when a deleted task is brought back to where someone had it before it moved', async () => {
    const { ana, ben } = await team();
    await ana.apply(change(project('a'), project('b'), task('t', 'a'), update('known', 't', 'a')));
    await ben.apply(change(patch('tasks', { id: 't', projectId: 'b' }), update('from ben', 't', 'b')));
    // On Ana's screen the task is still in the first project.
    await ana.apply({ put: [], del: [{ c: 'tasks', id: 't' }, { c: 'updates', id: 'known' }] });
    await ana.apply(change(task('t', 'a'), update('known', 't', 'a')));
    expect(await updatesOf(ben)).toEqual(['from ben', 'known']);
    // An edit of a deleted task doesn't bring it back, so it moves nothing either.
    await ana.apply({ put: [], del: [{ c: 'tasks', id: 't' }] });
    await ana.apply(change(patch('tasks', { id: 't', projectId: 'b' })));
    expect((await ana.state()).collections.updates.map((u) => u.projectId)).toEqual(['a', 'a']);
  });

  // Right after many records were stored, the database doesn't know yet how many there are, and
  // could choose a way that takes minutes. An import or a backup does exactly this.
  it('takes a moment for thousands of updates at once', async () => {
    const { ana } = await team();
    const tasks = Array.from({ length: 300 }, (_, i) => task(`t${i}`));
    await ana.apply(change(project('p'), project('q'), ...tasks, ...Array.from({ length: 3000 }, (_, i) => update(`u${i}`, `t${i % 300}`))));
    await ana.apply(change(...tasks.map(({ d }) => patch('tasks', { id: d.id, projectId: 'q' }))));
    expect((await ana.state()).collections.updates.filter((u) => u.projectId === 'q')).toHaveLength(3000);
  }, 5000);

  it('brings back all updates when the deletion of their project is undone, also by a version that doesn’t know them', async () => {
    const { storage, ana, ben, eva } = await team();
    await ana.apply(change(project('p', ['ana', 'ben']), task('t'), update('from ana', 't')));
    await ben.apply(change(update('from ben', 't')));
    await ana.apply(remove('p', 't'));
    expect([await updatesOf(ana), await updatesOf(ben), (await eva.state()).collections.updates]).toEqual([[], [], []]);
    await storage.tidy();
    await ana.apply(change(project('p', ['ana', 'ben']), task('t')));
    expect(await updatesOf(ben)).toEqual(['from ana', 'from ben']);

    await ana.apply(remove('p', 't'));
    await database.query(`update daily_data set updated_at = now() - interval '25 hours' where data is null`);
    await storage.tidy();
    expect((await ana.state()).collections.updates).toEqual([]);
  });

  it('keeps updates a day for a task that was deleted without them, and then deletes them too', async () => {
    const { storage, ana, ben } = await team();
    const kept = async () => (await ana.state()).collections.updates.map((u) => u.id).sort();
    const known = [task('t'), update('known', 't')];
    const deletion = { put: [], del: [{ c: 'tasks', id: 't' }, { c: 'updates', id: 'known' }] };
    await ana.apply(change(project('p'), ...known, task('other'), update('stays', 'other')));
    await ben.apply(change(update('from ben', 't')));
    await ana.apply(deletion);
    await ben.apply(change(update('too late', 't')));
    await storage.tidy();
    expect(await updatesOf(ana)).toEqual(['stays']);
    await ana.apply(change(...known)); // Undo.
    expect(await updatesOf(ana)).toEqual(['from ben', 'known', 'stays', 'too late']);

    await ana.apply(deletion);
    const { version } = await ben.state();
    await database.query(`update daily_data set updated_at = now() - interval '25 hours' where id = 't'`);
    expect(await kept()).toEqual(['from ben', 'stays', 'too late']);
    await storage.tidy();
    expect(await kept()).toEqual(['stays']);
    // Browsers that have them hear that they are gone.
    expect((await ben.state(version)).changes).toEqual({ put: [], del: ['from ben', 'too late'].map((id) => ({ c: 'updates', id })) });
  });

  it('reveals nothing about a private project when it is deleted', async () => {
    const { ana, ben } = await team();
    await ana.apply(change(project('p', ['ana']), task('t')));
    const { version } = await ben.state();
    await ana.apply(remove('p', 't'));
    const seen = await ben.state(version);
    expect(seen.changes ?? seen.collections).toBeNull();
    const notice = { to: 'ben', d: { id: 'n', text: 'About a secret', projectId: 'p' } };
    expect((await ana.apply({ put: [], del: [], notify: [notice] })).notified).toEqual([]);
  });

  it('deletes everything in a deleted project, and brings it back on undo', async () => {
    const { ana, ben } = await team();
    await ana.apply(change(project('p', ['ana', 'ben']), task('known')));
    await ben.apply(change(task('added meanwhile')));
    await ana.apply(remove('p', 'known'));
    expect((await ben.state()).collections.tasks).toEqual([]);
    // An edit made offline doesn't bring a task back into a project that is gone...
    await ben.apply(change(task('added meanwhile', 'p', 'late edit')));
    expect((await ben.state()).collections.tasks).toEqual([]);
    // ...but undoing the deletion does bring back the project and its task.
    await ana.apply(change(project('p', ['ana', 'ben']), task('known')));
    expect(await titlesOf(ben)).toEqual(['known']);
  });

  it('keeps a task that was moved out of a project before that was deleted, also when both arrive together', async () => {
    const { ana, ben } = await team();
    await ana.apply(change(project('a'), project('b'), task('moved', 'a'), task('left there', 'a')));
    await ben.apply(change(task('added meanwhile', 'a')));
    // Ana did both without a connection, so the browser sends them as one.
    const { refused } = await ana.apply({ put: [patch('tasks', { id: 'moved', projectId: 'b' })], del: [{ c: 'projects', id: 'a' }, { c: 'tasks', id: 'left there' }] });
    expect([refused, await titlesOf(ana), await titlesOf(ben)]).toEqual([[], ['moved'], ['moved']]);
  });

  it('delivers notifications once, only to accounts that may see the project', async () => {
    const { ana, ben, eva } = await team();
    await ana.apply(change(project('p', ['ana', 'ben'])));
    const { version } = await ben.state();
    const notice = (to) => ({ to, d: { id: 'n1', text: 'Assigned to you', projectId: 'p', from: 'someone else', read: true } });
    const sent = await ana.apply({ put: [], del: [], notify: [notice('ben'), notice('eva'), notice('nobody')] });
    expect(sent.notified).toEqual(['ben']);
    expect((await ben.state(version)).changes.put).toEqual([{ c: 'inbox', d: { id: 'n1', text: 'Assigned to you', projectId: 'p', from: 'ana', read: false } }]);
    expect((await eva.state()).collections.inbox).toEqual([]);

    // Reading it sticks, even when the same change is delivered again.
    await ben.apply(change({ c: 'inbox', d: { id: 'n1', text: 'Assigned to you', read: true } }));
    expect((await ana.apply({ put: [], del: [], notify: [notice('ben')] })).notified).toEqual([]);
    expect(await ben.unread()).toEqual([]);
  });

  it('delivers no notification about a task to someone who can’t see where it is by now, or from someone who can’t', async () => {
    const { ana, ben, eva } = await team();
    await ana.apply(change(project('open'), project('p', ['ana', 'eva']), task('t', 'open')));
    const notice = (id, to) => ({ to, d: { id, text: 'Written where the task was', taskId: 't', projectId: 'open' } });
    expect((await eva.apply({ put: [], del: [], notify: [notice('n1', 'ben')] })).notified).toEqual(['ben']);
    await ana.apply(change(patch('tasks', { id: 't', projectId: 'p' })));
    expect((await eva.apply({ put: [], del: [], notify: [notice('n2', 'ben'), notice('n3', 'ana')] })).notified).toEqual(['ana']);
    expect((await ben.apply({ put: [], del: [], notify: [notice('n4', 'ana')] })).notified).toEqual([]);
  });

  it('leaves private projects of others alone when making a backup and going back to it', async () => {
    const { ana, ben } = await team();
    await ben.apply(change(project('bens', ['ben']), task('b1', 'bens')));
    await ana.apply(change(project('p'), task('a1')));
    const id = await ana.backup();
    expect((await ana.readBackup(id)).projects.map((p) => p.id)).toEqual(['p']);
    await expect(ben.readBackup(id)).rejects.toMatchObject({ status: 404 });

    await ana.apply(change(project('later')));
    await ana.restore(id);
    expect((await ben.state()).collections.projects.map((p) => p.id).sort()).toEqual(['bens', 'p']);
    expect((await ana.state()).collections.projects.map((p) => p.id)).toEqual(['p']);
  });

  it('erases a person’s own things and private projects, but not shared ones', async () => {
    const { storage, ana, ben } = await team();
    await ben.apply(change(project('p'), task('shared'), project('bens', ['ben']), task('b1', 'bens'), { c: 'activities', d: { id: 'x' } }));
    await storage.erase('ben');
    expect((await ana.state()).collections.tasks.map((t) => t.id)).toEqual(['shared']);
    const left = (await ben.state()).collections;
    expect([left.projects.length, left.activities.length]).toEqual([1, 0]);
    await expect(storage.erase(OWNER)).rejects.toMatchObject({ status: 400 });
  });

  it('takes an erased person off the projects they shared with others', async () => {
    const { storage, ana, ben, eva } = await team();
    await ben.apply(change(project('p', ['ben', 'eva']), task('t'), project('p2', ['ana', 'ben'])));
    await storage.erase('eva');
    expect((await ben.state()).collections.projects.map((p) => p.members.join()).sort()).toEqual(['ana,ben', 'ben']);
    await storage.erase('ben'); // Now nobody is left who could see p.
    expect((await ana.state()).collections.projects.map((p) => [p.id, p.members])).toEqual([['p2', ['ana']]]);
    expect(await database.query('select id from daily_data where project_id = $1', ['p'])).toEqual([]);
    expect((await eva.state()).collections.tasks).toEqual([]);
  });

  // Three people do random things to projects, tasks, updates and who may see them. Each follows along the
  // way a browser does, by asking what changed, and must always see what a new browser would.
  it.each([1, 2, 3, 4])('shows someone who follows along exactly what a new browser gets (run %i)', async (seed) => {
    let state = seed * 7919;
    const random = (n) => (state = (state * 48271) % 2147483647) % n;
    const pick = (list) => list[random(list.length)];
    const { ana, ben, eva } = await team();
    const people = [{ id: 'ana', store: ana }, { id: 'ben', store: ben }, { id: 'eva', store: eva }].map((p) => ({ ...p, version: null, seen: new Map() }));
    const projects = ['p1', 'p2', 'p3'];
    const tasks = ['t1', 't2', 't3', 't4', 't5'];
    const updates = ['u1', 'u2', 'u3', 'u4', 'u5', 'u6'];
    const members = (me) => pick([null, [me], [me, 'ana'].sort(), [me, 'eva'].sort()]);
    const something = (me) => {
      switch (random(12)) {
        case 0: return change({ c: 'projects', d: { id: pick(projects), name: String(random(100)), members: members(me) } });
        case 1: return change(patch('projects', { id: pick(projects), members: members(me) }));
        case 2: return change(patch('projects', { id: pick(projects), name: String(random(100)) }));
        case 3: return change(task(pick(tasks), pick(projects), String(random(100))));
        case 4: return change(patch('tasks', { id: pick(tasks), projectId: pick(projects) }));
        case 5: return change(patch('tasks', { id: pick(tasks), title: String(random(100)) }));
        case 6: return { put: [{ c: 'projects', d: { id: pick(projects), name: 'both', members: members(me) } }, patch('tasks', { id: pick(tasks), projectId: pick(projects) })], del: [{ c: 'tasks', id: pick(tasks) }] };
        case 7: case 8: return change(update(pick(updates), pick(tasks), pick(projects), String(random(100))));
        case 9: return change(patch('updates', { id: pick(updates), text: String(random(100)) }));
        case 10: return { put: [], del: [{ c: 'updates', id: pick(updates) }] };
        default: return { put: [], del: [{ c: random(3) ? 'tasks' : 'projects', id: random(3) ? pick(tasks) : pick(projects) }] };
      }
    };
    const plain = (collections) => new Map(['projects', 'tasks', 'updates'].flatMap((c) => collections[c].map((d) => [`${c}/${d.id}`, JSON.stringify(Object.entries(d).sort())])).sort());
    const read = (value) => value && Object.fromEntries(JSON.parse(value));
    /** Leaves out the updates that aren't with their task, the same as the app does. */
    const onScreen = (seen) => new Map([...seen].filter(([key, value]) => !key.startsWith('updates/') || read(seen.get(`tasks/${read(value).taskId}`))?.projectId === read(value).projectId).sort());
    for (let step = 0; step < 45; step++) {
      const { id, store } = pick(people);
      const changes = something(id);
      const { refused } = await store.apply(changes);
      const after = plain((await store.state()).collections);
      for (const { c, d } of changes.put) {
        expect(after.has(`${c}/${d.id}`) || refused.some((r) => r.id === d.id), 'saved or refused').toBe(true);
        // What someone writes on a task they see is there, also when that isn't where their browser thought.
        if (c === 'updates' && after.has(`tasks/${d.taskId}`) && !refused.length) expect(onScreen(after).has(`${c}/${d.id}`), 'with its task').toBe(true);
      }
      for (const person of people) {
        if (random(3) === 0) continue; // Not everyone looks every time.
        const next = await person.store.state(person.version);
        if (next.changes) {
          for (const x of next.changes.del) person.seen.delete(`${x.c}/${x.id}`);
          const put = (c) => next.changes.put.filter((p) => p.c === c).map((p) => p.d);
          for (const [key, value] of plain({ projects: put('projects'), tasks: put('tasks'), updates: put('updates') })) person.seen.set(key, value);
        } else if (next.collections) person.seen = plain(next.collections);
        person.version = next.version;
        expect(onScreen(person.seen), `${person.id} after step ${step}`).toEqual(onScreen(plain((await person.store.state()).collections)));
      }
    }
  });

  it('applies a batch completely or not at all', async () => {
    const { ana } = await team();
    const { version } = await ana.apply(change(task('keep')));
    // A record without an id violates the table's NOT NULL key, so the delete must roll back too.
    await expect(ana.apply({ del: [{ c: 'tasks', id: 'keep' }], put: [{ c: 'tasks', d: { title: 'no id' } }] })).rejects.toThrow();
    expect(await titlesOf(ana)).toEqual(['keep']);
    expect((await ana.state()).version).toBe(version);
  });

  it('sends everything again once deletions older than a browser’s version were tidied up', async () => {
    const { storage, ana } = await team();
    const { version } = await ana.apply(change(task('a'), task('b')));
    await ana.apply(remove('a'));
    await database.query(`update daily_data set updated_at = now() - interval '61 days' where data is null`);
    await storage.tidy();
    const late = await ana.state(version);
    expect(late.changes).toBeUndefined();
    expect(late.collections.tasks.map((t) => t.id)).toEqual(['b']);
  });
});

describe('accounts', () => {
  const open = async () => createPostgresStorage(await database.empty(), { today });
  const person = (id, extra = {}) => ({ id, login: `${id}@example.com`, name: id, role: 'member', password: 'hash', ...extra });
  const later = () => new Date(Date.now() + 60_000).toISOString();

  it('adds one owner only, and refuses a login that is taken', async () => {
    const { accounts } = await open();
    expect(await accounts.count()).toBe(0);
    const results = await Promise.all([accounts.addOwner(person('x', { role: 'admin' })), accounts.addOwner(person('y', { role: 'admin' }))]);
    expect(results.sort()).toEqual([false, true]);
    expect((await accounts.list()).map((a) => a.id)).toEqual([OWNER]);
    expect(await accounts.add(person('ben'))).toBe(true);
    expect(await accounts.add(person('ben2', { login: 'ben@example.com' }))).toBe(false);
    expect(await accounts.update(OWNER, { login: 'ben@example.com' })).toBe(false);
    expect(await accounts.update('ben', { name: 'Ben B.', seenAt: later() })).toBe(true);
    expect(await accounts.byId('ben')).toMatchObject({ name: 'Ben B.', disabled: false });
  });

  it('knows people by session until it ends, or the account is turned off or removed', async () => {
    const { accounts } = await open();
    await accounts.add(person('ben'));
    for (const id of ['s1', 's2', 's3']) await accounts.addSession({ id, userId: 'ben', expires: later() });
    await accounts.addSession({ id: 'old', userId: 'ben', expires: new Date(Date.now() - 1000).toISOString() });
    expect((await accounts.bySession('s1')).account.id).toBe('ben');
    expect(await accounts.bySession('old')).toBeNull();
    await accounts.removeSessionsOf('ben', 's1');
    expect(await accounts.bySession('s2')).toBeNull();
    await accounts.update('ben', { disabled: true });
    expect(await accounts.bySession('s1')).toBeNull();
    await accounts.update('ben', { disabled: false });
    expect(await accounts.bySession('s1')).not.toBeNull();
    await accounts.remove('ben');
    expect(await accounts.bySession('s1')).toBeNull();
  });

  it('finds an invited account by its link while it is valid', async () => {
    const { accounts } = await open();
    await accounts.add(person('new', { password: null, link: 'abc', linkExpires: later() }));
    expect((await accounts.byLink('abc')).id).toBe('new');
    await accounts.update('new', { linkExpires: new Date(Date.now() - 1000).toISOString() });
    expect(await accounts.byLink('abc')).toBeNull();
  });

  it('counts sign-in attempts by name, for the current time slot', async () => {
    const storage = await open();
    expect([await storage.countLogin('x', 1), await storage.countLogin('x', 1), await storage.countLogin('y', 1)]).toEqual([1, 2, 1]);
    await storage.clearLogins(['x']);
    expect([await storage.countLogin('x', 1), await storage.countLogin('y', 1)]).toEqual([1, 2]);
    expect(await storage.countLogin('y', 2)).toBe(1);
  });

  it('does some things only once', async () => {
    const storage = await open();
    expect([await storage.once('a'), await storage.once('a'), await storage.once('b')]).toEqual([true, false, true]);
  });

  it('remembers server settings and push subscriptions', async () => {
    const storage = await open();
    expect(await storage.config('keys', () => ({ made: 1 }))).toEqual({ made: 1 });
    expect(await storage.config('keys', () => ({ made: 2 }))).toEqual({ made: 1 });
    await storage.accounts.add(person('ben'));
    await storage.push.add('ben', 'https://push.example/1');
    await storage.push.add('ben', 'https://push.example/2');
    expect((await storage.push.of(['ben', 'other'])).sort()).toEqual(['https://push.example/1', 'https://push.example/2']);
    await storage.push.remove(['https://push.example/1']);
    expect(await storage.push.of(['ben'])).toEqual(['https://push.example/2']);
  });
});
