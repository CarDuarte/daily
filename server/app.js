import { promisify } from 'node:util';
import { gzip } from 'node:zlib';
import express from 'express';
import { createAccounts } from './accounts.js';
import { createFiles } from './files.js';
import { sameText } from './passwords.js';
import { createPush, isPushEndpoint } from './push.js';
import { runMorning } from './morning.js';
import { HttpError, parseChanges, parseCollections } from './storage/records.js';

const compress = promisify(gzip);
const MIN_COMPRESS_CHARS = 1024;
const MIN_CRON_SECRET = 16;

/** Postgres can't store a NUL character or half of an emoji, so those are taken out on arrival. */
const storable = (key, value) => (typeof value === 'string' ? value.toWellFormed().replaceAll('\0', '') : value);

/**
 * The JSON API, shared by the local server (server/index.js) and the Vercel function (api/index.js).
 * `blobs` is where the contents of files go, see blobs.js; without it, tasks can't have any.
 * `loadRules` gives the date-based automations and reminders, which the daily job runs.
 */
export function createApp({ storage, blobs = null, setupCode, cronSecret = '', publicDeployment = false, passwordCost, contact, loadRules, fetch }) {
  const app = express();
  app.disable('x-powered-by');

  const api = express.Router();
  const files = blobs && createFiles({ storage, blobs });
  const accounts = createAccounts({ storage, setupCode, publicDeployment, passwordCost, maxFileBytes: files?.maxBytes });
  const push = storage.push ? createPush(storage, { contact, fetch }) : null;

  api.use((req, res, next) => {
    res.set({ 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' });
    // Requiring JSON, or a part of a file, on writes means another site can't submit a plain form to this API.
    const type = String(req.headers['content-type'] ?? '').toLowerCase();
    if (req.method !== 'GET' && req.method !== 'HEAD' && !/^application\/(json|octet-stream)\b/.test(type)) {
      return next(new HttpError(415, 'Send JSON with Content-Type: application/json'));
    }
    next();
  });

  // Vercel calls this once a day (see "crons" in vercel.json) and sends CRON_SECRET along.
  api.get('/cron/morning', async (req, res) => {
    if (cronSecret.length < MIN_CRON_SECRET) throw new HttpError(503, `Add CRON_SECRET (at least ${MIN_CRON_SECRET} characters) in Vercel to turn on the daily job`);
    if (!sameText(req.get('authorization') ?? '', `Bearer ${cronSecret}`)) throw new HttpError(401, 'Not allowed');
    if (!storage.accounts) throw new HttpError(503, 'The daily job needs a database');
    const result = await runMorning({ storage, push, files, rules: await loadRules() });
    res.status(result.failed ? 500 : 200).json({ ok: !result.failed, ...result });
  });

  api.use(accounts.open);

  // Everything below needs a session, and nothing larger than a password is read before this.
  api.use(accounts.signedIn);
  api.use(accounts.own);
  api.use((req, res, next) => {
    req.store = storage.open(req.user.id);
    next();
  });

  if (files) api.use(files.router);

  // ?since=<version> answers with what changed after that version, or { unchanged: true }.
  api.get('/state', async (req, res) => {
    const { version, collections, changes } = await req.store.state(typeof req.query.since === 'string' ? req.query.since : null);
    if (changes) return sendCompressed(req, res, { version, changes });
    if (!collections) return res.json({ unchanged: true, version });
    await sendCompressed(req, res, { version, collections, storage: { kind: storage.kind, location: req.store.location } });
  });

  // An import holds everything, so the browser sends it compressed; the limit is its full size.
  // It replaces the shared projects too, which is why it takes an admin.
  api.post('/import', accounts.adminOnly, express.json({ limit: '64mb', reviver: storable }), async (req, res) => {
    res.json({ ok: true, ...(await req.store.replace(parseCollections(req.body?.collections))) });
  });

  api.use(express.json({ limit: '4mb', reviver: storable }));

  api.post('/batch', async (req, res) => {
    const { base, version, refused, notified = [] } = await req.store.apply(parseChanges(req.body));
    if (push && notified.length) await push.wake(notified);
    res.json({ ok: true, base, version, refused });
  });

  api.get('/backups', async (req, res) => {
    res.json({ backups: await req.store.backups() });
  });

  api.post('/backups', async (req, res) => {
    res.json({ ok: true, id: await req.store.backup() });
  });

  api.get('/backups/:id', async (req, res) => {
    await sendCompressed(req, res, { collections: await req.store.readBackup(req.params.id) });
  });

  api.post('/backups/:id/restore', accounts.adminOnly, async (req, res) => {
    res.json({ ok: true, ...(await req.store.restore(req.params.id)) });
  });

  if (push) {
    api.get('/push', async (req, res) => {
      res.json({ key: await push.publicKey() });
    });

    api.post('/push', async (req, res) => {
      if (!isPushEndpoint(req.body?.endpoint)) throw new HttpError(400, 'This browser’s push service isn’t supported');
      await storage.push.add(req.user.id, req.body.endpoint);
      res.json({ ok: true });
    });

    api.post('/push/remove', async (req, res) => {
      if (typeof req.body?.endpoint === 'string') await storage.push.remove([req.body.endpoint]);
      res.json({ ok: true });
    });

    // What a push is about; the service worker asks for it (see push.js).
    api.get('/unread', async (req, res) => {
      res.json({ notices: await req.store.unread() });
    });
  }

  api.use((req, res) => {
    res.status(404).json({ error: 'Not found' });
  });

  // eslint-disable-next-line no-unused-vars
  api.use((err, req, res, next) => {
    const answer = (status, error) => {
      // A file opens in a tab of its own, where this is read by a person.
      if (req.get('sec-fetch-mode') === 'navigate') return res.status(status).type('text/plain').send(error);
      res.status(status).json({ error });
    };
    // Postgres understood the statement but can't store these values. Sending them again won't help,
    // and an answer that says so keeps the browser from trying for ever.
    if (/^22/.test(err.code)) return answer(422, 'This contains something that can’t be stored.');
    const status = Number(err.status ?? err.statusCode) || 500;
    if (status >= 500 && status !== 503) console.error(err);
    if (err.expose || status < 500) return answer(status, err.message);
    // Database errors can name hosts and tables, so only an admin gets to read them.
    answer(status, req.user?.role === 'admin' ? `Server error: ${err.message}` : 'Something went wrong on the server. Its log has the details.');
  });

  app.use('/api', api);
  // For running without a daily job, on your own computer.
  app.locals.tidyFiles = async () => files?.tidy();
  return app;
}

/** Vercel limits responses to 4.5 MB as sent; compressed, the same data is about a quarter of its size. */
async function sendCompressed(req, res, data) {
  const json = JSON.stringify(data);
  res.vary('Accept-Encoding');
  if (json.length < MIN_COMPRESS_CHARS || !req.acceptsEncodings('gzip')) return res.type('json').send(json);
  res.type('json').set('Content-Encoding', 'gzip').send(await compress(json));
}
