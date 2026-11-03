import { createFileStore } from './file.js';
import { neonDatabase } from './neon.js';
import { createPostgresStore } from './postgres.js';
import { HttpError } from './records.js';

/**
 * Picks where data lives: Postgres when DATABASE_URL (or POSTGRES_URL) is set, otherwise a
 * JSON file in dataDir. On Vercel there is no lasting disk, so a missing database is an error.
 */
export function createStoreFromEnv({ dataDir, env = process.env }) {
  const url = env.DATABASE_URL || env.POSTGRES_URL;
  if (url) return createPostgresStore(neonDatabase(url));
  if (env.VERCEL || !dataDir) {
    return unavailableStore(
      'No database is connected. In Vercel, add a Postgres database (for example Neon, under Storage) ' +
        'so DATABASE_URL is set, then deploy again.',
    );
  }
  return createFileStore(dataDir);
}

function unavailableStore(message) {
  const fail = async () => {
    throw new HttpError(503, message);
  };
  return { kind: 'none', location: null, all: fail, apply: fail, replace: fail };
}
