import { createFileStorage } from './file.js';
import { neonDatabase } from './neon.js';
import { createPostgresStorage } from './postgres.js';
import { HttpError } from './records.js';

/**
 * Picks where data lives: Postgres, with an account for each person, when DATABASE_URL (or
 * POSTGRES_URL) is set; otherwise a JSON file in dataDir, for one person on their own computer.
 * On Vercel there is no lasting disk, so a missing database is an error.
 */
export function createStorageFromEnv({ dataDir, env = process.env }) {
  const url = env.DATABASE_URL || env.POSTGRES_URL;
  if (url) return createPostgresStorage(neonDatabase(url));
  if (env.VERCEL || !dataDir) {
    return unavailableStorage(
      'No database is connected. In Vercel, add a Postgres database (for example Neon, under Storage) ' +
        'so DATABASE_URL is set, then deploy again.',
    );
  }
  return createFileStorage(dataDir);
}

/** Answers everything with the reason there is no storage. */
function unavailableStorage(message) {
  const fail = async () => {
    throw new HttpError(503, message);
  };
  const failing = new Proxy({}, { get: () => fail });
  return { kind: 'none', accounts: failing, open: () => failing, files: failing, countLogin: fail, clearLogins: fail };
}
