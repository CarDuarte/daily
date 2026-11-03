import { once } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createApp } from './app.js';
import { createAuth } from './auth.js';
import { createFileStore } from './storage/file.js';
import { createStoreFromEnv } from './storage/index.js';

const PASSWORD = 'correct horse battery staple';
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

/** Starts an app on a free port and returns a small client that keeps its session cookie. */
async function serve(app) {
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  cleanups.push(() => new Promise((resolve) => server.close(resolve)));
  const base = `http://127.0.0.1:${server.address().port}/api`;
  let cookie = '';
  return {
    get cookie() {
      return cookie;
    },
    set cookie(value) {
      cookie = value;
    },
    async call(method, url, body, headers = {}) {
      const res = await fetch(base + url, {
        method,
        headers: {
          ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
          ...(cookie ? { Cookie: cookie } : {}),
          ...headers,
        },
        body: body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body),
      });
      const setCookie = res.headers.get('set-cookie');
      if (setCookie) cookie = setCookie.split(';')[0];
      return { status: res.status, body: await res.json().catch(() => null), setCookie };
    },
  };
}

const localAuth = () => createAuth({ password: '', secret: '', publicDeployment: false });
const publicAuth = (overrides = {}) =>
  createAuth({ password: PASSWORD, secret: 's'.repeat(40), publicDeployment: true, failureDelayMs: 0, ...overrides });

describe('API with local file storage', () => {
  it('stores, returns and deletes records, and keeps them on disk', async () => {
    const dir = tempDir();
    const client = await serve(createApp({ store: createFileStore(dir), auth: localAuth() }));

    expect((await client.call('GET', '/session')).body).toEqual({ authRequired: false, authenticated: true, configError: null });

    const batch = {
      put: [
        { c: 'tasks', d: { id: 't1', title: 'Write tests' } },
        { c: 'meta', d: { id: 'settings', weekStartsOn: 1 } },
      ],
      del: [],
    };
    expect((await client.call('POST', '/batch', batch)).status).toBe(200);
    let state = (await client.call('GET', '/state')).body;
    expect(state.collections.tasks).toEqual([{ id: 't1', title: 'Write tests' }]);
    expect(state.storage.kind).toBe('file');

    await client.call('POST', '/batch', { del: [{ c: 'tasks', id: 't1' }] });
    state = (await client.call('GET', '/state')).body;
    expect(state.collections.tasks).toEqual([]);

    const reopened = await createFileStore(dir).all();
    expect(reopened.meta).toEqual([{ id: 'settings', weekStartsOn: 1 }]);
  });

  it('rejects unknown collections, bad ids and non-JSON writes', async () => {
    const client = await serve(createApp({ store: createFileStore(tempDir()), auth: localAuth() }));
    expect((await client.call('POST', '/batch', { put: [{ c: 'secrets', d: { id: 'x' } }] })).status).toBe(400);
    expect((await client.call('POST', '/batch', { put: [{ c: 'tasks', d: { id: '../etc/passwd' } }] })).status).toBe(400);
    expect((await client.call('POST', '/batch', { put: 'not a list' })).status).toBe(400);
    expect((await client.call('POST', '/batch', '{"put":[]}', { 'Content-Type': 'text/plain' })).status).toBe(415);
    expect((await client.call('POST', '/batch', '{not json')).status).toBe(400);
  });

  it('replaces everything on import and keeps a backup of what was there', async () => {
    const dir = tempDir();
    const client = await serve(createApp({ store: createFileStore(dir), auth: localAuth() }));
    await client.call('POST', '/batch', { put: [{ c: 'projects', d: { id: 'p1', name: 'Old' } }] });
    await client.call('POST', '/import', { collections: { projects: [{ id: 'p2', name: 'New' }] } });
    expect((await client.call('GET', '/state')).body.collections.projects).toEqual([{ id: 'p2', name: 'New' }]);
    expect(fs.readdirSync(path.join(dir, 'backups')).some((f) => f.startsWith('before-import-'))).toBe(true);
  });
});

describe('sign-in', () => {
  it('serves no data until the right password is given', async () => {
    const client = await serve(createApp({ store: createFileStore(tempDir()), auth: publicAuth() }));
    expect((await client.call('GET', '/session')).body).toMatchObject({ authRequired: true, authenticated: false });
    expect((await client.call('GET', '/state')).status).toBe(401);
    expect((await client.call('POST', '/batch', { put: [] })).status).toBe(401);
    expect((await client.call('POST', '/login', { password: 'wrong password' })).status).toBe(401);

    const ok = await client.call('POST', '/login', { password: PASSWORD });
    expect(ok.status).toBe(200);
    expect(ok.setCookie).toMatch(/HttpOnly/);
    expect(ok.setCookie).toMatch(/Secure/);
    expect(ok.setCookie).toMatch(/SameSite=Lax/);
    expect((await client.call('GET', '/state')).status).toBe(200);

    await client.call('POST', '/logout', {});
    expect((await client.call('GET', '/state')).status).toBe(401);
  });

  it('rejects a forged session cookie', async () => {
    const client = await serve(createApp({ store: createFileStore(tempDir()), auth: publicAuth() }));
    await client.call('POST', '/login', { password: PASSWORD });
    const [name, value] = client.cookie.split('=');
    const signature = value.split('.')[1];
    const forged = Buffer.from(JSON.stringify({ v: 1, iat: 0, exp: 4102444800 })).toString('base64url');
    client.cookie = `${name}=${forged}.${signature}`;
    expect((await client.call('GET', '/state')).status).toBe(401);
  });

  it('signs every device out when the password changes', async () => {
    const store = createFileStore(tempDir());
    const before = await serve(createApp({ store, auth: publicAuth() }));
    await before.call('POST', '/login', { password: PASSWORD });
    const after = await serve(createApp({ store, auth: publicAuth({ password: 'a different long password' }) }));
    after.cookie = before.cookie;
    expect((await after.call('GET', '/state')).status).toBe(401);
  });

  it('fails closed when a public deployment is missing its settings', async () => {
    const cases = [
      [{ password: '' }, /APP_PASSWORD/],
      [{ password: 'too short' }, /at least 12/],
      [{ secret: 'short' }, /SESSION_SECRET/],
    ];
    for (const [overrides, message] of cases) {
      const client = await serve(createApp({ store: createFileStore(tempDir()), auth: publicAuth(overrides) }));
      expect((await client.call('GET', '/session')).body.configError).toMatch(message);
      expect((await client.call('GET', '/state')).status).toBe(503);
      expect((await client.call('POST', '/login', { password: PASSWORD })).status).toBe(503);
    }
  });
});

describe('Vercel function', () => {
  it('needs a database on Vercel instead of writing files', async () => {
    const store = createStoreFromEnv({ dataDir: null, env: { VERCEL: '1' } });
    await expect(store.all()).rejects.toMatchObject({ status: 503 });
  });

  it('refuses to serve anything without its environment variables', async () => {
    vi.stubEnv('VERCEL', '1');
    vi.stubEnv('APP_PASSWORD', '');
    vi.stubEnv('SESSION_SECRET', '');
    vi.stubEnv('DATABASE_URL', '');
    vi.stubEnv('POSTGRES_URL', '');
    const { default: handler } = await import('../api/index.js');
    const client = await serve(handler);
    expect((await client.call('GET', '/session')).body.configError).toMatch(/APP_PASSWORD/);
    expect((await client.call('GET', '/state')).status).toBe(503);
  });
});
