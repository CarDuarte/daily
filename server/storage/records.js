// The server stores plain records grouped in collections. App logic (ids, ordering, cascades)
// lives in the client; the server checks shapes and access, and keeps them.

export const COLLECTIONS = [
  'meta',
  'projects',
  'groups',
  'tasks',
  'updates',
  'automations',
  'activities',
  'routines',
  'routineChecks',
  'dayNotes',
  'plans',
  'kept',
  'inbox',
];

/** Id of the first account. It is also whose data you see on your own computer, without sign-in. */
export const OWNER = 'owner';

/** The space that holds what everyone shares; each person also has a space named after their id. */
export const TEAM = 'team';

const SHARED = ['projects', 'groups', 'tasks', 'updates', 'automations'];

/** Projects, tasks, updates and labels are shared; time, routines, notes, plans, what you kept in a review and notifications are personal. */
export const isShared = (c, id) => SHARED.includes(c) || (c === 'meta' && id === 'settings');

/** The project that decides who may see a record, or null when everyone may. */
export function projectOf(c, d) {
  if (c === 'projects') return d.id;
  return SHARED.includes(c) && typeof d.projectId === 'string' ? d.projectId : null;
}

const ID_RE = /^[A-Za-z0-9_.:-]{1,100}$/;
const MAX_CHANGES = 20_000;
const MAX_RECORDS = 200_000;
const MAX_RECORD_CHARS = 256 * 1024;
const MAX_NOTICES = 1000;
const MAX_NOTICE_CHARS = 2000;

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

export function countRecords(collections) {
  return Object.fromEntries(COLLECTIONS.map((c) => [c, collections[c]?.length ?? 0]));
}

/** The current time in a form that works in file names and ids: 2026-11-03T10-15-30-123Z. */
export function stamp() {
  return new Date().toISOString().replace(/[:.]/g, '-');
}

function checkCollection(c) {
  if (!COLLECTIONS.includes(c)) throw new HttpError(400, `Unknown collection "${c}"`);
}

function checkId(id) {
  if (typeof id !== 'string' || !ID_RE.test(id)) throw new HttpError(400, `Invalid id "${String(id).slice(0, 40)}"`);
}

function checkRecord(d, maxChars = MAX_RECORD_CHARS) {
  if (!d || typeof d !== 'object' || Array.isArray(d)) throw new HttpError(400, 'Each record must be an object');
  checkId(d.id);
  if (JSON.stringify(d).length > maxChars) throw new HttpError(413, `Record "${d.id}" is too large`);
}

/** The list of files on a task is kept by the server (see files.js), so nobody can add one that isn't theirs to give. */
function withoutFiles(c, d) {
  if (c !== 'tasks' || !d || !('files' in d)) return d;
  const { files, ...rest } = d;
  return rest;
}

/** An empty list would lock everyone out of the project for good. */
function checkMembers({ members }) {
  if (!Array.isArray(members)) return;
  if (!members.length || !members.every((id) => typeof id === 'string')) throw new HttpError(400, 'A private project needs someone who can see it');
}

/**
 * Validates a batch: { put: [{ c, d, patch }], del: [{ c, id }], notify: [{ to, d }] }. A put with
 * `patch` changes only the fields in `d`, of a record that exists. Later entries for the same
 * key win. `notify` leaves a notification for someone else.
 */
export function parseChanges(body) {
  const { put = [], del = [], notify = [] } = body ?? {};
  if (![put, del, notify].every(Array.isArray)) throw new HttpError(400, '"put", "del" and "notify" must be arrays');
  if (put.length + del.length > MAX_CHANGES || notify.length > MAX_NOTICES) throw new HttpError(413, 'Too many changes in one request');
  const puts = new Map();
  for (const { c, d: given, patch } of put.map((x) => x ?? {})) {
    checkCollection(c);
    const p = { c, d: withoutFiles(c, given), patch };
    checkRecord(p.d);
    if (p.c === 'projects') checkMembers(p.d);
    const key = `${p.c}/${p.d.id}`;
    const earlier = puts.get(key);
    if (!p.patch) puts.set(key, { c: p.c, d: p.d });
    else puts.set(key, earlier ? { ...earlier, d: { ...earlier.d, ...p.d } } : { c: p.c, d: p.d, patch: true });
  }
  const dels = new Map();
  for (const x of del) {
    checkCollection(x?.c);
    checkId(x.id);
    if (x.c === 'meta') throw new HttpError(400, 'Settings can be changed, but not deleted');
    dels.set(`${x.c}/${x.id}`, { c: x.c, id: x.id });
  }
  const notices = new Map();
  for (const n of notify) {
    checkId(n?.to);
    checkRecord(n.d, MAX_NOTICE_CHARS);
    notices.set(`${n.to}/${n.d.id}`, { to: n.to, d: n.d });
  }
  return { put: [...puts.values()], del: [...dels.values()], notify: [...notices.values()] };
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
    for (const given of list) {
      const d = withoutFiles(c, given);
      checkRecord(d);
      byId.set(d.id, d);
    }
    out[c] = [...byId.values()];
    count += out[c].length;
  }
  if (count > MAX_RECORDS) throw new HttpError(413, 'Too many records');
  return out;
}
