// Vercel serverless function. vercel.json rewrites every /api/* request here, and the
// request keeps its original path, so the same Express routes serve it.
import { createApp } from '../server/app.js';
import { blobsFromEnv } from '../server/blobs.js';
import { createStorageFromEnv } from '../server/storage/index.js';

// Files can be larger than the 4.5 MB that fit in an answer sent in one piece.
export const config = { supportsResponseStreaming: true };

const { SETUP_CODE = '', CRON_SECRET = '', VERCEL_PROJECT_PRODUCTION_URL = 'vercel.com' } = process.env;

export default createApp({
  storage: createStorageFromEnv({ dataDir: null }),
  blobs: blobsFromEnv(),
  setupCode: SETUP_CODE,
  cronSecret: CRON_SECRET,
  publicDeployment: true,
  contact: `https://${VERCEL_PROJECT_PRODUCTION_URL}`,
  // Bundled from src/lib by "npm run build", because Vercel can't run its TypeScript here.
  loadRules: () => import('../server/generated/morning.js'),
});
