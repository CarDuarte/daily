// Converts between the app's in-memory DB and the record lists the server stores.

import type {
  Automation,
  Changes,
  DB,
  EntityCollection,
  EntityMap,
  Label,
  RawCollections,
  RawRecord,
  Repeat,
  SavedView,
  Settings,
  Task,
  Timer,
  WireCollection,
  WireRecord,
} from '../types';
import {
  activityDefaults,
  automationDefaults,
  defaultSettings,
  groupDefaults,
  noticeDefaults,
  projectDefaults,
  routineDefaults,
  taskDefaults,
} from './logic';

const ENTITY_COLLECTIONS: EntityCollection[] = ['projects', 'groups', 'tasks', 'automations', 'activities', 'routines', 'inbox'];

const isEntity = (c: WireCollection): c is EntityCollection => (ENTITY_COLLECTIONS as string[]).includes(c);

const list = <T>(value: unknown): T[] => (Array.isArray(value) ? value : []);

// ---------- settings: labels are shared, preferences are personal, so they are two records

type Labels = Pick<Settings, 'statuses' | 'priorities' | 'people'>;
type Prefs = Omit<Settings, keyof Labels>;

export const labelsOf = ({ statuses, priorities, people }: Settings): Labels => ({ statuses, priorities, people });
export const prefsOf = ({ views, favorites, collapsed, weekStartsOn, dailyGoalMinutes }: Settings): Prefs => ({
  views,
  favorites,
  collapsed,
  weekStartsOn,
  dailyGoalMinutes,
});

function normalizeLabels(value: unknown, fallback: Label[]): Label[] {
  if (!Array.isArray(value) || !value.length) return fallback;
  return value
    .filter((l): l is Label => Boolean(l) && typeof l.id === 'string' && typeof l.name === 'string')
    .map((l) => ({ ...l, color: typeof l.color === 'string' ? l.color : 'gray' }));
}

function readLabels(raw: Record<string, unknown>): Labels {
  const defaults = defaultSettings();
  const statuses = normalizeLabels(raw.statuses, defaults.statuses).map(
    (s): Label => ({ ...s, kind: s.kind === 'active' || s.kind === 'done' ? s.kind : 'todo' }),
  );
  return {
    statuses: statuses.length ? statuses : defaults.statuses,
    priorities: Array.isArray(raw.priorities) ? normalizeLabels(raw.priorities, []) : defaults.priorities,
    people: Array.isArray(raw.people) ? normalizeLabels(raw.people, []) : [],
  };
}

function readPrefs(raw: Record<string, unknown>): Prefs {
  return {
    views: list<Partial<SavedView>>(raw.views)
      .filter((v): v is SavedView => Boolean(v) && typeof v.id === 'string' && typeof v.name === 'string' && typeof v.query === 'string')
      .map(({ id, name, query }) => ({ id, name, query })),
    favorites: list(raw.favorites),
    collapsed: list(raw.collapsed),
    weekStartsOn: raw.weekStartsOn === 0 ? 0 : 1,
    dailyGoalMinutes:
      typeof raw.dailyGoalMinutes === 'number' && raw.dailyGoalMinutes >= 0 ? raw.dailyGoalMinutes : defaultSettings().dailyGoalMinutes,
  };
}

/** `raw` is one record with both parts, as they were stored before there were accounts. */
export const normalizeSettings = (raw: Record<string, unknown>): Settings => ({ ...readLabels(raw), ...readPrefs(raw) });

// ---------- records

const REPEAT_UNITS: Repeat['unit'][] = ['day', 'week', 'month', 'year'];

function readRepeat(value: unknown): Repeat | null {
  const repeat = value as Partial<Repeat> | null | undefined;
  if (!repeat || !REPEAT_UNITS.includes(repeat.unit!) || !Number.isInteger(repeat.every) || repeat.every! < 1) return null;
  return repeat as Repeat;
}

/** Fills in what a stored record lacks, for example because it is older than a field. */
const READERS: { [C in EntityCollection]: (r: RawRecord, settings: Settings) => EntityMap[C] } = {
  projects: (r) => ({ ...projectDefaults(), ...r, members: Array.isArray(r.members) ? r.members : null }) as EntityMap['projects'],
  groups: (r) => ({ ...groupDefaults(), ...r }) as EntityMap['groups'],
  tasks: (r, settings) =>
    ({ ...taskDefaults(settings), ...r, tags: list(r.tags), subtasks: list(r.subtasks), repeat: readRepeat(r.repeat) }) as Task,
  automations: (r) => ({ ...automationDefaults(), ...r, if: list(r.if), then: list(r.then) }) as Automation,
  activities: (r) => ({ ...activityDefaults(), ...r }) as EntityMap['activities'],
  routines: (r) => ({ ...routineDefaults(), ...r }) as EntityMap['routines'],
  inbox: (r) => ({ ...noticeDefaults(), ...r }) as EntityMap['inbox'],
};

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
  const settings: Settings = { ...readLabels(stored), ...readPrefs(meta.get('prefs') ?? stored) };
  if (!meta.has('prefs')) {
    settings.favorites = (cols.projects ?? []).filter((p) => p.favorite).map((p) => p.id);
    settings.collapsed = (cols.groups ?? []).filter((g) => g.collapsed).map((g) => g.id);
  }
  const plans = Object.fromEntries((cols.plans ?? []).map((r) => [r.id, typeof r.date === 'string' ? r.date : null]));
  return withPrefs({
    settings,
    timer: (meta.get('timer')?.timer as Timer | null | undefined) ?? null,
    projects: readAll('projects', cols, settings),
    groups: readAll('groups', cols, settings),
    tasks: readAll('tasks', cols, settings).map((t) => withPlan(t, plans)),
    automations: readAll('automations', cols, settings),
    activities: readAll('activities', cols, settings),
    routines: readAll('routines', cols, settings),
    inbox: readAll('inbox', cols, settings),
    routineChecks: Object.fromEntries((cols.routineChecks ?? []).map((r) => [r.id, list<string>(r.routineIds)])),
    dayNotes: Object.fromEntries((cols.dayNotes ?? []).map((r) => [r.id, typeof r.text === 'string' ? r.text : ''])),
    plans,
  });
}

export function toCollections(db: DB): Record<WireCollection, WireRecord[]> {
  return {
    meta: [recordOf(db, 'meta', 'settings')!, recordOf(db, 'meta', 'prefs')!, recordOf(db, 'meta', 'timer')!],
    projects: db.projects.map((p) => withoutPersonal('projects', p)),
    groups: db.groups.map((g) => withoutPersonal('groups', g)),
    tasks: db.tasks.map((t) => withoutPersonal('tasks', t)),
    automations: db.automations,
    activities: db.activities,
    routines: db.routines,
    inbox: db.inbox,
    routineChecks: Object.entries(db.routineChecks).map(([id, routineIds]) => ({ id, routineIds })),
    dayNotes: Object.entries(db.dayNotes).map(([id, text]) => ({ id, text })),
    plans: db.tasks.filter((t) => t.plannedFor).map((t) => ({ id: t.id, date: t.plannedFor })),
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
  if (id === 'settings') return { id, ...labelsOf(db.settings) };
  if (id === 'prefs') return { id, ...prefsOf(db.settings) };
  return id === 'timer' ? { id, timer: db.timer } : undefined;
}

/** Every record of the DB as one batch of writes (used to store the first-run data). */
export function everything(db: DB): Changes {
  const put = Object.entries(toCollections(db)).flatMap(([c, records]) => records.map((d) => ({ c: c as WireCollection, d })));
  return { put, del: [] };
}

/** Stores the personal fields of changed records apart, and leaves out records nothing else changed on. */
export function splitPersonal(db: DB, changes: Changes): Changes {
  const put: Changes['put'] = [];
  const prefs = prefsOf(db.settings);
  const toggle = (ids: string[], id: string, on: boolean) => (on ? [...ids.filter((x) => x !== id), id] : ids.filter((x) => x !== id));
  let prefsChanged = false;
  for (const { c, d } of changes.put) {
    const field = PERSONAL[c];
    if (!field || !(field in d)) {
      put.push({ c, d });
      continue;
    }
    const value = (d as RawRecord)[field];
    const before = (db[c as EntityCollection] as WireRecord[]).find((r) => r.id === d.id) as RawRecord | undefined;
    if (c === 'tasks') {
      if ((before?.[field] ?? null) !== (value ?? null)) put.push({ c: 'plans', d: { id: d.id, date: value ?? null } as WireRecord });
    } else if (Boolean(before?.[field]) !== Boolean(value)) {
      const key = c === 'projects' ? 'favorites' : 'collapsed';
      prefs[key] = toggle(prefs[key], d.id, Boolean(value));
      prefsChanged = true;
    }
    const shared = withoutPersonal(c, d);
    const same = before && Object.keys(shared).every((key) => key === 'updatedAt' || shared[key] === before[key]);
    if (!same) put.push({ c, d: shared });
  }
  if (prefsChanged && !put.some((p) => p.c === 'meta' && p.d.id === 'prefs')) put.push({ c: 'meta', d: { id: 'prefs', ...prefs } });
  return { ...changes, put };
}

/** Applies a batch to the in-memory DB exactly as the server will store it. */
export function applyChanges(db: DB, changes: Changes): DB {
  const next: DB = { ...db };
  const puts = new Map<EntityCollection, Map<string, RawRecord>>();
  const dels = new Map<EntityCollection, Set<string>>();
  const planned = new Set<string>();

  for (const { c, id } of changes.del) {
    if (isEntity(c)) {
      if (!dels.has(c)) dels.set(c, new Set());
      dels.get(c)!.add(id);
    } else if (c === 'meta') {
      if (id === 'timer') next.timer = null;
    } else {
      next[c] = { ...next[c] } as never;
      delete next[c][id];
      if (c === 'plans') planned.add(id);
    }
  }

  for (const { c, d } of changes.put) {
    const rec = d as RawRecord;
    if (isEntity(c)) {
      if (!puts.has(c)) puts.set(c, new Map());
      puts.get(c)!.set(d.id, rec);
    } else if (c === 'meta') {
      if (d.id === 'settings') next.settings = { ...next.settings, ...readLabels(rec) };
      else if (d.id === 'prefs') next.settings = { ...next.settings, ...readPrefs(rec) };
      else if (d.id === 'timer') next.timer = (rec.timer as Timer | null) ?? null;
    } else if (c === 'routineChecks') {
      next.routineChecks = { ...next.routineChecks, [d.id]: list<string>(rec.routineIds) };
    } else if (c === 'dayNotes') {
      next.dayNotes = { ...next.dayNotes, [d.id]: typeof rec.text === 'string' ? rec.text : '' };
    } else {
      next.plans = { ...next.plans, [d.id]: typeof rec.date === 'string' ? rec.date : null };
      planned.add(d.id);
    }
  }

  for (const c of ENTITY_COLLECTIONS) {
    const removed = dels.get(c);
    const upserts = puts.get(c);
    if (!removed && !upserts) continue;
    const read = (rec: RawRecord): WireRecord => {
      const record = READERS[c](rec, next.settings);
      return c === 'tasks' ? withPlan(record as Task, next.plans) : record;
    };
    const seen = new Set<string>();
    const updated: WireRecord[] = [];
    for (const item of next[c] as WireRecord[]) {
      const replacement = upserts?.get(item.id);
      if (!replacement && removed?.has(item.id)) continue;
      seen.add(item.id);
      updated.push(replacement ? read(replacement) : item);
    }
    for (const [id, rec] of upserts ?? []) if (!seen.has(id)) updated.push(read(rec));
    (next as unknown as Record<EntityCollection, WireRecord[]>)[c] = updated;
  }

  if (planned.size) next.tasks = next.tasks.map((t) => (planned.has(t.id) ? { ...t, plannedFor: next.plans[t.id] ?? null } : t));
  return next.settings !== db.settings || puts.has('projects') || puts.has('groups') ? withPrefs(next) : next;
}
