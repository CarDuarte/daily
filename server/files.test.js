// Files on tasks: what arrives, what is stored, who gets to open it, and when it is gone.
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { createApp } from './app.js';
import { folderBlobs, memoryBlobs, vercelBlobs } from './blobs.js';
import { createFiles } from './files.js';
import { createInProcessPostgres } from './in-process-postgres.js';
import { createFileStorage } from './storage/file.js';
import { createPostgresStorage } from './storage/postgres.js';
import { serve } from './test-client.js';

const database = createInProcessPostgres();
beforeAll(() => database.empty(), 30_000);
afterAll(() => database.close());

const cleanups = [];
afterEach(async () => {
  while (cleanups.length) await cleanups.pop()();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const PASSWORD = 'correct horse battery';
const task = (id, projectId = 'open') => ({ c: 'tasks', d: { id, projectId, title: id } });
const project = (id, members = null) => ({ c: 'projects', d: { id, name: id, members } });
const patch = (c, d) => ({ c, d, patch: true });

/** Adds a file the way the browser does. */
async function add(client, taskId, name, bytes) {
  const { status, body } = await client.post('/files', { taskId, name, size: bytes.length });
  if (status !== 200) return { status, body };
  for (let i = 0; i * body.partBytes < bytes.length; i++) {
    const part = bytes.subarray(i * body.partBytes, (i + 1) * body.partBytes);
    const sent = await client.post(`/files/${body.id}/parts/${i}`, part, { 'Content-Type': 'application/octet-stream' });
    if (sent.status !== 200) return { ...sent, id: body.id };
  }
  return { ...(await client.post(`/files/${body.id}/finish`)), id: body.id };
}
const filesOf = async (client, id) => (await client.get('/state')).body.collections.tasks.find((t) => t.id === id)?.files;
const read = async (client, id) => {
  const res = await client.open(`/files/${id}`);
  return res.ok ? Buffer.from(await res.arrayBuffer()) : res.status;
};

async function team({ blobs = memoryBlobs() } = {}) {
  const storage = createPostgresStorage(await database.empty());
  const server = await serve(createApp({ storage, blobs, setupCode: 'a long setup code', publicDeployment: true, passwordCost: { N: 2 ** 10, r: 8, p: 1 } }));
  cleanups.push(server.close);
  const [ana, ben, visitor] = [server.client(), server.client(), server.client()];
  await ana.post('/setup', { code: 'a long setup code', name: 'Ana', login: 'ana@example.com', password: PASSWORD });
  const { body } = await ana.post('/accounts', { name: 'Ben', login: 'ben@example.com', role: 'member' });
  await ben.post('/welcome', { token: body.token, password: PASSWORD });
  await ana.post('/batch', { put: [project('open'), project('secret', ['owner']), task('t'), task('s', 'secret')] });
  return { storage, blobs, ana, ben, benId: body.account.id, visitor, tidy: () => createFiles({ storage, blobs }).tidy() };
}

async function alone() {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'daily-files-'));
  cleanups.push(() => fs.rmSync(folder, { recursive: true, force: true }));
  const clock = { now: Date.now() };
  const storage = createFileStorage(folder, { now: () => clock.now });
  const blobs = folderBlobs(folder);
  const server = await serve(createApp({ storage, blobs }));
  cleanups.push(server.close);
  const me = server.client();
  await me.post('/batch', { put: [project('open'), task('t')] });
  return { folder, clock, storage, me, tidy: () => createFiles({ storage, blobs }).tidy() };
}

describe('a file on a task', () => {
  it('arrives in parts and comes back exactly, with its name', async () => {
    const { ana } = await team();
    const bytes = crypto.randomBytes(9_000_001);
    const name = 'Informe médico “final” 100%.pdf';
    const added = await add(ana, 't', name, bytes);
    expect(added.status).toBe(200);
    expect(await filesOf(ana, 't')).toEqual([{ id: added.id, name, size: bytes.length, by: 'owner', addedAt: expect.stringMatching(/^\d{4}-.*Z$/) }]);
    const res = await ana.open(`/files/${added.id}`);
    expect(Buffer.from(await res.arrayBuffer()).equals(bytes)).toBe(true);
    expect(res.headers.get('content-length')).toBe('9000001');
    expect(res.headers.get('content-disposition')).toBe(`inline; filename="Informe m_dico _final_ 100_.pdf"; filename*=UTF-8''Informe%20m%C3%A9dico%20%E2%80%9Cfinal%E2%80%9D%20100%25.pdf`);
  });

  it('is told to others like any change, without its key', async () => {
    const { ana, ben } = await team();
    const { version } = (await ben.get('/state')).body;
    const added = await add(ana, 't', 'plan.txt', Buffer.from('hello'));
    const news = (await ben.get(`/state?since=${version}`)).body;
    expect(news.changes.put.map((p) => [p.d.id, p.d.files.map((f) => f.id)])).toEqual([['t', [added.id]]]);
    expect(JSON.stringify(news)).not.toMatch(/key/i);
    expect(await read(ben, added.id)).toEqual(Buffer.from('hello'));
  });

  it('is stored encrypted, under an id instead of its name', async () => {
    const { ana, blobs } = await team();
    const secret = 'Passport number 12345678 '.repeat(200);
    await add(ana, 't', 'passport.txt', Buffer.from(secret));
    const [[place, bytes]] = blobs.kept;
    expect(place).toMatch(/^files\/[0-9a-f-]{36}\/0$/);
    expect(bytes.includes('Passport')).toBe(false);
    // The same content looks different each time, so nobody can tell that two files are the same.
    await add(ana, 't', 'passport.txt', Buffer.from(secret));
    expect([...blobs.kept.values()][1].equals(bytes)).toBe(false);
  });

  it('isn’t shown when someone changed or swapped what is stored', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const { ana, blobs } = await team();
    const one = await add(ana, 't', 'one.txt', Buffer.from('one'));
    const two = await add(ana, 't', 'two.txt', Buffer.from('two'));
    blobs.kept.set(`files/${one.id}/0`, blobs.kept.get(`files/${two.id}/0`));
    expect(await read(ana, one.id)).toBe(500);
    blobs.kept.delete(`files/${two.id}/0`);
    expect(await read(ana, two.id)).toBe(404);
    const long = await add(ana, 't', 'long.bin', crypto.randomBytes(8_000_000));
    const [first, second] = [0, 1].map((i) => blobs.kept.get(`files/${long.id}/${i}`));
    blobs.kept.set(`files/${long.id}/0`, second).set(`files/${long.id}/1`, first);
    expect(await read(ana, long.id)).toBe(500);
  });

  it('can only be shown in the browser when it is harmless there', async () => {
    const { ana } = await team();
    const kinds = {};
    const others = ['c.html', 'd.svg', 'e.js', 'f.docx', 'no ending', 'x.constructor', 'x.__proto__'];
    for (const name of ['a.PDF', 'b.jpg', ...others]) {
      const { id } = await add(ana, 't', name, Buffer.from('<script>alert(1)</script>'));
      const { headers } = await ana.open(`/files/${id}`);
      kinds[name] = `${headers.get('content-disposition').split(';')[0]} ${headers.get('content-type')}`;
      expect(headers.get('x-content-type-options')).toBe('nosniff');
      expect(headers.get('cache-control')).toBe('private, no-store');
      expect(headers.get('content-security-policy')).toMatch(/default-src 'none'/);
    }
    expect(kinds).toEqual({
      'a.PDF': 'inline application/pdf',
      'b.jpg': 'inline image/jpeg',
      ...Object.fromEntries(others.map((name) => [name, 'attachment application/octet-stream'])),
    });
    const [pdf] = await filesOf(ana, 't');
    expect((await ana.open(`/files/${pdf.id}?download`)).headers.get('content-disposition')).toMatch(/^attachment/);
  });

  it('gets a clean name', async () => {
    const { ana } = await team();
    for (const name of ['..\\..\\etc/passwd', 'invoice\u202Efdp.exe', `${'x'.repeat(300)}.docx`]) await add(ana, 't', name, Buffer.from('x'));
    const names = (await filesOf(ana, 't')).map((f) => f.name);
    expect(names.slice(0, 2)).toEqual(['passwd', 'invoicefdp.exe']);
    expect([names[2].length, names[2].slice(-5)]).toEqual([150, '.docx']);
    expect((await ana.post('/files', { taskId: 't', name: '/', size: 1 })).status).toBe(400);
  });
});

describe('who can open a file', () => {
  it('is only someone signed in who sees the task', async () => {
    const { ana, ben, visitor } = await team();
    const secret = await add(ana, 's', 'salaries.txt', Buffer.from('secret'));
    expect([await read(ana, secret.id), await read(ben, secret.id), await read(visitor, secret.id)]).toEqual([Buffer.from('secret'), 404, 401]);
    // To Ben it looks the same as a file that never existed.
    const [hidden, unknown] = await Promise.all([ben.get(`/files/${secret.id}`), ben.get(`/files/${crypto.randomUUID()}`)]);
    expect(hidden.body).toEqual(unknown.body);
    for (const action of ['remove', 'restore', 'finish']) expect((await ben.post(`/files/${secret.id}/${action}`)).status).toBeGreaterThanOrEqual(400);
    expect((await add(ben, 's', 'planted.txt', Buffer.from('x'))).status).toBe(404);
    expect(await filesOf(ana, 's')).toHaveLength(1);
  });

  it('changes at once with who sees the task', async () => {
    const { ana, ben } = await team();
    const { id } = await add(ana, 't', 'draft.txt', Buffer.from('draft'));
    expect(await read(ben, id)).toEqual(Buffer.from('draft'));
    await ana.post('/batch', { put: [patch('tasks', { id: 't', projectId: 'secret' })] }); // moved to a private project
    expect(await read(ben, id)).toBe(404);
    await ana.post('/batch', { put: [patch('tasks', { id: 't', projectId: 'open' })] });
    expect(await read(ben, id)).toEqual(Buffer.from('draft'));
    await ana.post('/batch', { put: [patch('projects', { id: 'open', members: ['owner'] })] }); // or the project became private
    expect(await read(ben, id)).toBe(404);
  });

  it('can’t be widened by listing a file on another task', async () => {
    const { ana, ben, benId } = await team();
    const { id } = await add(ana, 't', 'draft.txt', Buffer.from('draft'));
    const [file] = await filesOf(ben, 't');
    await ben.post('/batch', { put: [project('bens', [benId]), { c: 'tasks', d: { id: 'b', projectId: 'bens', title: 'mine', files: [file] } }] });
    await ben.post('/batch', { put: [patch('tasks', { id: 'b', files: [file] })] });
    await ana.post('/batch', { put: [patch('projects', { id: 'open', members: ['owner'] })] });
    expect(await filesOf(ben, 'b')).toBeUndefined();
    expect(await read(ben, id)).toBe(404);
  });

  it('doesn’t include someone who makes the task again after going back to a backup took it away', async () => {
    const { ana, ben, benId, tidy } = await team();
    await ana.post('/batch', { del: [{ c: 'projects', id: 'secret' }] });
    const { id: earlier } = (await ana.post('/backups')).body; // From when there was no such task.
    await ana.post('/batch', { put: [project('secret', ['owner']), task('s', 'secret')] });
    // Ben knows the ids from a time when he could see them.
    const { id } = await add(ana, 's', 'salaries.txt', Buffer.from('secret'));
    await ana.post(`/backups/${earlier}/restore`);
    const mine = await ben.post('/batch', { put: [project('bens', [benId]), task('s', 'bens')] });
    expect(mine.body.refused).toEqual([{ c: 'tasks', id: 's' }]);
    expect((await ben.post('/batch', { put: [project('secret', [benId])] })).body.refused).toHaveLength(1);
    expect(await read(ben, id)).toBe(404);
    await tidy();
    const { backups } = (await ana.get('/backups')).body;
    await ana.post(`/backups/${backups.find((b) => b.kind === 'before-restore').id}/restore`);
    expect([await read(ana, id), await read(ben, id)]).toEqual([Buffer.from('secret'), 404]);
  });

  it('isn’t widened by going back to when a project was still open to everyone', async () => {
    const { ana, ben } = await team();
    const backup = (await ana.post('/backups')).body.id;
    await ana.post('/batch', { put: [patch('projects', { id: 'open', members: ['owner'] })] });
    const { id } = await add(ana, 't', 'diagnosis.txt', Buffer.from('secret'));
    const answers = async () => [await read(ana, id), await read(ben, id)];
    await ana.post(`/backups/${backup}/restore`);
    expect(await answers()).toEqual([Buffer.from('secret'), 404]);
    await ana.post('/batch', { del: [{ c: 'projects', id: 'open' }] });
    await ana.post(`/backups/${backup}/restore`);
    expect(await answers()).toEqual([Buffer.from('secret'), 404]);
    // One that is open now doesn't close either, unless it was private then.
    await ana.post('/batch', { put: [patch('projects', { id: 'open', members: null })] });
    await ana.post(`/backups/${backup}/restore`);
    expect(await answers()).toEqual([Buffer.from('secret'), Buffer.from('secret')]);
  });

  it('is somebody: a project can’t be made private for accounts that don’t exist', async () => {
    const { ana } = await team();
    for (const change of [project('p', ['nobody']), patch('projects', { id: 'open', members: ['nobody'] })]) {
      expect((await ana.post('/batch', { put: [change] })).body.refused).toHaveLength(1);
    }
  });

  it('can’t be probed: a file one can’t see answers and behaves like one that doesn’t exist', async () => {
    const { ana, ben } = await team();
    const { id } = await add(ana, 's', 'salaries.txt', Buffer.from('secret'));
    const before = (await ben.get('/state')).body.version;
    for (const action of ['remove', 'restore', 'finish']) await ben.post(`/files/${id}/${action}`);
    expect((await ben.get('/state')).body.version).toBe(before);
  });

  it('doesn’t include someone else while it is still arriving', async () => {
    const { ana, ben } = await team();
    const { body } = await ana.post('/files', { taskId: 't', name: 'x.txt', size: 1 });
    const part = () => ben.post(`/files/${body.id}/parts/0`, Buffer.from('y'), { 'Content-Type': 'application/octet-stream' });
    expect((await part()).status).toBe(404);
    expect((await ben.post(`/files/${body.id}/finish`)).status).toBe(409);
    expect(await read(ana, body.id)).toBe(404); // It isn't complete yet, not even for her.
  });
});

describe('what is accepted', () => {
  it('is up to 25 MB, and only what was announced', async () => {
    const { ana } = await team();
    expect((await ana.post('/files', { taskId: 't', name: 'a', size: 25_000_001 })).status).toBe(413);
    for (const size of [0, -1, 1.5, '5', null]) expect((await ana.post('/files', { taskId: 't', name: 'a', size })).status).toBe(400);
    const { body } = await ana.post('/files', { taskId: 't', name: 'a', size: 4_000_010 });
    const send = (index, bytes) => ana.post(`/files/${body.id}/parts/${index}`, Buffer.alloc(bytes), { 'Content-Type': 'application/octet-stream' });
    expect((await send(1, 11)).status).toBe(400);
    expect((await send(2, 10)).status).toBe(400);
    expect((await send(0, 4_000_001)).status).toBe(413);
    expect((await send(1, 10)).status).toBe(200);
    expect((await ana.post(`/files/${body.id}/finish`)).status).toBe(409); // the first part is missing
    await send(0, 4_000_000);
    // Both are sent twice when an answer gets lost.
    await send(0, 4_000_000);
    for (let i = 0; i < 2; i++) expect((await ana.post(`/files/${body.id}/finish`)).status).toBe(200);
    expect(await filesOf(ana, 't')).toHaveLength(1);
  });

  const limited = (room) => team({ blobs: { ...memoryBlobs(), room: { bytes: 1e9, uploads: 1e9, reads: 1e9, bytesRead: 1e9, ...room } } });
  const announce = (client, size = 1) => client.post('/files', { taskId: 't', name: 'x', size });
  const send = (client, { body }, bytes = Buffer.alloc(1)) => client.post(`/files/${body.id}/parts/0`, bytes, { 'Content-Type': 'application/octet-stream' });

  it('stops before the free storage would be locked: by size, uploads, reads and bytes read', async () => {
    const full = await limited({ bytes: 100 });
    await add(full.ana, 't', 'a', Buffer.alloc(90));
    expect((await announce(full.ana, 11)).body.error).toMatch(/storage is full/);
    expect((await announce(full.ana, 10)).status).toBe(200);

    const busy = await limited({ uploads: 2 });
    for (let i = 0; i < 2; i++) await add(busy.ana, 't', 'a', Buffer.alloc(1));
    expect(await send(busy.ana, await announce(busy.ana))).toMatchObject({ status: 429, body: { error: expect.stringMatching(/last month/) } });
    await database.query('update daily_file_use set day = day - 31');
    expect((await add(busy.ana, 't', 'a', Buffer.alloc(1))).status).toBe(200);

    for (const room of [{ reads: 2 }, { bytesRead: 9 }]) {
      const { ana } = await limited(room);
      const { id } = await add(ana, 't', 'a.txt', Buffer.from('1234'));
      expect([await read(ana, id), await read(ana, id), await read(ana, id)]).toEqual([Buffer.from('1234'), Buffer.from('1234'), 429]);
    }
  });

  it('counts every upload, also of the same part again', async () => {
    const { ana } = await limited({ uploads: 3 });
    const file = await announce(ana);
    const answers = [];
    for (let i = 0; i < 4; i++) answers.push((await send(ana, file)).status);
    expect(answers).toEqual([200, 200, 200, 429]);
  });

  it('holds when many files are announced at the same moment', async () => {
    const { ana, ben } = await limited({ bytes: 100 });
    const answers = await Promise.all(Array.from({ length: 10 }, (_, i) => announce(i % 2 ? ana : ben, 40)));
    expect(answers.filter((a) => a.status === 200)).toHaveLength(2);
  });

  it('isn’t used up by someone who only announces files, or whose uploads break off', async () => {
    const { ana, ben } = await limited({ bytes: 100 });
    for (let i = 0; i < 12; i++) await announce(ben, 15); // 180 in all, but the oldest make room
    expect((await add(ana, 't', 'a', Buffer.alloc(25))).status).toBe(200);
  });

  it('is removed again when the file was given up while a part was on its way', async () => {
    const blobs = memoryBlobs();
    const { ana } = await team({ blobs });
    const file = await announce(ana);
    const { put } = blobs;
    blobs.put = async (...args) => {
      await put(...args);
      await database.query('update daily_files set key = null, info = null');
    };
    expect((await send(ana, file)).status).toBe(404);
    expect(blobs.kept.size).toBe(0);
  });

  it('says so in plain words when the file storage fails, without its details', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    const { ben } = await team({ blobs: { ...memoryBlobs(), put: async () => { throw new Error('token vercel_blob_rw_123 rejected'); } } });
    const failed = await add(ben, 't', 'a', Buffer.from('x'));
    expect([failed.status, failed.body.error]).toEqual([502, expect.not.stringMatching(/vercel_blob/)]);
    expect(log).toHaveBeenCalled();
  });

  it('is nothing when there is nowhere to keep files', async () => {
    const storage = createPostgresStorage(await database.empty());
    const server = await serve(createApp({ storage, setupCode: 'a long setup code', publicDeployment: true }));
    cleanups.push(server.close);
    expect((await server.client().get('/session')).body.maxFileBytes).toBeNull();
  });
});

describe('a deleted file', () => {
  const daysPass = (days) => database.query(`update daily_files set removed_at = removed_at - $1::int * interval '1 day', added_at = added_at - $1::int * interval '1 day'`, [days])
    .then(() => database.query(`update daily_data set updated_at = updated_at - $1::int * interval '1 day'`, [days]));

  it('can be brought back for a day, and then is gone for good', async () => {
    const { ana, ben, blobs, tidy } = await team();
    const { id } = await add(ana, 't', 'draft.txt', Buffer.from('draft'));
    expect((await ben.post(`/files/${id}/remove`)).status).toBe(200);
    expect([await filesOf(ana, 't'), await read(ana, id)]).toEqual([[], 404]);
    await tidy();
    expect((await ana.post(`/files/${id}/restore`)).status).toBe(200);
    expect(await read(ana, id)).toEqual(Buffer.from('draft'));

    await ana.post(`/files/${id}/remove`);
    await daysPass(2);
    expect(await tidy()).toBe(1);
    expect(blobs.kept.size).toBe(0);
    expect(await database.query('select * from daily_files')).toEqual([]);
    expect((await ana.post(`/files/${id}/restore`)).status).toBe(404);
  });

  it('comes back when deleting its task or project is undone, until the day is over', async () => {
    const { ana, blobs, tidy } = await team();
    const { id } = await add(ana, 't', 'draft.txt', Buffer.from('draft'));
    await ana.post('/batch', { del: [{ c: 'projects', id: 'open' }] });
    expect(await read(ana, id)).toBe(404);
    await tidy();
    await ana.post('/batch', { put: [project('open'), task('t')] });
    expect((await filesOf(ana, 't')).map((f) => f.id)).toEqual([id]);
    expect(await read(ana, id)).toEqual(Buffer.from('draft'));

    await ana.post('/batch', { del: [{ c: 'tasks', id: 't' }] });
    await daysPass(2);
    await tidy();
    expect(blobs.kept.size).toBe(0);
    await ana.post('/batch', { put: [task('t')] });
    expect(await filesOf(ana, 't')).toBeUndefined();
  });

  it('loses its key even when the storage can’t be reached, and its contents the next day', async () => {
    const blobs = memoryBlobs();
    const { ana, tidy } = await team({ blobs });
    const { id } = await add(ana, 't', 'draft.txt', Buffer.from('draft'));
    await ana.post(`/files/${id}/remove`);
    await daysPass(2);
    const { remove } = blobs;
    blobs.remove = async () => { throw new Error('unreachable'); };
    await expect(tidy()).rejects.toThrow();
    expect(await database.query('select key from daily_files')).toEqual([{ key: null }]);
    blobs.remove = remove;
    await tidy();
    expect(blobs.kept.size).toBe(0);
    expect(await tidy()).toBe(0);
  });

  it('is unreadable at the first daily job, however many there are and whatever the storage does', async () => {
    const blobs = memoryBlobs();
    const { ana, tidy } = await team({ blobs });
    await ana.post('/files', { taskId: 't', name: 'x', size: 1 }); // makes the table
    await database.query(`insert into daily_files (id, task_id, info, key, size, parts, ready, added_by, removed_at)
      select lpad(n::text, 5, '0'), 't', '{}', 'key', 1, 1, true, 'owner', now() - interval '2 days' from generate_series(1, 250) as n`);
    for (let n = 1; n <= 250; n++) await blobs.put(`files/${String(n).padStart(5, '0')}/0`, Buffer.alloc(1));
    const { remove } = blobs;
    // One of the three batches fails; the others go on.
    blobs.remove = async (names) => (names.includes('files/00001/0') ? Promise.reject(new Error('unreachable')) : remove(names));
    await expect(tidy()).rejects.toThrow('unreachable');
    expect(await database.query('select count(*)::int as n from daily_files where key is not null and ready')).toEqual([{ n: 0 }]);
    expect(blobs.kept.size).toBe(100);
    blobs.remove = remove;
    expect(await tidy()).toBe(100);
    expect(blobs.kept.size).toBe(0);
  });

  it('isn’t erased when it is brought back just before the daily job', async () => {
    const { ana, tidy } = await team();
    const { id } = await add(ana, 't', 'draft.txt', Buffer.from('draft'));
    await ana.post(`/files/${id}/remove`);
    await daysPass(2);
    await ana.post(`/files/${id}/restore`);
    expect(await tidy()).toBe(0);
    expect(await read(ana, id)).toEqual(Buffer.from('draft'));
  });

  it('leaves no name behind, in backups neither', async () => {
    const { ana, tidy } = await team();
    const { id } = await add(ana, 't', 'Passport of Maria.pdf', Buffer.from('x'));
    await ana.post('/backups');
    await ana.post(`/files/${id}/remove`);
    await daysPass(2);
    await tidy();
    const tables = await Promise.all(['daily_data', 'daily_files', 'daily_backups'].map((t) => database.query(`select * from ${t}`)));
    expect(JSON.stringify(tables)).not.toMatch(/Maria/);
  });

  it('goes with the last account that could see it, also when others on the list are long gone', async () => {
    const { ana, ben, benId, blobs, tidy } = await team();
    const { body } = await ana.post('/accounts', { name: 'Carl', login: 'carl@example.com', role: 'admin' });
    const carl = ana; // Only the ids matter here.
    const carlId = body.account.id;
    await ben.post('/batch', { put: [project('both', [benId, carlId].sort()), task('b', 'both')] });
    await add(ben, 'b', 'medical.txt', Buffer.from('medical'));
    for (const id of [benId, carlId]) {
      await carl.post(`/accounts/${id}`, { disabled: true });
      // An old list comes back with someone who isn't there any more, as after a restored backup.
      if (id === carlId) await database.query(`update daily_data set members = $1::jsonb where id = 'both'`, [JSON.stringify([benId, carlId])]);
      expect((await carl.post(`/accounts/${id}/delete`)).status).toBe(200);
    }
    expect(await database.query("select id from daily_data where id in ('both', 'b') and data is not null")).toEqual([]);
    await tidy();
    expect(blobs.kept.size).toBe(0);
  });

  it('goes with the account of the only person who could see it, at once', async () => {
    const { ana, ben, benId, blobs, tidy } = await team();
    await ben.post('/batch', { put: [project('bens', [benId]), task('b', 'bens')] });
    await add(ben, 'b', 'diary.txt', Buffer.from('dear diary'));
    await add(ana, 't', 'stays.txt', Buffer.from('stays'));
    await ana.post(`/accounts/${benId}`, { disabled: true });
    expect((await ana.post(`/accounts/${benId}/delete`)).status).toBe(200);
    expect((await database.query('select count(*)::int as n from daily_files where key is not null'))[0].n).toBe(1);
    expect(await tidy()).toBe(1);
    expect(blobs.kept.size).toBe(1);
  });

  it('includes one that never arrived completely', async () => {
    const { ana, blobs, tidy } = await team();
    const { body } = await ana.post('/files', { taskId: 't', name: 'a', size: 4_000_010 });
    await ana.post(`/files/${body.id}/parts/1`, Buffer.alloc(10), { 'Content-Type': 'application/octet-stream' });
    expect(await tidy()).toBe(0);
    await daysPass(2);
    expect(await tidy()).toBe(1);
    expect(blobs.kept.size).toBe(0);
  });

  it('stays with its task through a restored backup', async () => {
    const { ana } = await team();
    const { id } = await add(ana, 't', 'draft.txt', Buffer.from('draft'));
    const backup = (await ana.post('/backups')).body.id;
    await ana.post('/batch', { del: [{ c: 'tasks', id: 't' }] });
    await ana.post(`/backups/${backup}/restore`);
    expect(await read(ana, id)).toEqual(Buffer.from('draft'));
    // What a browser lists as files by itself doesn't count.
    await ana.post('/batch', { put: [{ c: 'tasks', d: { id: 'other', projectId: 'open', files: [{ id: 'x', name: 'x', size: 1 }] } }] });
    expect(await filesOf(ana, 'other')).toBeUndefined();
  });
});

describe('files on your own computer', () => {
  it('work the same, next to the data', async () => {
    const { folder, clock, me, tidy } = await alone();
    const bytes = crypto.randomBytes(4_500_000);
    const { id } = await add(me, 't', 'scan.png', bytes);
    expect((await filesOf(me, 't'))[0]).toMatchObject({ id, name: 'scan.png', size: 4_500_000, by: null });
    expect((await read(me, id)).equals(bytes)).toBe(true);
    expect(fs.readdirSync(path.join(folder, 'files', id)).sort()).toEqual(['0', '1']);
    expect(fs.readFileSync(path.join(folder, 'db.json'), 'utf8')).not.toMatch(/"key"/);
    const { id: backup } = (await me.post('/backups')).body;
    expect(fs.readFileSync(path.join(folder, 'backups', backup), 'utf8')).not.toMatch(/scan\.png/);
    await me.post(`/backups/${backup}/restore`);
    expect((await read(me, id)).equals(bytes)).toBe(true);

    await me.post(`/files/${id}/remove`);
    expect(await filesOf(me, 't')).toEqual([]);
    await me.post(`/files/${id}/restore`);
    await me.post('/batch', { del: [{ c: 'tasks', id: 't' }] });
    expect(await read(me, id)).toBe(404);
    await tidy(); // notices that the task is gone
    await me.post('/batch', { put: [task('t')] });
    expect(await filesOf(me, 't')).toHaveLength(1);
    await me.post('/batch', { del: [{ c: 'tasks', id: 't' }] });
    await tidy();
    clock.now += 2 * 24 * 60 * 60 * 1000;
    expect(await tidy()).toBe(1);
    expect(fs.readdirSync(path.join(folder, 'files'))).toEqual(['index.json']);
  });
});

describe('Vercel Blob', () => {
  it('is always asked for private access, and never for a kept copy', async () => {
    vi.stubEnv('BLOB_READ_WRITE_TOKEN', 'vercel_blob_rw_store1_secret');
    const calls = [];
    vi.stubGlobal('fetch', async (url, options = {}) => {
      const headers = Object.fromEntries(new Headers(options.headers));
      calls.push({ url: String(url), method: options.method, headers, body: options.body });
      if (options.method === 'PUT') return Response.json({ url: 'https://store1.private.blob.vercel-storage.com/files/a/0', downloadUrl: 'x', pathname: 'files/a/0', contentType: 'application/octet-stream', contentDisposition: 'x' });
      return options.method === 'GET' ? new Response('sealed') : Response.json({});
    });
    const blobs = vercelBlobs();
    await blobs.put('files/a/0', Buffer.from('sealed'));
    expect((await blobs.get('files/a/0')).toString()).toBe('sealed');
    await blobs.remove(['files/a/0', 'files/a/1']);
    const [put, get, remove] = calls;
    expect(new URL(put.url).searchParams.get('pathname')).toBe('files/a/0');
    expect(put.headers).toMatchObject({ 'x-vercel-blob-access': 'private', 'x-add-random-suffix': '0', 'x-allow-overwrite': '1', 'x-cache-control-max-age': '60' });
    expect(get.url).toBe('https://store1.private.blob.vercel-storage.com/files/a/0?cache=0');
    expect(get.headers.authorization).toBe('Bearer vercel_blob_rw_store1_secret');
    expect(JSON.parse(remove.body)).toEqual({ urls: ['files/a/0', 'files/a/1'] });
    vi.unstubAllEnvs();
  });
});
