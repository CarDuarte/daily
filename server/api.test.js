import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { gzipSync } from 'node:zlib';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createApp } from './app.js';
import { createFileStorage } from './storage/file.js';
import { createStorageFromEnv } from './storage/index.js';
import { serve } from './test-client.js';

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
    expect(saved).toEqual({ ok: true, base: expect.any(String), version: expect.any(String) });
    expect((await client.get(`/state?since=${saved.version}`)).body).toEqual({ unchanged: true, version: saved.version });
    const behind = await client.get(`/state?since=${saved.base}`);
    expect(behind.headers.get('content-encoding')).toBe('gzip');
    expect(behind.body.collections.tasks[0].notes).toBe(notes);
  });

  it('accepts a compressed import larger than an ordinary request may be', async () => {
    const client = await open();
    const tasks = Array.from({ length: 60 }, (_, i) => ({ id: `t${i}`, notes: 'x'.repeat(100_000) }));
    const res = await client.post('/import', gzipSync(JSON.stringify({ collections: { tasks } })), {
      'Content-Type': 'application/json',
      'Content-Encoding': 'gzip',
    });
    expect(res.status).toBe(200);
    expect((await client.get('/state')).body.collections.tasks).toHaveLength(60);
  });

  it('lists, downloads and restores backups', async () => {
    const client = await open();
    await client.post('/batch', { put: [{ c: 'projects', d: { id: 'p1', name: 'Old' } }] });
    await client.post('/import', { collections: { projects: [{ id: 'p2', name: 'New' }] } });
    const { backups } = (await client.get('/backups')).body;
    const before = backups.find((b) => b.kind === 'before-import');
    expect((await client.get(`/backups/${before.id}`)).body.collections.projects).toEqual([{ id: 'p1', name: 'Old' }]);
    expect((await client.post(`/backups/${before.id}/restore`)).status).toBe(200);
    expect((await client.get('/state')).body.collections.projects).toEqual([{ id: 'p1', name: 'Old' }]);
    expect((await client.get(`/backups/${encodeURIComponent('../db.json')}`)).status).toBe(404);
  });

  it('rejects unknown collections, bad ids and anything that isn’t JSON', async () => {
    const client = await open();
    expect((await client.post('/batch', { put: [{ c: 'secrets', d: { id: 'x' } }] })).status).toBe(400);
    expect((await client.post('/batch', { put: [{ c: 'tasks', d: { id: '../etc/passwd' } }] })).status).toBe(400);
    expect((await client.post('/batch', { put: 'not a list' })).status).toBe(400);
    expect((await client.post('/batch', { notify: [{ to: 'x' }] })).status).toBe(400);
    expect((await client.post('/batch', '{"put":[]}', { 'Content-Type': 'text/plain' })).status).toBe(415);
    expect((await client.post('/batch', '{not json')).status).toBe(400);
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
