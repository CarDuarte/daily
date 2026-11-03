import express from 'express';
import { HttpError, parseChanges, parseCollections } from './storage/records.js';

/** The JSON API, shared by the local server (server/index.js) and the Vercel function (api/index.js). */
export function createApp({ store, auth }) {
  const app = express();
  app.disable('x-powered-by');

  const api = express.Router();

  api.use((req, res, next) => {
    res.set('Cache-Control', 'no-store');
    // Requiring JSON on writes means another site can't submit a plain form to this API.
    const type = String(req.headers['content-type'] ?? '').toLowerCase();
    if (req.method !== 'GET' && req.method !== 'HEAD' && !type.startsWith('application/json')) {
      return next(new HttpError(415, 'Send JSON with Content-Type: application/json'));
    }
    next();
  });
  api.use(express.json({ limit: '4mb' }));

  api.get('/session', (req, res) => {
    res.json(auth.status(req));
  });

  api.post('/login', async (req, res) => {
    await auth.login(req, res);
    res.json({ ok: true });
  });

  api.post('/logout', (req, res) => {
    auth.logout(req, res);
    res.json({ ok: true });
  });

  api.use(auth.middleware);

  api.get('/state', async (req, res) => {
    res.json({ collections: await store.all(), storage: { kind: store.kind, location: store.location } });
  });

  api.post('/batch', async (req, res) => {
    await store.apply(parseChanges(req.body));
    res.json({ ok: true });
  });

  api.post('/import', async (req, res) => {
    await store.replace(parseCollections(req.body?.collections));
    res.json({ ok: true });
  });

  api.use((req, res) => {
    res.status(404).json({ error: 'Not found' });
  });

  // eslint-disable-next-line no-unused-vars
  api.use((err, req, res, next) => {
    const status = Number(err.status ?? err.statusCode) || 500;
    if (status >= 500 && status !== 503) console.error(err);
    res.status(status).json({ error: status >= 500 && !err.expose ? `Server error: ${err.message}` : err.message });
  });

  app.use('/api', api);
  return app;
}
