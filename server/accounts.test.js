import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { createApp } from './app.js';
import { createInProcessPostgres } from './in-process-postgres.js';
import { checkPassword, hashPassword } from './passwords.js';
import { createPush, isPushEndpoint } from './push.js';
import { createPostgresStorage } from './storage/postgres.js';
import { serve } from './test-client.js';
import { createLoginThrottle } from './throttle.js';

const database = createInProcessPostgres();
beforeAll(() => database.empty(), 30_000);
afterAll(() => database.close());

const cleanups = [];
afterEach(async () => {
  while (cleanups.length) await cleanups.pop()();
  vi.restoreAllMocks();
});

const CODE = 'a long setup code';
const PASSWORD = 'correct horse battery';
const COST = { N: 2 ** 10, r: 8, p: 1 };
const from = (ip) => ({ 'x-forwarded-for': ip });

async function open(options = {}) {
  const storage = createPostgresStorage(await database.empty());
  const server = await serve(createApp({ storage, setupCode: CODE, publicDeployment: true, passwordCost: COST, contact: 'https://example.com', ...options }));
  cleanups.push(server.close);
  return { storage, client: server.client };
}

/** An app with an admin (Ana) and an invited member (Ben), both signed in. */
async function openWithTwo(options) {
  const app = await open(options);
  const ana = app.client();
  await ana.post('/setup', { code: CODE, name: 'Ana', login: 'ana@example.com', password: PASSWORD });
  const { body } = await ana.post('/accounts', { name: 'Ben', login: 'ben@example.com', role: 'member' });
  const ben = app.client();
  await ben.post('/welcome', { token: body.token, password: PASSWORD });
  return { ...app, ana, ben, benId: body.account.id };
}

describe('the first account', () => {
  it('takes the setup code, and can only be made once', async () => {
    const { client } = await open();
    const ana = client();
    expect((await ana.get('/session')).body).toEqual({ accounts: true, user: null, setup: { codeNeeded: true }, configError: null });
    const account = { name: 'Ana', login: ' Ana@Example.com ', password: PASSWORD };
    expect((await ana.post('/setup', { ...account, code: 'guess' })).status).toBe(401);
    expect((await ana.post('/setup', { ...account, code: CODE, password: 'short' })).status).toBe(400);
    const made = await ana.post('/setup', { ...account, code: CODE });
    expect(made.status).toBe(200);
    for (const flag of [/^__Host-daily=/, /HttpOnly/, /Secure/, /SameSite=Lax/]) expect(made.setCookie).toMatch(flag);
    expect((await ana.get('/session')).body.user).toEqual({ id: 'owner', name: 'Ana', login: 'ana@example.com', role: 'admin' });
    const late = client();
    expect((await late.get('/session')).body.setup).toBeNull();
    expect((await late.post('/setup', { ...account, code: CODE, login: 'other@example.com' })).status).toBe(409);
  });

  it('can’t be claimed on a public site without a setup code', async () => {
    const { client } = await open({ setupCode: '' });
    expect((await client().get('/session')).body.configError).toMatch(/SETUP_CODE/);
    expect((await client().post('/setup', { code: '', name: 'X', login: 'x@example.com', password: PASSWORD })).status).toBe(503);
  });
});

describe('signing in', () => {
  it('serves nothing without a session, and reads no large body before one', async () => {
    const { client } = await openWithTwo();
    const visitor = client();
    for (const url of ['/state', '/backups', '/accounts', '/push', '/unread']) expect((await visitor.get(url)).status).toBe(401);
    const big = JSON.stringify({ collections: { tasks: [{ id: 't', notes: 'x'.repeat(200_000) }] } });
    expect((await visitor.post('/import', big)).status).toBe(401);
    expect((await visitor.post('/login', big)).status).toBe(413);
    visitor.cookie = '__Host-daily=made-up';
    expect((await visitor.get('/state')).status).toBe(401);
  });

  it('works with the right password and ends when signing out', async () => {
    const { client } = await openWithTwo();
    const ana = client();
    const wrong = await ana.post('/login', { login: 'ana@example.com', password: 'not the password' });
    const unknown = await ana.post('/login', { login: 'nobody@example.com', password: PASSWORD });
    expect([wrong.status, unknown.status]).toEqual([401, 401]);
    expect(unknown.body.error).toBe(wrong.body.error);
    expect((await ana.post('/login', { login: 'ANA@example.com', password: PASSWORD })).status).toBe(200);
    expect((await ana.get('/state')).status).toBe(200);
    const { cookie } = ana;
    await ana.post('/logout');
    ana.cookie = cookie;
    expect((await ana.get('/state')).status).toBe(401);
  });

  it('refuses changes from a tab that still shows someone else’s data', async () => {
    const { ana, ben, benId } = await openWithTwo();
    ana.cookie = ben.cookie; // Ben signed in on the browser where a tab of Ana's is still open.
    const change = { put: [{ c: 'dayNotes', d: { id: '2026-11-03', text: 'Ana’s' } }] };
    expect((await ana.post('/batch', change, { 'X-Daily-User': 'owner' })).status).toBe(409);
    expect((await ana.post('/batch', change, { 'X-Daily-User': benId })).status).toBe(200);
  });

  it('stops password guessing after a few attempts, for that visitor only', async () => {
    const { client } = await openWithTwo();
    const guess = (i) => client().post('/login', { login: 'ana@example.com', password: `guess number ${i}` }, from('1.1.1.1'));
    for (let i = 0; i < 10; i++) expect((await guess(i)).status).toBe(401);
    const right = { login: 'ana@example.com', password: PASSWORD };
    const blocked = await client().post('/login', right, from('1.1.1.1'));
    expect(blocked.status).toBe(429);
    expect(blocked.body.error).toMatch(/Too many sign-in attempts/);
    expect((await client().post('/login', right, from('2.2.2.2'))).status).toBe(200);
  });

  it('keeps database errors from people who aren’t signed in', async () => {
    const { storage, client } = await open();
    storage.countLogin = async () => {
      throw new Error('connect to db.internal failed');
    };
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const res = await client().post('/login', { login: 'a@example.com', password: PASSWORD });
    expect(res.status).toBe(500);
    expect(res.body.error).not.toMatch(/db\.internal/);
  });
});

describe('the sign-in limit', () => {
  const storage = () => {
    const counts = new Map();
    const add = (key) => counts.set(key, (counts.get(key) ?? 0) + 1).get(key);
    return {
      countLogin: async (source, slot) => ({ source: add(`${slot}/${source}`), total: add(`${slot}/*`) }),
      clearLogins: async (source) => void [...counts.keys()].filter((k) => k.endsWith(`/${source}`)).forEach((k) => counts.delete(k)),
    };
  };

  it('forgets earlier typos after a successful sign-in, and blocks for one time slot at most', async () => {
    let time = Date.parse('2026-11-03T10:01:00Z');
    const throttle = createLoginThrottle(storage(), { now: () => time });
    for (let i = 0; i < 9; i++) await throttle.attempt('me');
    await throttle.succeeded('me');
    for (let i = 0; i < 10; i++) await throttle.attempt('me');
    await expect(throttle.attempt('me')).rejects.toMatchObject({ status: 429, message: expect.stringContaining('14 minutes') });
    time += 14 * 60_000;
    await throttle.attempt('me');
  });

  it('also covers guessing spread over many addresses', async () => {
    const throttle = createLoginThrottle(storage(), { now: () => Date.parse('2026-11-03T10:01:00Z') });
    for (let i = 0; i < 60; i++) await throttle.attempt(`address ${i}`);
    await expect(throttle.attempt('one more')).rejects.toMatchObject({ status: 429 });
  });
});

describe('other people’s accounts', () => {
  it('start with a link that works once and lets them choose a password', async () => {
    const { client, ana } = await openWithTwo();
    const { body } = await ana.post('/accounts', { name: 'Eva', login: 'eva@example.com', role: 'member' });
    const eva = client();
    expect((await eva.post('/welcome/check', { token: body.token })).body).toEqual({ name: 'Eva', login: 'eva@example.com' });
    expect((await eva.post('/login', { login: 'eva@example.com', password: '' })).status).toBe(401);
    expect((await eva.post('/welcome', { token: body.token, password: 'eva@example.com!' })).status).toBe(400);
    expect((await eva.post('/welcome', { token: body.token, password: PASSWORD })).status).toBe(200);
    expect((await eva.get('/session')).body.user).toMatchObject({ name: 'Eva', role: 'member' });
    expect((await client().post('/welcome', { token: body.token, password: PASSWORD })).status).toBe(401);
    expect((await ana.post('/accounts', { name: 'Eva 2', login: 'EVA@example.com', role: 'member' })).status).toBe(409);
  });

  it('are managed by admins only', async () => {
    const { ana, ben, benId } = await openWithTwo();
    expect((await ben.post('/accounts', { name: 'X', login: 'x@example.com', role: 'admin' })).status).toBe(403);
    expect((await ben.post('/accounts/owner', { role: 'member' })).status).toBe(403);
    expect((await ben.post(`/accounts/${benId}`, { role: 'admin' })).status).toBe(403);
    expect((await ben.post('/import', { collections: {} })).status).toBe(403);
    expect((await ben.post('/backups/x/restore')).status).toBe(403);
    // Members see names, to share projects with; logins are for admins.
    expect((await ben.get('/accounts')).body.accounts[0]).toEqual({ id: 'owner', name: 'Ana', disabled: false });
    expect((await ana.get('/accounts')).body.accounts[1]).toMatchObject({ login: 'ben@example.com', waiting: false });
    expect(JSON.stringify((await ana.get('/accounts')).body)).not.toMatch(/scrypt|password/);
  });

  it('lose access at once when turned off, and can be deleted after that', async () => {
    const { ana, ben, benId } = await openWithTwo();
    expect((await ana.post(`/accounts/${benId}/delete`)).status).toBe(400);
    await ana.post(`/accounts/${benId}`, { disabled: true });
    expect((await ben.get('/state')).status).toBe(401);
    expect((await ben.post('/login', { login: 'ben@example.com', password: PASSWORD })).status).toBe(401);
    expect((await ana.post(`/accounts/${benId}/delete`)).status).toBe(200);
    expect((await ana.get('/accounts')).body.accounts).toHaveLength(1);
  });

  it('always leave an admin: nobody turns off or demotes themselves or the first account', async () => {
    const { ana, ben, benId } = await openWithTwo();
    expect((await ana.post('/accounts/owner', { disabled: true })).status).toBe(400);
    await ana.post(`/accounts/${benId}`, { role: 'admin' });
    expect((await ben.post('/accounts/owner', { role: 'member' })).status).toBe(400);
    expect((await ben.post(`/accounts/${benId}`, { role: 'member' })).status).toBe(400);
  });

  it('change their own password, which signs their other browsers out', async () => {
    const { client, ben } = await openWithTwo();
    const phone = client();
    await phone.post('/login', { login: 'ben@example.com', password: PASSWORD });
    expect((await ben.post('/account/password', { current: 'wrong password', next: 'a brand new one' })).status).toBe(401);
    expect((await ben.post('/account/password', { current: PASSWORD, next: 'a brand new one' })).status).toBe(200);
    expect((await ben.get('/state')).status).toBe(200);
    expect((await phone.get('/state')).status).toBe(401);
    expect((await phone.post('/login', { login: 'ben@example.com', password: 'a brand new one' })).status).toBe(200);
  });
});

describe('passwords', () => {
  it('are stored as salted hashes', async () => {
    const [one, two] = await Promise.all([hashPassword(PASSWORD, COST), hashPassword(PASSWORD, COST)]);
    expect(one).not.toBe(two);
    expect(one).not.toContain(PASSWORD);
    expect(await checkPassword(PASSWORD, one)).toBe(true);
    expect(await checkPassword(`${PASSWORD} `, one)).toBe(false);
    expect(await checkPassword(PASSWORD, 'something else')).toBe(false);
  });
});

describe('push notifications', () => {
  it('only go to browser makers’ push services', () => {
    expect(isPushEndpoint('https://fcm.googleapis.com/fcm/send/abc')).toBe(true);
    expect(isPushEndpoint('https://web.push.apple.com/QGx')).toBe(true);
    expect(isPushEndpoint('https://updates.push.services.mozilla.com/wpush/v2/x')).toBe(true);
    for (const url of ['http://fcm.googleapis.com/x', 'https://fcm.googleapis.com.evil.com/x', 'https://localhost/x', 'https://169.254.169.254/', 'nonsense', null]) {
      expect(isPushEndpoint(url)).toBe(false);
    }
  });

  it('wake the person notified, without saying what about, and forget browsers that are gone', async () => {
    const sent = [];
    const fetch = async (url, options) => {
      sent.push({ url, ...options });
      return new Response(null, { status: url.endsWith('gone') ? 410 : 201 });
    };
    const { storage, ana, ben, benId } = await openWithTwo({ fetch });
    for (const name of ['works', 'gone']) await ben.post('/push', { endpoint: `https://fcm.googleapis.com/${name}` });
    expect((await ben.post('/push', { endpoint: 'https://example.com/x' })).status).toBe(400);
    await ana.post('/batch', { put: [], notify: [{ to: benId, d: { id: 'n1', text: 'Ana assigned you “Secret plan”' } }] });

    expect(sent.map((s) => s.url).sort()).toEqual(['https://fcm.googleapis.com/gone', 'https://fcm.googleapis.com/works']);
    expect(sent[0].body).toBeUndefined();
    expect(await storage.push.of([benId])).toEqual(['https://fcm.googleapis.com/works']);
    expect((await ben.get('/unread')).body.notices).toEqual([{ id: 'n1', text: 'Ana assigned you “Secret plan”', from: 'owner', read: false }]);
  });

  it('are signed so that a push service can check who sends them', async () => {
    const { storage } = await openWithTwo();
    let header;
    const push = createPush({ ...storage, push: { ...storage.push, of: async () => ['https://web.push.apple.com/x'] } }, {
      contact: 'https://example.com',
      fetch: async (url, options) => {
        header = options.headers.Authorization;
        return new Response(null, { status: 201 });
      },
    });
    await push.wake(['someone']);
    const [, token, key] = /^vapid t=([^,]+), k=(.+)$/.exec(header);
    expect(key).toBe(await push.publicKey());
    const [head, claims, signature] = token.split('.');
    expect(JSON.parse(Buffer.from(claims, 'base64url'))).toMatchObject({ aud: 'https://web.push.apple.com', sub: 'https://example.com' });
    const publicKey = await crypto.subtle.importKey('raw', Buffer.from(key, 'base64url'), { name: 'ECDSA', namedCurve: 'P-256' }, false, ['verify']);
    const valid = await crypto.subtle.verify({ name: 'ECDSA', hash: 'SHA-256' }, publicKey, Buffer.from(signature, 'base64url'), Buffer.from(`${head}.${claims}`));
    expect(valid).toBe(true);
  });
});

describe('the daily job', () => {
  it('runs with the secret only, and delivers what the rules decide', async () => {
    const seen = [];
    const rules = {
      morningChanges(collections, { me }) {
        seen.push([me, collections.tasks.length]);
        return me === 'owner' ? { put: [{ c: 'inbox', d: { id: 'due', text: '1 task is due today' } }], del: [], notify: [] } : null;
      },
    };
    const { client, ana } = await openWithTwo({ cronSecret: 'cron secret', loadRules: async () => rules });
    await ana.post('/batch', { put: [{ c: 'projects', d: { id: 'p' } }, { c: 'tasks', d: { id: 't', projectId: 'p' } }] });
    expect((await client().get('/cron/morning')).status).toBe(401);
    expect((await client().get('/cron/morning', { Authorization: 'Bearer wrong' })).status).toBe(401);
    const ran = await client().get('/cron/morning', { Authorization: 'Bearer cron secret' });
    expect(ran.body).toMatchObject({ ok: true, people: 2, notified: 1 });
    expect(seen.map((s) => s[1])).toEqual([1, 1]);
    expect((await ana.get('/unread')).body.notices[0].text).toBe('1 task is due today');
  });
});
