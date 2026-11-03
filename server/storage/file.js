import fs from 'node:fs';
import path from 'node:path';
import { COLLECTIONS } from './records.js';

const KEEP_DAILY_BACKUPS = 14;

/** Local storage: one JSON file, written atomically, with a daily backup copy. */
export function createFileStore(dataDir) {
  const file = path.join(dataDir, 'db.json');
  const backupDir = path.join(dataDir, 'backups');
  fs.mkdirSync(backupDir, { recursive: true });

  let cols = read();
  let lastBackupDay = null;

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

  function snapshot() {
    return Object.fromEntries(COLLECTIONS.map((c) => [c, [...cols[c].values()]]));
  }

  function backupOncePerDay() {
    const day = localDay();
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

  function write() {
    backupOncePerDay();
    const json = JSON.stringify({ version: 1, savedAt: new Date().toISOString(), collections: snapshot() }, null, 2);
    const tmp = `${file}.tmp`;
    fs.writeFileSync(tmp, json);
    replaceFile(tmp, file);
  }

  return {
    kind: 'file',
    location: file,
    async all() {
      return snapshot();
    },
    async apply({ put, del }) {
      for (const { c, id } of del) cols[c].delete(id);
      for (const { c, d } of put) cols[c].set(d.id, d);
      write();
    },
    async replace(collections) {
      if (fs.existsSync(file)) {
        const stamp = new Date().toISOString().replace(/[:.]/g, '-');
        fs.copyFileSync(file, path.join(backupDir, `before-import-${stamp}.json`));
      }
      cols = Object.fromEntries(COLLECTIONS.map((c) => [c, new Map((collections[c] ?? []).map((d) => [d.id, d]))]));
      write();
    },
  };
}

function localDay() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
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
