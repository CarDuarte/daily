import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { COLLECTIONS, countRecords, HttpError, parseCollections, stamp } from './records.js';

const KEEP_DAILY_BACKUPS = 14;

/** Storage on your own computer: one JSON file and one user, so there are no accounts. */
export function createFileStorage(dataDir, options) {
  const store = createFileStore(dataDir, options);
  return { kind: 'file', accounts: null, open: () => store };
}

/** One JSON file, written atomically, with a daily backup copy. */
function createFileStore(folder, { today = localDay } = {}) {
  const file = path.join(folder, 'db.json');
  const backupDir = path.join(folder, 'backups');
  fs.mkdirSync(backupDir, { recursive: true });

  let cols = read();
  let lastBackupDay = null;
  // Changes with every write. The random part differs on each start, so browsers reload
  // everything in case the file was edited or restored by hand in the meantime.
  const run = crypto.randomBytes(4).toString('hex');
  let revision = 0;

  function read() {
    const maps = Object.fromEntries(COLLECTIONS.map((c) => [c, new Map()]));
    if (!fs.existsSync(file)) return maps;
    let parsed;
    try {
      parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
    } catch (err) {
      throw new Error(`Could not read ${file}: ${err.message}. Fix the file or restore one from ${backupDir}.`);
    }
    for (const c of COLLECTIONS) {
      for (const rec of parsed?.collections?.[c] ?? []) {
        if (rec && typeof rec.id === 'string') maps[c].set(rec.id, rec);
      }
    }
    return maps;
  }

  const version = () => `${run}-${revision}`;

  function snapshot() {
    return Object.fromEntries(COLLECTIONS.map((c) => [c, [...cols[c].values()]]));
  }

  function backupOncePerDay() {
    const day = today();
    if (day === lastBackupDay || !fs.existsSync(file)) return;
    lastBackupDay = day;
    const target = path.join(backupDir, `db-${day}.json`);
    if (!fs.existsSync(target)) fs.copyFileSync(file, target);
    const daily = fs
      .readdirSync(backupDir)
      .filter((f) => /^db-\d{4}-\d{2}-\d{2}\.json$/.test(f))
      .sort();
    for (const old of daily.slice(0, -KEEP_DAILY_BACKUPS)) fs.rmSync(path.join(backupDir, old), { force: true });
  }

  /** Copies the current data into the backup folder; does nothing when there is no data yet. */
  function backupNow(kind) {
    if (!fs.existsSync(file)) return null;
    const id = `${kind}-${stamp()}.json`;
    fs.copyFileSync(file, path.join(backupDir, id));
    return id;
  }

  function write() {
    backupOncePerDay();
    const base = version();
    writeJson(file, { version: 1, savedAt: new Date().toISOString(), collections: snapshot() });
    revision += 1;
    return { base, version: version() };
  }

  function replaceAll(collections, kind) {
    backupNow(kind);
    cols = Object.fromEntries(COLLECTIONS.map((c) => [c, new Map((collections[c] ?? []).map((d) => [d.id, d]))]));
    return write();
  }

  const backupFiles = () => fs.readdirSync(backupDir).filter((f) => f.endsWith('.json'));

  function readBackup(id) {
    // Only names from the listing are opened, so an id can't point outside the folder.
    if (!backupFiles().includes(id)) throw new HttpError(404, 'That backup no longer exists');
    try {
      const parsed = JSON.parse(fs.readFileSync(path.join(backupDir, id), 'utf8'));
      return { savedAt: parsed.savedAt, collections: parseCollections(parsed.collections) };
    } catch (err) {
      throw new HttpError(422, `That backup can't be read: ${err.message}`);
    }
  }

  return {
    location: file,

    async state(since) {
      const current = version();
      return { version: current, collections: since === current ? null : snapshot() };
    },

    /** Saves a batch; `refused` lists the records it couldn't change because they were deleted. */
    async apply({ put, del }) {
      const refused = [];
      for (const { c, id } of del) cols[c].delete(id);
      for (const { c, d, patch } of put) {
        const stored = cols[c].get(d.id);
        if (patch && !stored && c !== 'meta') refused.push({ c, id: d.id });
        else cols[c].set(d.id, patch ? { ...stored, ...d } : d);
      }
      return { ...write(), refused };
    },

    async replace(collections) {
      return replaceAll(collections, 'before-import');
    },

    async backups() {
      return backupFiles()
        .flatMap((id) => {
          try {
            const { savedAt, collections } = readBackup(id);
            const modified = fs.statSync(path.join(backupDir, id)).mtime.toISOString();
            return [{ id, kind: kindOf(id), savedAt: savedAt ?? modified, counts: countRecords(collections) }];
          } catch {
            return []; // A half-written or foreign file isn't something to restore.
          }
        })
        .sort((a, b) => b.savedAt.localeCompare(a.savedAt));
    },

    async backup() {
      return backupNow('manual');
    },

    async readBackup(id) {
      return readBackup(id).collections;
    },

    async restore(id) {
      return replaceAll(readBackup(id).collections, 'before-restore');
    },
  };
}

function kindOf(file) {
  if (/^db-\d{4}-\d{2}-\d{2}\.json$/.test(file)) return 'daily';
  return /^(before-import|before-restore|manual)-/.exec(file)?.[1] ?? 'other';
}

function localDay() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

/** Writes to a temporary file first, so a crash can't leave half a file behind. */
function writeJson(file, data) {
  const tmp = `${file}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2));
  replaceFile(tmp, file);
}

// On Windows a rename can briefly fail while another process (antivirus, an editor) has the file open.
function replaceFile(from, to) {
  for (let attempt = 0; ; attempt++) {
    try {
      fs.renameSync(from, to);
      return;
    } catch (err) {
      if (!['EPERM', 'EBUSY', 'EACCES'].includes(err.code)) throw err;
      if (attempt >= 10) {
        fs.copyFileSync(from, to);
        fs.rmSync(from, { force: true });
        return;
      }
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 25);
    }
  }
}
