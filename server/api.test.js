import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { gzipSync } from 'node:zlib';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createApp } from './app.js';
import { createFileStorage } from './storage/file.js';
import { createStorageFromEnv } from './storage/index.js';
import { serve } from './test-client.js';
import { buildSeed } from '../src/lib/logic.ts';
import { toCollections } from '../src/lib/wire.ts';

const cleanups = [];
afterEach(async () => {
  while (cleanups.length) await cleanups.pop()();
  vi.unstubAllEnvs();
});

function tempDir() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'daily-test-'));
  cleanups.push(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

async function open(dir = tempDir()) {
  const server = await serve(createApp({ storage: createFileStorage(dir) }));
  cleanups.push(server.close);
  return server.client();
}

describe('API on your own computer, with file storage', () => {
  it('needs no sign-in, and stores, returns and deletes records', async () => {
    const dir = tempDir();
    const client = await open(dir);
    expect((await client.get('/session')).body).toEqual({
      accounts: false,
      user: { id: 'owner', name: '', login: '', role: 'admin' },
      setup: null,
      configError: null,
      maxFileBytes: null,
    });
    const put = [
      { c: 'tasks', d: { id: 't1', title: 'Write tests' } },
      { c: 'meta', d: { id: 'settings', weekStartsOn: 1 } },
    ];
    expect((await client.post('/batch', { put, del: [] })).status).toBe(200);
    let state = (await client.get('/state')).body;
    expect(state.collections.tasks).toEqual([{ id: 't1', title: 'Write tests' }]);
    expect(state.storage.kind).toBe('file');

    await client.post('/batch', { del: [{ c: 'tasks', id: 't1' }] });
    state = (await client.get('/state')).body;
    expect(state.collections.tasks).toEqual([]);

    const reopened = await createFileStorage(dir).open().state();
    expect(reopened.collections.meta).toEqual([{ id: 'settings', weekStartsOn: 1 }]);
  });

  it('answers "unchanged" to a browser that is up to date, and compresses what it does send', async () => {
    const client = await open();
    const notes = 'the same words again and again '.repeat(400);
    const saved = (await client.post('/batch', { put: [{ c: 'tasks', d: { id: 't1', notes } }] })).body;
    expect(saved).toEqual({ ok: true, base: expect.any(String), version: expect.any(String), refused: [] });
    expect((await client.get(`/state?since=${saved.version}`)).body).toEqual({ unchanged: true, version: saved.version });
    const behind = await client.get(`/state?since=${saved.base}`);
    expect(behind.headers.get('content-encoding')).toBe('gzip');
    expect(behind.body.collections.tasks[0].notes).toBe(notes);
  });

  it('accepts compressed changes', async () => {
    const client = await open();
    const put = Array.from({ length: 30 }, (_, i) => ({ c: 'tasks', d: { id: `t${i}`, notes: 'x'.repeat(100_000) } }));
    const res = await client.post('/batch', gzipSync(JSON.stringify({ put })), {
      'Content-Type': 'application/json',
      'Content-Encoding': 'gzip',
    });
    expect(res.status).toBe(200);
    expect((await client.get('/state')).body.collections.tasks).toHaveLength(30);
  });

  it('has no request that replaces everything, which a tab from before may still send', async () => {
    const client = await open();
    await client.post('/batch', { put: [{ c: 'tasks', d: { id: 't' } }] });
    expect((await client.post('/import', { collections: { tasks: [{ id: 'other' }] } })).status).toBe(404);
    expect((await client.get('/state')).body.collections.tasks).toEqual([{ id: 't' }]);
  });

  it('lists, downloads and restores backups', async () => {
    const client = await open();
    await client.post('/batch', { put: [{ c: 'projects', d: { id: 'p1', name: 'Old' } }] });
    const { id } = (await client.post('/backups')).body;
    await client.post('/batch', { put: [{ c: 'projects', d: { id: 'p2', name: 'New' } }], del: [{ c: 'projects', id: 'p1' }] });
    const { backups } = (await client.get('/backups')).body;
    const before = backups.find((b) => b.id === id);
    expect(before).toMatchObject({ kind: 'manual', counts: { projects: 1 } });
    expect((await client.get(`/backups/${before.id}`)).body.collections.projects).toEqual([{ id: 'p1', name: 'Old' }]);
    expect((await client.post(`/backups/${before.id}/restore`)).status).toBe(200);
    expect((await client.get('/state')).body.collections.projects).toEqual([{ id: 'p1', name: 'Old' }]);
    expect((await client.get(`/backups/${encodeURIComponent('../db.json')}`)).status).toBe(404);
  });

  it('knows every kind of record that the app stores', async () => {
    const client = await open();
    const kinds = Object.keys(toCollections(buildSeed('2026-11-03')));
    expect((await client.post('/batch', { put: kinds.map((c) => ({ c, d: { id: 'x' } })) })).status).toBe(200);
    const { collections } = (await client.get('/state')).body;
    expect(kinds.filter((c) => collections[c]?.length !== 1)).toEqual([]);
  });

  it('rejects unknown collections, bad ids and anything that isn’t JSON', async () => {
    const client = await open();
    expect((await client.post('/batch', { put: [{ c: 'secrets', d: { id: 'x' } }] })).status).toBe(400);
    expect((await client.post('/batch', { put: [{ c: 'tasks', d: { id: '../etc/passwd' } }] })).status).toBe(400);
    expect((await client.post('/batch', { put: 'not a list' })).status).toBe(400);
    expect((await client.post('/batch', { notify: [{ to: 'x' }] })).status).toBe(400);
    expect((await client.post('/batch', '{"put":[]}', { 'Content-Type': 'text/plain' })).status).toBe(415);
    expect((await client.post('/batch', '{not json')).status).toBe(400);
    // Nobody could open such a project, and without settings nobody could open anything.
    expect((await client.post('/batch', { put: [{ c: 'projects', d: { id: 'p', members: [] } }] })).status).toBe(400);
    expect((await client.post('/batch', { del: [{ c: 'meta', id: 'settings' }] })).status).toBe(400);
  });

  it('joins several changes of one record, and says which came too late', async () => {
    const client = await open();
    await client.post('/batch', { put: [{ c: 'tasks', d: { id: 't', title: 'Old', notes: '' } }] });
    const put = [
      { c: 'tasks', patch: true, d: { id: 't', title: 'New' } },
      { c: 'tasks', patch: true, d: { id: 't', notes: 'Too' } },
      { c: 'tasks', patch: true, d: { id: 'gone', title: 'Late' } },
      { c: 'tasks', d: { id: 'made', title: 'Made' } },
      { c: 'tasks', patch: true, d: { id: 'made', title: 'Made and changed' } },
    ];
    expect((await client.post('/batch', { put })).body.refused).toEqual([{ c: 'tasks', id: 'gone' }]);
    expect((await client.get('/state')).body.collections.tasks).toEqual([{ id: 't', title: 'New', notes: 'Too' }, { id: 'made', title: 'Made and changed' }]);
  });

  it('has no accounts, push or daily job to offer', async () => {
    const client = await open();
    for (const url of ['/accounts', '/push', '/unread']) expect((await client.get(url)).status).toBe(404);
    expect((await client.get('/cron/morning')).status).toBe(503);
  });
});

describe('Vercel function', () => {
  it('needs a database on Vercel instead of writing files', async () => {
    const storage = createStorageFromEnv({ dataDir: null, env: { VERCEL: '1' } });
    await expect(storage.open('x').state()).rejects.toMatchObject({ status: 503 });
    await expect(storage.accounts.count()).rejects.toMatchObject({ status: 503 });
  });

  it('explains what is missing instead of serving anything without a database', async () => {
    vi.stubEnv('VERCEL', '1');
    vi.stubEnv('DATABASE_URL', '');
    vi.stubEnv('POSTGRES_URL', '');
    const { default: handler } = await import('../api/index.js');
    const server = await serve(handler);
    cleanups.push(server.close);
    const client = server.client();
    expect((await client.get('/session')).body.configError).toMatch(/No database is connected/);
    expect((await client.get('/state')).status).toBe(401);
  });
});
