// The server stores plain records grouped in collections. All app logic (ids, ordering,
// cascades) lives in the client; the server validates shapes and persists them.

export const COLLECTIONS = [
  'meta',
  'projects',
  'groups',
  'tasks',
  'activities',
  'routines',
  'routineChecks',
  'dayNotes',
];

const ID_RE = /^[A-Za-z0-9_.:-]{1,100}$/;
const MAX_CHANGES = 20_000;
const MAX_RECORDS = 200_000;
const MAX_RECORD_CHARS = 256 * 1024;

export class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
    this.expose = true;
  }
}

export function emptyCollections() {
  return Object.fromEntries(COLLECTIONS.map((c) => [c, []]));
}

function checkCollection(c) {
  if (!COLLECTIONS.includes(c)) throw new HttpError(400, `Unknown collection "${c}"`);
}

function checkId(id) {
  if (typeof id !== 'string' || !ID_RE.test(id)) throw new HttpError(400, `Invalid id "${String(id).slice(0, 40)}"`);
}

function checkRecord(d) {
  if (!d || typeof d !== 'object' || Array.isArray(d)) throw new HttpError(400, 'Each record must be an object');
  checkId(d.id);
  if (JSON.stringify(d).length > MAX_RECORD_CHARS) throw new HttpError(413, `Record "${d.id}" is too large`);
}

/** Validates a batch: { put: [{ c, d }], del: [{ c, id }] }. Later entries for the same key win. */
export function parseChanges(body) {
  const put = body?.put ?? [];
  const del = body?.del ?? [];
  if (!Array.isArray(put) || !Array.isArray(del)) throw new HttpError(400, '"put" and "del" must be arrays');
  if (put.length + del.length > MAX_CHANGES) throw new HttpError(413, 'Too many changes in one request');
  const puts = new Map();
  for (const p of put) {
    checkCollection(p?.c);
    checkRecord(p.d);
    puts.set(`${p.c}/${p.d.id}`, { c: p.c, d: p.d });
  }
  const dels = new Map();
  for (const x of del) {
    checkCollection(x?.c);
    checkId(x.id);
    dels.set(`${x.c}/${x.id}`, { c: x.c, id: x.id });
  }
  return { put: [...puts.values()], del: [...dels.values()] };
}

/** Validates a full replacement: { [collection]: record[] }. Unknown collections are ignored. */
export function parseCollections(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw new HttpError(400, 'Expected an object with one array per collection');
  }
  const out = emptyCollections();
  let count = 0;
  for (const c of COLLECTIONS) {
    const list = input[c] ?? [];
    if (!Array.isArray(list)) throw new HttpError(400, `"${c}" must be an array`);
    const byId = new Map();
    for (const d of list) {
      checkRecord(d);
      byId.set(d.id, d);
    }
    out[c] = [...byId.values()];
    count += out[c].length;
  }
  if (count > MAX_RECORDS) throw new HttpError(413, 'Too many records');
  return out;
}
