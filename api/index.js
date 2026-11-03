// Vercel serverless function. vercel.json rewrites every /api/* request here, and the
// request keeps its original path, so the same Express routes serve it.
import { createApp } from '../server/app.js';
import { createAuthFromEnv } from '../server/auth.js';
import { createStoreFromEnv } from '../server/storage/index.js';

export default createApp({ store: createStoreFromEnv({ dataDir: null }), auth: createAuthFromEnv() });
