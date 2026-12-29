// Converts between the app's in-memory DB and the record lists the server stores.

import type { Changes, DB, EntityCollection, EntityMap, Put, RawCollections, RawRecord, Settings, Task, Timer, Update, WireCollection, WireRecord } from '../types';
import { type Labels, list, type Prefs, READERS, readLabels, readPrefs } from './read';

const ENTITY_COLLECTIONS: EntityCollection[] = ['projects', 'groups', 'tasks', 'updates', 'automations', 'activities', 'routines', 'inbox'];

const isEntity = (c: WireCollection): c is EntityCollection => (ENTITY_COLLECTIONS as string[]).includes(c);

// ---------- settings: labels are shared, preferences are personal, so they are two records

export const labelsOf = ({ statuses, priorities, people }: Settings): Labels => ({ statuses, priorities, people });
export const prefsOf = ({ views, favorites, collapsed, inboxProject, weekStartsOn, dailyGoalMinutes }: Settings): Prefs => ({
  views,
  favorites,
  collapsed,
  inboxProject,
  weekStartsOn,
  dailyGoalMinutes,
});

/** `raw` is one record with both parts, as they were stored before there were accounts. */
export const normalizeSettings = (raw: Record<string, unknown>): Settings => ({ ...readLabels(raw), ...readPrefs(raw) });

// ---------- records

const readAll = <C extends EntityCollection>(c: C, cols: RawCollections, settings: Settings) =>
  (cols[c] ?? []).map((r) => READERS[c](r, settings) as EntityMap[C]);

// ---------- personal fields on shared records
//
// When you planned a task, which projects you starred and which groups you folded is nobody
// else's business, so those fields are stored in your own space and only shown on the records.

const PERSONAL: Partial<Record<WireCollection, string>> = { tasks: 'plannedFor', projects: 'favorite', groups: 'collapsed' };

function withoutPersonal(c: WireCollection, record: WireRecord): RawRecord {
  const field = PERSONAL[c];
  if (!field || !(field in record)) return record as RawRecord;
  const { [field]: _, ...shared } = record as RawRecord;
  return shared as RawRecord;
}

/** Tasks stored before plans were personal carry their date themselves; a plan record overrides it. */
const withPlan = (task: Task, plans: DB['plans']): Task =>
  task.id in plans && plans[task.id] !== task.plannedFor ? { ...task, plannedFor: plans[task.id] } : task;

function withPrefs(db: DB): DB {
  const { favorites, collapsed } = db.settings;
  const mark = <T extends { id: string }>(records: T[], field: keyof T, ids: string[]) =>
    records.map((r) => (r[field] === ids.includes(r.id) ? r : { ...r, [field]: ids.includes(r.id) }));
  return { ...db, projects: mark(db.projects, 'favorite', favorites), groups: mark(db.groups, 'collapsed', collapsed) };
}

/** Builds the DB from server records, or returns null when there is no data yet. */
export function fromServer(cols: RawCollections): DB | null {
  const meta = new Map((cols.meta ?? []).map((r) => [r.id, r]));
  const stored = meta.get('settings');
  if (!stored) return null;
  // Before there were accounts, preferences were part of the settings and the projects. They still
  // count for those you haven't changed since.
  const earlier = {
    ...stored,
    favorites: (cols.projects ?? []).filter((p) => p.favorite).map((p) => p.id),
    collapsed: (cols.groups ?? []).filter((g) => g.collapsed).map((g) => g.id),
  };
  const settings: Settings = { ...readLabels(stored), ...readPrefs({ ...earlier, ...meta.get('prefs') }) };
  const plans = Object.fromEntries((cols.plans ?? []).map((r) => [r.id, typeof r.date === 'string' ? r.date : null]));
  const kept = Object.fromEntries((cols.kept ?? []).flatMap((r) => (typeof r.keptOn === 'string' ? [[r.id, r.keptOn]] : [])));
  return withPrefs({
    settings,
    timer: (meta.get('timer')?.timer as Timer | null | undefined) ?? null,
    projects: readAll('projects', cols, settings),
    groups: readAll('groups', cols, settings),
    tasks: readAll('tasks', cols, settings).map((t) => withPlan(t, plans)),
    updates: readAll('updates', cols, settings),
    automations: readAll('automations', cols, settings),
    activities: readAll('activities', cols, settings),
    routines: readAll('routines', cols, settings),
    inbox: readAll('inbox', cols, settings),
    routineChecks: Object.fromEntries((cols.routineChecks ?? []).map((r) => [r.id, list<string>(r.routineIds)])),
    dayNotes: Object.fromEntries((cols.dayNotes ?? []).map((r) => [r.id, typeof r.text === 'string' ? r.text : ''])),
    plans,
    kept,
  });
}

export function toCollections(db: DB): Record<WireCollection, WireRecord[]> {
  return {
    meta: [recordOf(db, 'meta', 'settings')!, recordOf(db, 'meta', 'prefs')!, recordOf(db, 'meta', 'timer')!],
    projects: db.projects.map((p) => withoutPersonal('projects', p)),
    groups: db.groups.map((g) => withoutPersonal('groups', g)),
    tasks: db.tasks.map((t) => withoutPersonal('tasks', t)),
    updates: db.updates,
    automations: db.automations,
    activities: db.activities,
    routines: db.routines,
    inbox: db.inbox,
    routineChecks: Object.entries(db.routineChecks).map(([id, routineIds]) => ({ id, routineIds })),
    dayNotes: Object.entries(db.dayNotes).map(([id, text]) => ({ id, text })),
    plans: db.tasks.filter((t) => t.plannedFor).map((t) => ({ id: t.id, date: t.plannedFor })),
    kept: Object.entries(db.kept).map(([id, keptOn]) => ({ id, keptOn })),
  };
}

/** One record as the server stores it, or undefined when it doesn't exist. */
export function recordOf(db: DB, c: WireCollection, id: string): RawRecord | undefined {
  if (isEntity(c)) {
    const record = (db[c] as WireRecord[]).find((r) => r.id === id);
    return record && withoutPersonal(c, record);
  }
  if (c === 'routineChecks') return id in db.routineChecks ? { id, routineIds: db.routineChecks[id] } : undefined;
  if (c === 'dayNotes') return id in db.dayNotes ? { id, text: db.dayNotes[id] } : undefined;
  if (c === 'plans') {
    const plannedFor = db.tasks.find((t) => t.id === id)?.plannedFor;
    return id in db.plans || plannedFor ? { id, date: plannedFor ?? null } : undefined;
  }
  if (c === 'kept') return id in db.kept ? { id, keptOn: db.kept[id] } : undefined;
  if (id === 'settings') return { id, ...labelsOf(db.settings) };
  if (id === 'prefs') return { id, ...prefsOf(db.settings) };
  return id === 'timer' ? { id, timer: db.timer } : undefined;
}

/** Every record of the DB as one batch of writes (used to store the first-run data). */
export function everything(db: DB): Changes {
  const put = Object.entries(toCollections(db)).flatMap(([c, records]) => records.map((d) => ({ c: c as WireCollection, d })));
  return { put, del: [] };
}

// ---------- changes

/** The same content; the database may order an object's keys differently. */
export const sameValue = (a: unknown, b: unknown): boolean => a === b || (typeof a === 'object' && typeof b === 'object' && stable(a) === stable(b));

const stable = (value: unknown): string =>
  JSON.stringify(value, (_, v: unknown) =>
    v && typeof v === 'object' && !Array.isArray(v) ? Object.fromEntries(Object.entries(v).sort(([x], [y]) => (x < y ? -1 : 1))) : v,
  );

/** The fields of `after` that differ, apart from when it was changed. */
export const changedFields = (before: object, after: object): string[] =>
  Object.keys(after).filter((key) => key !== 'updatedAt' && !sameValue(after[key as never], before[key as never]));

/** What someone changed in a form: the fields that differ from when it was opened. */
export const onlyChanged = <T extends object>(opened: object, now: T): Partial<T> =>
  Object.fromEntries(changedFields(opened, now).map((key) => [key, now[key as keyof T]])) as Partial<T>;

/** These have one value each, so they are always stored whole. */
const WHOLE: WireCollection[] = ['routineChecks', 'dayNotes', 'plans', 'kept'];

/** With `active` the time of a change is stored even when no other field differs. */
function difference(c: WireCollection, before: RawRecord | undefined, after: RawRecord, active: boolean): Put | null {
  if (!before) return { c, d: after };
  const changed = changedFields(before, after);
  if (!changed.length && !(active && before.updatedAt !== after.updatedAt)) return null;
  if (WHOLE.includes(c)) return { c, d: after };
  if ('updatedAt' in after) changed.push('updatedAt');
  return { c, d: Object.fromEntries(['id', ...changed].map((key) => [key, after[key]])) as RawRecord, patch: true };
}

/**
 * What to store for a change. Personal fields go to your own space. Of a record that exists only
 * the fields that differ are sent, so people who change different things about the same task
 * don't undo each other's work, and a task someone deleted doesn't come back.
 */
export function toStore(db: DB, changes: Changes): Changes {
  const put: Put[] = [];
  /** Tasks that an update is written on. That counts as activity, although nothing about the task itself changes. */
  const active = new Set<unknown>();
  const add = (c: WireCollection, before: RawRecord | undefined, after: RawRecord) => {
    const change = difference(c, before, after, c === 'tasks' && active.has(after.id));
    if (change) put.push(change);
  };
  const byId = new Map<WireCollection, Map<string, WireRecord>>();
  const find = (c: WireCollection, id: string): RawRecord | undefined => {
    if (!isEntity(c)) return recordOf(db, c, id);
    if (!byId.has(c)) byId.set(c, new Map((db[c] as WireRecord[]).map((r) => [r.id, r])));
    return byId.get(c)!.get(id) as RawRecord | undefined;
  };
  const prefs = prefsOf(db.settings);
  const toggle = (ids: string[], id: string, on: boolean) => (on ? [...ids.filter((x) => x !== id), id] : ids.filter((x) => x !== id));
  for (const { c, d } of changes.put) if (c === 'updates') active.add((d as Update).taskId);
  for (const { c, id } of changes.del) if (c === 'updates') active.add(find(c, id)?.taskId);

  for (const { c, d } of changes.put) {
    const before = find(c, d.id);
    const field = PERSONAL[c];
    if (field && field in d) {
      const value = (d as RawRecord)[field] ?? null;
      if (c === 'tasks') {
        if ((before?.[field] ?? null) !== value) put.push({ c: 'plans', d: { id: d.id, date: value } as WireRecord });
      } else if (Boolean(before?.[field]) !== Boolean(value)) {
        const key = c === 'projects' ? 'favorites' : 'collapsed';
        prefs[key] = toggle(prefs[key], d.id, Boolean(value));
      }
    }
    add(c, before, withoutPersonal(c, d));
  }
  add('meta', recordOf(db, 'meta', 'prefs'), { id: 'prefs', ...prefs });
  // Two changes of one record, for example by hand and by an automation, become one.
  return { ...changes, ...combine([{ put, del: changes.del }]) };
}

/** Joins changes made one after the other into one with the same result. */
export function combine(list: Changes[]): Changes {
  const latest = new Map<string, { put: Put } | { del: Changes['del'][number] }>();
  for (const changes of list) {
    // Within one change deletions come first, the same as on the server.
    for (const del of changes.del) latest.set(`${del.c}/${del.id}`, { del });
    for (const put of changes.put) {
      const key = `${put.c}/${put.d.id}`;
      const earlier = latest.get(key);
      if (!put.patch || !earlier) latest.set(key, { put });
      else if ('put' in earlier) latest.set(key, { put: { ...earlier.put, d: { ...earlier.put.d, ...put.d } } });
    }
  }
  const joined: Changes = { put: [], del: [] };
  for (const change of latest.values()) {
    if ('put' in change) joined.put.push(change.put);
    else joined.del.push(change.del);
  }
  const notify = list.flatMap((changes) => changes.notify ?? []);
  return notify.length ? { ...joined, notify } : joined;
}

/**
 * An update always is in the project of its task: those that are with it go along when it moves, and
 * a new one goes where the task is by now. The server does the same (see postgres.js).
 */
function placeUpdates(before: DB, next: DB, put: Put[]): DB {
  const placed = (c: WireCollection) => new Set(put.filter((p) => p.c === c && 'projectId' in p.d).map((p) => p.d.id));
  const [moved, written] = [placed('tasks'), placed('updates')];
  if (!moved.size && !written.size) return next;
  const [from, to] = [before, next].map(({ tasks }) => new Map(tasks.map((t) => [t.id, t.projectId])));
  const updates = next.updates.map((u) => {
    const projectId = to.get(u.taskId) ?? u.projectId;
    const goes = written.has(u.id) || (moved.has(u.taskId) && u.projectId === from.get(u.taskId));
    return goes && projectId !== u.projectId ? { ...u, projectId } : u;
  });
  return { ...next, updates };
}

/** Applies a batch to the in-memory DB exactly as the server will store it. */
export const applyChanges = (db: DB, changes: Changes): DB => placeUpdates(db, applyStored(db, changes), changes.put);

/** Takes over changes the server has stored, as they are. What only a newer version of Daily knows is left out. */
export function applyStored(db: DB, changes: Changes): DB {
  const next: DB = { ...db };
  const puts = new Map<EntityCollection, Map<string, Put>>();
  const dels = new Map<EntityCollection, Set<string>>();
  const planned = new Set<string>();

  for (const { c, id } of changes.del) {
    if (isEntity(c)) {
      if (!dels.has(c)) dels.set(c, new Set());
      dels.get(c)!.add(id);
    } else if (c === 'meta') {
      if (id === 'timer') next.timer = null;
    } else if (c in next) {
      next[c] = { ...next[c] } as never;
      delete next[c][id];
      if (c === 'plans') planned.add(id);
    }
  }

  for (const change of changes.put) {
    const { c, d } = change;
    const rec = d as RawRecord;
    if (isEntity(c)) {
      if (!puts.has(c)) puts.set(c, new Map());
      puts.get(c)!.set(d.id, change);
    } else if (c === 'meta') {
      if (d.id === 'settings') next.settings = { ...next.settings, ...readLabels({ ...labelsOf(next.settings), ...rec }) };
      else if (d.id === 'prefs') next.settings = { ...next.settings, ...readPrefs({ ...prefsOf(next.settings), ...rec }) };
      else if (d.id === 'timer') next.timer = (rec.timer as Timer | null) ?? null;
    } else if (c === 'routineChecks') {
      next.routineChecks = { ...next.routineChecks, [d.id]: list<string>(rec.routineIds) };
    } else if (c === 'dayNotes') {
      next.dayNotes = { ...next.dayNotes, [d.id]: typeof rec.text === 'string' ? rec.text : '' };
    } else if (c === 'plans') {
      next.plans = { ...next.plans, [d.id]: typeof rec.date === 'string' ? rec.date : null };
      planned.add(d.id);
    } else if (c === 'kept' && typeof rec.keptOn === 'string') {
      // The field isn't called "date", because a tab from before there were reviews takes these for plans.
      next.kept = { ...next.kept, [d.id]: rec.keptOn };
    }
  }

  for (const c of ENTITY_COLLECTIONS) {
    const removed = dels.get(c);
    const upserts = puts.get(c);
    if (!removed && !upserts) continue;
    const read = ({ d, patch }: Put, before?: WireRecord): WireRecord => {
      const record = READERS[c]((patch ? { ...before, ...d } : d) as RawRecord, next.settings);
      return c === 'tasks' ? withPlan(record as Task, next.plans) : record;
    };
    const seen = new Set<string>();
    const updated: WireRecord[] = [];
    for (const item of next[c] as WireRecord[]) {
      const change = upserts?.get(item.id);
      if (removed?.has(item.id) && (!change || change.patch)) continue;
      seen.add(item.id);
      updated.push(change ? read(change, item) : item);
    }
    for (const [id, change] of upserts ?? []) if (!seen.has(id) && !change.patch) updated.push(read(change));
    (next as unknown as Record<EntityCollection, WireRecord[]>)[c] = updated;
  }

  if (planned.size) next.tasks = next.tasks.map((t) => (planned.has(t.id) ? { ...t, plannedFor: next.plans[t.id] ?? null } : t));
  return next.settings !== db.settings || puts.has('projects') || puts.has('groups') ? withPrefs(next) : next;
}
