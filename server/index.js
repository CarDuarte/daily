// Local server: the API plus the web app (Vite with hot reload in development, the built
// files with --prod). On Vercel, api/index.js serves the API and Vercel serves the files.
// With --demo it uses made-up data in a temporary folder and never opens your own.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express from 'express';
import { createApp } from './app.js';
import { createAuthFromEnv } from './auth.js';
import { demoCollections } from './demo.js';
import { createFileStore } from './storage/file.js';
import { createStoreFromEnv } from './storage/index.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
// Optional local settings (see .env.example). Variables already set in the shell win.
if (fs.existsSync(path.join(root, '.env'))) process.loadEnvFile(path.join(root, '.env'));
const args = process.argv.slice(2);
const production = args.includes('--prod');
const openOnStart = args.includes('--open');
const demo = args.includes('--demo');
const port = Number(process.env.PORT) || (demo ? 4410 : 4400);
const host = process.env.HOST || '127.0.0.1';
const loopbackOnly = ['127.0.0.1', 'localhost', '::1'].includes(host);
const url = `http://localhost:${port}`;

const store = demo
  ? await createDemoStore(path.join(os.tmpdir(), 'daily-demo'))
  : createStoreFromEnv({ dataDir: process.env.DAILY_DATA_DIR || path.join(root, 'data') });
const auth = createAuthFromEnv();

const app = express();
app.disable('x-powered-by');
if (loopbackOnly) app.use(localhostOnly);
app.use(createApp({ store, auth }));

const server = http.createServer(app);

if (production) {
  const dist = path.join(root, 'dist');
  if (!fs.existsSync(path.join(dist, 'index.html'))) {
    console.error('No build found. Run "npm run build" first.');
    process.exit(1);
  }
  app.use(vercelHeaders(path.join(root, 'vercel.json')));
  app.use(express.static(dist, { cacheControl: false }));
} else {
  const { createServer } = await import('vite');
  const vite = await createServer({ root, appType: 'spa', server: { middlewareMode: true, hmr: { server } } });
  app.use(vite.middlewares);
}

server.on('error', (err) => {
  if (err.code === 'EADDRINUSE') {
    console.error(`Port ${port} is in use. Daily may already be running at ${url}; otherwise set PORT to another number.`);
    if (openOnStart) openBrowser(url);
    process.exit(1);
  }
  throw err;
});

server.listen(port, host, () => {
  console.log(`Daily is running at ${url}${production ? '' : ' (development)'}`);
  console.log(`Data: ${store.location ?? 'not configured'}`);
  if (auth.required) console.log('Sign-in: on (APP_PASSWORD is set)');
  else if (!loopbackOnly) console.warn(`Warning: listening on ${host} without APP_PASSWORD; anyone on your network can open it.`);
  if (openOnStart) openBrowser(url);
});

// Starts over with fresh demo data each time.
async function createDemoStore(dir) {
  fs.rmSync(dir, { recursive: true, force: true });
  const demoStore = createFileStore(dir);
  await demoStore.replace(demoCollections());
  return demoStore;
}

// Sends the same headers Vercel would (security policy, asset caching), read from vercel.json.
function vercelHeaders(configFile) {
  const escape = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const rules = (JSON.parse(fs.readFileSync(configFile, 'utf8')).headers ?? []).map((rule) => ({
    pattern: new RegExp(`^${rule.source.split('(.*)').map(escape).join('.*')}$`),
    headers: rule.headers,
  }));
  return (req, res, next) => {
    res.setHeader('Cache-Control', 'no-cache');
    for (const rule of rules) {
      if (rule.pattern.test(req.path)) for (const { key, value } of rule.headers) res.setHeader(key, value);
    }
    next();
  };
}

// Blocks DNS rebinding: a web page can't reach this server through a hostname it controls.
function localhostOnly(req, res, next) {
  const hostHeader = String(req.headers.host ?? '').toLowerCase();
  const name = hostHeader.startsWith('[') ? hostHeader.slice(0, hostHeader.indexOf(']') + 1) : hostHeader.replace(/:\d+$/, '');
  if (name === 'localhost' || name === '127.0.0.1' || name === '[::1]') return next();
  res.status(403).type('text/plain').send('Daily only answers on localhost.');
}

function openBrowser(target) {
  const [cmd, cmdArgs] =
    process.platform === 'win32'
      ? ['cmd', ['/c', 'start', '', target]]
      : [process.platform === 'darwin' ? 'open' : 'xdg-open', [target]];
  try {
    spawn(cmd, cmdArgs, { stdio: 'ignore', detached: true }).unref();
  } catch {
    // Opening the browser is a convenience; the URL is printed above.
  }
}
