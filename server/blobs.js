// Where the pieces of files are kept. They arrive here encrypted and without names (see files.js),
// so this only has to store bytes under a path: { put(path, bytes), get(path), remove(paths) }.
// `room` says how much fits, where that is limited.

import fs from 'node:fs/promises';
import path from 'node:path';

/** A folder on this computer. */
export function folderBlobs(folder) {
  const at = (name) => path.join(folder, ...name.split('/'));
  const missing = (err) => {
    if (err.code !== 'ENOENT') throw err;
    return null;
  };
  return {
    async put(name, bytes) {
      await fs.mkdir(path.dirname(at(name)), { recursive: true });
      await fs.writeFile(at(name), bytes);
    },
    get: (name) => fs.readFile(at(name)).catch(missing),
    async remove(names) {
      for (const name of names) await fs.rm(at(name), { force: true });
      // Each file has its own folder.
      for (const dir of new Set(names.map((name) => path.dirname(at(name))))) await fs.rmdir(dir).catch(() => undefined);
    },
  };
}

/** For the demo and the tests. */
export function memoryBlobs() {
  const kept = new Map();
  return {
    kept,
    put: async (name, bytes) => void kept.set(name, bytes),
    get: async (name) => kept.get(name) ?? null,
    remove: async (names) => names.forEach((name) => kept.delete(name)),
  };
}

/**
 * A private store of Vercel Blob. Every call asks for private access, which Vercel refuses for a
 * public store, so files can't end up in one by mistake.
 */
export function vercelBlobs() {
  const sdk = () => import('@vercel/blob');
  return {
    // The free plan includes 1 GB, and in a month 2,000 uploads, 10,000 reads and 10 GB read. It locks
    // the store for 30 days when one of them is used up. Stopping a little before that keeps the
    // files within reach.
    room: { bytes: 900_000_000, uploads: 1_800, reads: 9_000, bytesRead: 9_000_000_000 },
    async put(name, bytes) {
      const { put } = await sdk();
      // Copies on the way to this server are kept as short as possible: a minute.
      await put(name, bytes, { access: 'private', addRandomSuffix: false, allowOverwrite: true, contentType: 'application/octet-stream', cacheControlMaxAge: 60 });
    },
    async get(name) {
      const { get } = await sdk();
      const found = await get(name, { access: 'private', useCache: false });
      return found && Buffer.from(await new Response(found.stream).arrayBuffer());
    },
    async remove(names) {
      const { del } = await sdk();
      await del(names);
    },
  };
}

/** Vercel sets these variables when a Blob store is connected; without one there are no files. */
export const blobsFromEnv = (env = process.env) => (env.BLOB_STORE_ID || env.BLOB_READ_WRITE_TOKEN ? vercelBlobs() : null);
