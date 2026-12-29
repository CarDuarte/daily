import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { COLLECTIONS, countRecords, HttpError, parseCollections, stamp } from './records.js';

const KEEP_DAILY_BACKUPS = 14;
const DAY_MS = 24 * 60 * 60 * 1000;

/** Storage on your own computer: one JSON file and one user, so there are no accounts. */
export function createFileStorage(dataDir, options) {
  const store = createFileStore(dataDir, options);
  return { kind: 'file', accounts: null, open: () => store, files: store.allFiles };
}

/** One JSON file, written atomically, with a daily backup copy. */
function createFileStore(folder, { today = localDay, now = Date.now } = {}) {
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

  // ---------- files on tasks: the same as the table in postgres.js, in a file of its own because
  // it has the keys, which don't belong in backups or exports

  const filesIndex = path.join(folder, 'files', 'index.json');
  const files = new Map((fs.existsSync(filesIndex) ? JSON.parse(fs.readFileSync(filesIndex, 'utf8')) : []).map((f) => [f.id, f]));

  function saveFiles() {
    fs.mkdirSync(path.dirname(filesIndex), { recursive: true });
    writeJson(filesIndex, [...files.values()]);
  }

  /** Writes the list of files on these tasks again, where it differs. */
  function listFiles(taskIds, updatedAt = null) {
    for (const id of taskIds) {
      const task = cols.tasks.get(id);
      if (!task) continue;
      const list = [...files.values()].filter((f) => f.taskId === id && f.ready && !f.removedAt && f.key).map((f) => f.info);
      if (JSON.stringify(list) === JSON.stringify(task.files ?? [])) continue;
      cols.tasks.set(id, { ...task, files: list, ...(updatedAt && { updatedAt }) });
    }
  }

  function changeFile(id, applies, change) {
    const file = files.get(id);
    if (!file?.key || !cols.tasks.has(file.taskId) || !applies(file)) return null;
    Object.assign(file, change);
    saveFiles();
    listFiles([file.taskId], new Date(now()).toISOString());
    return write();
  }

  const arrived = (file) => Object.keys(file.got).length === file.parts && Object.values(file.got).reduce((a, b) => a + b, 0) === file.size;

  /** An update always is in the project of its task, whichever of the two was saved last (see postgres.js). */
  function placeUpdates(put) {
    const moved = put.filter(({ c, d }) => (c === 'tasks' || c === 'updates') && 'projectId' in d);
    const taskIds = new Set(moved.map(({ c, d }) => (c === 'tasks' ? d.id : d.taskId)));
    for (const [id, update] of cols.updates) {
      const task = taskIds.has(update.taskId) && cols.tasks.get(update.taskId);
      if (task && task.projectId !== update.projectId) cols.updates.set(id, { ...update, projectId: task.projectId });
    }
  }

  function snapshot() {
    return Object.fromEntries(COLLECTIONS.map((c) => [c, [...cols[c].values()]]));
  }

  /** Copies the stored data, without the names of files: those have to be gone once a file is erased. */
  function copyTo(target) {
    const data = JSON.parse(fs.readFileSync(file, 'utf8'));
    const tasks = (data.collections?.tasks ?? []).map(({ files: _, ...task }) => task);
    writeJson(target, { ...data, collections: { ...data.collections, tasks } });
  }

  function backupOncePerDay() {
    const day = today();
    if (day === lastBackupDay || !fs.existsSync(file)) return;
    lastBackupDay = day;
    const target = path.join(backupDir, `db-${day}.json`);
    if (!fs.existsSync(target)) copyTo(target);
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
    copyTo(path.join(backupDir, id));
    return id;
  }

  function write() {
    backupOncePerDay();
    const base = version();
    writeJson(file, { version: 1, savedAt: new Date().toISOString(), collections: snapshot() });
    revision += 1;
    return { base, version: version() };
  }

  function replaceAll(collections) {
    backupNow('before-restore');
    cols = Object.fromEntries(COLLECTIONS.map((c) => [c, new Map((collections[c] ?? []).map((d) => [d.id, d]))]));
    listFiles(cols.tasks.keys());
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
      listFiles(put.filter((x) => x.c === 'tasks' && !x.patch).map((x) => x.d.id));
      placeUpdates(put);
      return { ...write(), refused };
    },

    files: {
      mayAdd: async (taskId) => cols.tasks.has(taskId),
      async begin({ id, taskId, info, key, size, parts }) {
        files.set(id, { id, taskId, info, key, size, parts, got: {}, ready: false, addedAt: now() });
        saveFiles();
        return true;
      },
      async underway(id) {
        const file = files.get(id);
        return file?.key && !file.ready ? file : null;
      },
      async received(id, index, bytes) {
        const file = files.get(id);
        if (!file?.key || file.ready) return false;
        file.got[index] = bytes;
        saveFiles();
        return true;
      },
      finish: async (id) => changeFile(id, (f) => !f.removedAt && (f.ready || arrived(f)), { ready: true }),
      remove: async (id) => changeFile(id, (f) => f.ready && !f.removedAt, { removedAt: now() }),
      restore: async (id) => changeFile(id, (f) => f.ready && f.removedAt, { removedAt: null }),
      async find(id) {
        const file = files.get(id);
        return file?.key && file.ready && !file.removedAt && cols.tasks.has(file.taskId) ? file : null;
      },
    },

    allFiles: {
      use: async () => true, // Your own disk has no monthly limits.
      async expire() {
        if (!files.size) return;
        const before = now() - DAY_MS;
        for (const f of files.values()) {
          // Deleted tasks leave no trace here, so this remembers since when one is missing.
          f.lostAt = cols.tasks.has(f.taskId) ? null : f.lostAt ?? now();
          if ((f.removedAt && f.removedAt < before) || (f.lostAt && f.lostAt < before) || (!f.ready && f.addedAt < before)) Object.assign(f, { key: null, info: null });
        }
        saveFiles();
      },
      toRemove: async (after, limit) => [...files.values()].filter((f) => !f.key && f.id > after).sort((a, b) => (a.id < b.id ? -1 : 1)).slice(0, limit),
      async removed(ids) {
        for (const id of ids) files.delete(id);
        saveFiles();
      },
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
      return replaceAll(readBackup(id).collections);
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
