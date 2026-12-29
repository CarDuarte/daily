// Who is signed in, and everything about accounts. The first account is made with SETUP_CODE;
// after that an admin invites people with a link that lets them choose their own password.
// Without accounts (data in a file on your own computer) there is one user and no sign-in.

import crypto from 'node:crypto';
import express from 'express';
import { checkPassword, DEFAULT_COST, hashPassword, hashToken, newToken, sameText } from './passwords.js';
import { HttpError, OWNER } from './storage/records.js';
import { createLoginThrottle } from './throttle.js';

const DAY_MS = 24 * 60 * 60 * 1000;
const SESSION_DAYS = 30;
const RENEW_BELOW_DAYS = 23;
const LINK_DAYS = 7;
const MIN_PASSWORD = 12;
const MIN_SETUP_CODE = 12;
const NEW_CODE = `set a new SETUP_CODE (at least ${MIN_SETUP_CODE} characters) in Vercel under Settings > Environment Variables and deploy again.`;

const LOCAL_USER = { id: OWNER, name: '', login: '', role: 'admin' };

/** `maxFileBytes` is the largest file that can be added to a task; null when there is nowhere to keep files. */
export function createAccounts({ storage, setupCode = '', publicDeployment = false, passwordCost = DEFAULT_COST, maxFileBytes = null, now = Date.now }) {
  const { accounts } = storage;
  const throttle = accounts && createLoginThrottle(storage, { now });
  // The __Host- prefix keeps other sites under the same domain from setting this cookie.
  const cookieName = publicDeployment ? '__Host-daily' : 'daily_session';
  const inDays = (days) => new Date(now() + days * DAY_MS).toISOString();
  let decoy;
  /** The first account can't be deleted, so once there is one, visitors don't need a query for it. */
  let hasAccounts = false;

  // ---------- sessions

  function setCookie(req, res, value, maxAgeSeconds) {
    const parts = [`${cookieName}=${value}`, 'Path=/', 'HttpOnly', 'SameSite=Lax', `Max-Age=${maxAgeSeconds}`];
    if (publicDeployment || req.socket?.encrypted) parts.push('Secure');
    res.append('Set-Cookie', parts.join('; '));
  }

  async function startSession(req, res, userId) {
    const token = newToken();
    await accounts.addSession({ id: hashToken(token), userId, expires: inDays(SESSION_DAYS) });
    setCookie(req, res, token, SESSION_DAYS * 24 * 60 * 60);
  }

  /**
   * Signs someone out everywhere, or everywhere but here. Notifications don't wake those browsers any
   * more either, until someone signs in there again (see src/sync/push.ts).
   */
  async function endSessions(userId, here = null) {
    await accounts.removeSessionsOf(userId, here?.user.sessionId);
    const endpoint = here ? here.body?.endpoint : null;
    // An app from before this doesn't say where "here" is, and shouldn't lose its own notifications.
    if (endpoint !== undefined) await storage.push.removeOf(userId, typeof endpoint === 'string' ? endpoint : null);
  }

  async function userOf(req, res) {
    if (!accounts) return LOCAL_USER;
    const token = readCookie(req, cookieName);
    if (!token) return null;
    const sessionId = hashToken(token);
    const found = await accounts.bySession(sessionId);
    if (!found) return null;
    const { account, expires } = found;
    if (Date.parse(expires) - now() < RENEW_BELOW_DAYS * DAY_MS) {
      await accounts.extendSession(sessionId, inDays(SESSION_DAYS));
      setCookie(req, res, token, SESSION_DAYS * 24 * 60 * 60);
    }
    if (!account.seenAt || now() - Date.parse(account.seenAt) > DAY_MS) await accounts.update(account.id, { seenAt: inDays(0) });
    return { ...aboutSelf(account), sessionId };
  }

  /** Lets signed-in people through, as req.user. */
  async function signedIn(req, res, next) {
    const user = await userOf(req, res);
    if (!user) throw new HttpError(401, 'Please sign in');
    // A tab still showing someone else's data must not save it into this person's account.
    const expected = req.get('x-daily-user');
    if (expected && expected !== user.id) throw new HttpError(409, 'Someone else signed in on this browser');
    req.user = user;
    next();
  }

  function adminOnly(req, res, next) {
    if (req.user.role !== 'admin') throw new HttpError(403, 'Only an admin can do that');
    next();
  }

  // ---------- checks

  /** Where a request comes from. Vercel sets the header itself; elsewhere it isn't trusted. */
  function addressOf(req) {
    const forwarded = publicDeployment ? String(req.headers['x-forwarded-for'] ?? '').split(',')[0].trim() : '';
    return networkOf(forwarded || req.socket?.remoteAddress || 'unknown');
  }

  /**
   * Runs a check of a secret, limited to a few tries. `check` returns null when it is wrong.
   * `names` says what is being guessed at, apart from by whom (see throttle.js).
   */
  async function limited(req, names, check, message) {
    const counted = Object.fromEntries(Object.entries({ address: addressOf(req), ...names }).map(([kind, name]) => [kind, shortHash(`${kind} ${name}`)]));
    await throttle.attempt(counted);
    const result = await check();
    if (!result) throw new HttpError(401, message);
    await throttle.succeeded(counted);
    return result;
  }

  const passwordOf = (login) => `password of ${cleanLogin(String(login ?? ''))}`;
  const checkSetupCode = (req) =>
    limited(req, { secret: 'setup code', everyone: '' }, () => sameText(req.body?.code ?? '', setupCode), 'Wrong setup code');

  async function accountWithPassword(login, password) {
    const account = typeof login === 'string' ? await accounts.byLogin(cleanLogin(login)) : null;
    // Checking a decoy takes as long, so the answer's timing doesn't tell which logins exist.
    decoy ??= hashPassword(newToken(), passwordCost);
    const correct = await checkPassword(String(password ?? ''), account?.password ?? (await decoy));
    return correct && account?.password && !account.disabled ? account : null;
  }

  function newPassword(password, login) {
    if (typeof password !== 'string' || password.length < MIN_PASSWORD) {
      throw new HttpError(400, `Choose a password of at least ${MIN_PASSWORD} characters`);
    }
    if (password.length > 200) throw new HttpError(400, 'That password is too long');
    if (password.toLowerCase().includes(login)) throw new HttpError(400, 'Choose a password that doesn’t contain your email');
    return hashPassword(password, passwordCost);
  }

  const fromThisComputer = (req) => !publicDeployment && ['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(req.socket?.remoteAddress);

  function setupProblem(req) {
    if (fromThisComputer(req) || setupCode.length >= MIN_SETUP_CODE) return null;
    return `To create the first account, add SETUP_CODE (at least ${MIN_SETUP_CODE} characters, your choice) in Vercel under Settings > Environment Variables, then deploy again.`;
  }

  async function noAccountYet() {
    hasAccounts ||= (await accounts.count()) > 0;
    return !hasAccounts;
  }

  // ---------- routes that work without being signed in

  const open = express.Router();
  const body = express.json({ limit: '10kb' });

  open.get('/session', async (req, res) => {
    const session = { accounts: Boolean(accounts), user: null, setup: null, configError: null, maxFileBytes };
    try {
      session.user = withoutSession(await userOf(req, res));
      if (!session.user && (await noAccountYet())) {
        session.configError = setupProblem(req);
        if (!session.configError) session.setup = { codeNeeded: !fromThisComputer(req) };
      }
    } catch (err) {
      if (err.status !== 503) throw err;
      session.configError = err.message;
    }
    res.json(session);
  });

  open.post('/login', body, async (req, res) => {
    if (accounts) {
      const { login, password } = req.body ?? {};
      const account = await limited(req, { secret: passwordOf(login), everyone: '' }, () => accountWithPassword(login, password), 'Wrong email or password');
      await startSession(req, res, account.id);
    }
    res.json({ ok: true });
  });

  open.post('/logout', body, async (req, res) => {
    const token = accounts && readCookie(req, cookieName);
    if (token) await accounts.removeSession(hashToken(token));
    if (accounts && typeof req.body?.endpoint === 'string') await storage.push.remove([req.body.endpoint]);
    setCookie(req, res, '', 0);
    res.json({ ok: true });
  });

  if (accounts) {
    open.post('/setup', body, async (req, res) => {
      const problem = setupProblem(req);
      if (problem) throw new HttpError(503, problem);
      const { name, login, password } = req.body ?? {};
      const codeNeeded = !fromThisComputer(req);
      if (codeNeeded) await checkSetupCode(req);
      const account = { id: OWNER, name: checkName(name), login: checkLogin(login), role: 'admin' };
      account.password = await newPassword(password, account.login);
      if (!(await accounts.addOwner(account))) throw new HttpError(409, 'The first account already exists. Sign in instead.');
      if (codeNeeded) await storage.once(usedCode());
      await startSession(req, res, OWNER);
      res.json({ ok: true });
    });

    /**
     * A new password for the first account, whom nobody else can send a link. It takes a setup
     * code that wasn't used before, so only someone who can change the settings in Vercel can do
     * this, and one left there after the setup opens nothing.
     */
    open.post('/setup/password', body, async (req, res) => {
      if (setupCode.length < MIN_SETUP_CODE) throw new HttpError(503, `First ${NEW_CODE}`);
      await checkSetupCode(req);
      const owner = await accounts.byId(OWNER);
      if (!owner) throw new HttpError(404, 'There is no account yet');
      const password = await newPassword(req.body.password, owner.login);
      if (!(await storage.once(usedCode()))) throw new HttpError(409, `This setup code was used before. To choose a new password, ${NEW_CODE}`);
      await accounts.update(OWNER, { password, link: null, linkExpires: null });
      await endSessions(OWNER);
      await startSession(req, res, OWNER);
      res.json({ ok: true });
    });
    const usedCode = () => `used setup code ${shortHash(setupCode)}`;

    // The secret in a link is too long to guess, so these only count for the address they come from.
    const LINK_GONE = 'This link has expired or was already used. Ask for a new one.';
    const invited = (req) => limited(req, {}, () => accounts.byLink(hashToken(req.body?.token ?? '')), LINK_GONE);

    open.post('/welcome/check', body, async (req, res) => {
      const { name, login } = await invited(req);
      res.json({ name, login });
    });

    open.post('/welcome', body, async (req, res) => {
      const account = await invited(req);
      const password = await newPassword(req.body.password, account.login);
      if (!(await accounts.takeLink(account.link, password))) throw new HttpError(401, LINK_GONE);
      await endSessions(account.id);
      await startSession(req, res, account.id);
      res.json({ ok: true });
    });
  }

  // ---------- routes for signed-in people

  const own = express.Router();
  if (accounts) {
    own.get('/accounts', async (req, res) => {
      const list = await accounts.list();
      res.json({ accounts: list.map(req.user.role === 'admin' ? aboutForAdmin : aboutForOthers) });
    });

    /** What you sign in with takes your password to change, so nobody can lock you out from a browser you left open. */
    const checkCurrent = (req) => {
      const { login } = req.user;
      return limited(req, { secret: passwordOf(login) }, () => accountWithPassword(login, req.body?.current), 'Your current password isn’t right');
    };

    own.post('/account', body, async (req, res) => {
      const patch = { name: checkName(req.body?.name), login: checkLogin(req.body?.login) };
      if (patch.login !== req.user.login) {
        if (!req.body.current) throw new HttpError(400, 'Enter your current password to change your email');
        await checkCurrent(req);
      }
      if (!(await accounts.update(req.user.id, patch))) throw new HttpError(409, 'Someone else already uses that email');
      res.json({ ok: true, user: { ...withoutSession(req.user), ...patch } });
    });

    own.post('/account/password', body, async (req, res) => {
      await checkCurrent(req);
      // A link that was sent for a forgotten password shouldn't work after this either.
      await accounts.update(req.user.id, { password: await newPassword(req.body.next, req.user.login), link: null, linkExpires: null });
      await endSessions(req.user.id, req);
      res.json({ ok: true });
    });

    own.post('/account/sign-out-others', body, async (req, res) => {
      await endSessions(req.user.id, req);
      res.json({ ok: true });
    });

    const newLink = () => {
      const token = newToken();
      return { token, stored: { link: hashToken(token), linkExpires: inDays(LINK_DAYS) } };
    };

    /** Someone other than yourself and the first account, so there is always an admin left. */
    const someoneElse = async (req) => {
      const account = await accounts.byId(req.params.id);
      if (!account) throw new HttpError(404, 'That account no longer exists');
      if (account.id === req.user.id) throw new HttpError(400, 'You can’t do that to your own account');
      if (account.id === OWNER) throw new HttpError(400, 'You can’t do that to the first account');
      return account;
    };

    own.post('/accounts', adminOnly, body, async (req, res) => {
      const { token, stored } = newLink();
      const account = {
        id: crypto.randomUUID(),
        name: checkName(req.body?.name),
        login: checkLogin(req.body?.login),
        role: checkRole(req.body?.role),
        ...stored,
      };
      if (!(await accounts.add(account))) throw new HttpError(409, 'Someone already uses that email');
      res.json({ ok: true, account: aboutForAdmin(await accounts.byId(account.id)), token });
    });

    own.post('/accounts/:id', adminOnly, body, async (req, res) => {
      const account = await someoneElse(req);
      const patch = {};
      if (req.body?.role !== undefined) patch.role = checkRole(req.body.role);
      if (typeof req.body?.disabled === 'boolean') patch.disabled = req.body.disabled;
      if (Object.keys(patch).length) await accounts.update(account.id, patch);
      if (patch.disabled) await endSessions(account.id);
      res.json({ ok: true });
    });

    /** A link to choose a new password, for an invitation that expired or a forgotten password. */
    own.post('/accounts/:id/link', adminOnly, body, async (req, res) => {
      const account = await someoneElse(req);
      const { token, stored } = newLink();
      await accounts.update(account.id, stored);
      res.json({ ok: true, token });
    });

    own.post('/accounts/:id/delete', adminOnly, body, async (req, res) => {
      const account = await someoneElse(req);
      if (!account.disabled) throw new HttpError(400, 'Turn off sign-in for this account first');
      await storage.erase(account.id);
      await accounts.remove(account.id);
      res.json({ ok: true });
    });
  }

  return { open, own, signedIn, adminOnly, userOf };
}

const aboutSelf = ({ id, name, login, role }) => ({ id, name, login, role });
const aboutForOthers = ({ id, name, disabled }) => ({ id, name, disabled });
const aboutForAdmin = (a) => ({
  ...aboutSelf(a),
  disabled: a.disabled,
  waiting: !a.password,
  linkExpires: a.link ? a.linkExpires : null,
  seenAt: a.seenAt,
});

function withoutSession(user) {
  if (!user) return null;
  const { sessionId, ...rest } = user;
  return rest;
}

const cleanLogin = (login) => login.trim().toLowerCase();

/** For counting attempts: what someone types in the email field may be a password. */
const shortHash = (text) => hashToken(text).slice(0, 22);

/** The address itself, or for IPv6 the first half: one connection has all addresses that share it. */
function networkOf(address) {
  if (!address.includes(':') || address.includes('.')) return address;
  const [start, end] = address.split('::').map((part) => part.split(':').filter(Boolean));
  const groups = end ? [...start, ...Array(Math.max(0, 8 - start.length - end.length)).fill('0'), ...end] : start;
  return groups.slice(0, 4).map((group) => group.replace(/^0+(?=.)/, '')).join(':');
}

function checkLogin(value) {
  const login = typeof value === 'string' ? cleanLogin(value) : '';
  if (!/^\S{3,100}$/.test(login)) throw new HttpError(400, 'Enter an email address');
  return login;
}

function checkName(value) {
  const name = typeof value === 'string' ? value.trim() : '';
  if (!name || name.length > 60) throw new HttpError(400, 'Enter a name of up to 60 characters');
  return name;
}

function checkRole(value) {
  if (value !== 'admin' && value !== 'member') throw new HttpError(400, 'The role must be admin or member');
  return value;
}

function readCookie(req, name) {
  for (const part of String(req.headers.cookie ?? '').split(';')) {
    const eq = part.indexOf('=');
    if (eq > 0 && part.slice(0, eq).trim() === name) return part.slice(eq + 1).trim();
  }
  return null;
}
