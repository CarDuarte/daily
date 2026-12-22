// Local server: the API plus the web app (Vite with hot reload in development, the built
// files with --prod). On Vercel, api/index.js serves the API and Vercel serves the files.
// With --demo it uses made-up data in a temporary folder and never opens your own; --demo --team
// has three people who sign in and share projects.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express from 'express';
import { createApp } from './app.js';
import { blobsFromEnv, folderBlobs, memoryBlobs } from './blobs.js';
import { createDemoStorage, createTeamDemoStorage } from './demo.js';
import { createStorageFromEnv } from './storage/index.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
// Optional local settings (see .env.example). Variables already set in the shell win.
if (fs.existsSync(path.join(root, '.env'))) process.loadEnvFile(path.join(root, '.env'));
const args = process.argv.slice(2);
const production = args.includes('--prod');
const openOnStart = args.includes('--open');
const demo = args.includes('--demo');
const team = demo && args.includes('--team');
const port = Number(process.env.PORT) || (team ? 4411 : demo ? 4410 : 4400);
const host = process.env.HOST || '127.0.0.1';
const loopbackOnly = ['127.0.0.1', 'localhost', '::1'].includes(host);
const url = `http://localhost:${port}`;

const dataDir = demo ? path.join(os.tmpdir(), `daily-demo-${port}`) : process.env.DAILY_DATA_DIR || path.join(root, 'data');
const storage = team ? await createTeamDemoStorage() : demo ? await createDemoStorage(dataDir) : createStorageFromEnv({ dataDir });
// The contents of files go next to the data, unless a Blob store is set as on Vercel.
const blobs = team ? memoryBlobs() : (!demo && blobsFromEnv()) || folderBlobs(dataDir);

if (!loopbackOnly && !storage.accounts) {
  console.error(`HOST=${host} would open your data to the whole network without a password.`);
  console.error('Signing in needs a Postgres database: set DATABASE_URL, or remove HOST to use Daily on this computer only.');
  process.exit(1);
}

let vite = null;

const app = express();
app.disable('x-powered-by');
if (loopbackOnly) app.use(localhostOnly);
const daily = createApp({
  storage,
  blobs,
  setupCode: process.env.SETUP_CODE,
  cronSecret: process.env.CRON_SECRET,
  contact: 'https://vercel.com',
  loadRules: () => (vite ? vite.ssrLoadModule('/src/lib/morning.ts') : import('./generated/morning.js')),
});
app.use(daily);

// On Vercel the daily job erases deleted files. Here that happens at the start, and every day it stays on.
const eraseDeletedFiles = () => daily.locals.tidyFiles().catch((err) => console.error('Deleted files could not be erased yet:', err));
if (!storage.accounts || demo) {
  void eraseDeletedFiles();
  setInterval(eraseDeletedFiles, 24 * 60 * 60 * 1000).unref();
}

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
  vite = await createServer({ root, appType: 'spa', server: { middlewareMode: true, ws: { server } } });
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
  console.log(`Data: ${team ? 'made up, in memory' : storage.accounts ? 'Postgres' : storage.open().location}`);
  if (team) console.log(`Sign in as ${storage.demoLogins.join(', ')} with the password "${storage.demoPassword}"`);
  if (openOnStart) openBrowser(url);
});

// Sends the same headers Vercel would (security policy, asset caching), read from vercel.json.
function vercelHeaders(configFile) {
  // The addresses in there are simple enough to be used as regular expressions.
  const rules = (JSON.parse(fs.readFileSync(configFile, 'utf8')).headers ?? []).map((rule) => ({
    pattern: new RegExp(`^${rule.source}$`),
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
