// Converts between the app's in-memory DB and the record lists the server stores.

import type {
  Activity,
  Changes,
  DB,
  EntityCollection,
  Group,
  Label,
  Project,
  RawRecord,
  Routine,
  Settings,
  Task,
  Timer,
  WireCollection,
  WireRecord,
} from '../types';
import { activityDefaults, defaultSettings, groupDefaults, projectDefaults, routineDefaults, taskDefaults } from './logic';

export const ENTITY_COLLECTIONS: EntityCollection[] = ['projects', 'groups', 'tasks', 'activities', 'routines'];

const isEntity = (c: WireCollection): c is EntityCollection => (ENTITY_COLLECTIONS as string[]).includes(c);

function withoutId(rec: RawRecord): Record<string, unknown> {
  const copy: Record<string, unknown> = { ...rec };
  delete copy.id;
  return copy;
}

function normalizeLabels(value: unknown, fallback: Label[]): Label[] {
  if (!Array.isArray(value) || !value.length) return fallback;
  return value
    .filter((l): l is Label => Boolean(l) && typeof l.id === 'string' && typeof l.name === 'string')
    .map((l) => ({ ...l, color: typeof l.color === 'string' ? l.color : 'gray' }));
}

export function normalizeSettings(raw: Record<string, unknown>): Settings {
  const defaults = defaultSettings();
  const statuses = normalizeLabels(raw.statuses, defaults.statuses).map(
    (s): Label => ({ ...s, kind: s.kind === 'active' || s.kind === 'done' ? s.kind : 'todo' }),
  );
  return {
    statuses: statuses.length ? statuses : defaults.statuses,
    priorities: Array.isArray(raw.priorities) ? normalizeLabels(raw.priorities, []) : defaults.priorities,
    people: Array.isArray(raw.people) ? normalizeLabels(raw.people, []) : [],
    weekStartsOn: raw.weekStartsOn === 0 ? 0 : 1,
    dailyGoalMinutes:
      typeof raw.dailyGoalMinutes === 'number' && raw.dailyGoalMinutes >= 0 ? raw.dailyGoalMinutes : defaults.dailyGoalMinutes,
  };
}

/** Builds the DB from server records, or returns null when there is no data yet. */
export function fromServer(cols: Partial<Record<WireCollection, RawRecord[]>>): DB | null {
  const meta = new Map((cols.meta ?? []).map((r) => [r.id, r]));
  const settingsRecord = meta.get('settings');
  if (!settingsRecord) return null;
  const settings = normalizeSettings(withoutId(settingsRecord));
  const list = (c: EntityCollection) => cols[c] ?? [];
  return {
    settings,
    timer: (meta.get('timer')?.timer as Timer | null | undefined) ?? null,
    projects: list('projects').map((r) => ({ ...projectDefaults(), ...r }) as Project),
    groups: list('groups').map((r) => ({ ...groupDefaults(), ...r }) as Group),
    tasks: list('tasks').map(
      (r) =>
        ({
          ...taskDefaults(settings),
          ...r,
          tags: Array.isArray(r.tags) ? r.tags : [],
          subtasks: Array.isArray(r.subtasks) ? r.subtasks : [],
        }) as Task,
    ),
    activities: list('activities').map((r) => ({ ...activityDefaults(), ...r }) as Activity),
    routines: list('routines').map((r) => ({ ...routineDefaults(), ...r }) as Routine),
    routineChecks: Object.fromEntries(
      (cols.routineChecks ?? []).map((r) => [r.id, Array.isArray(r.routineIds) ? (r.routineIds as string[]) : []]),
    ),
    dayNotes: Object.fromEntries((cols.dayNotes ?? []).map((r) => [r.id, typeof r.text === 'string' ? r.text : ''])),
  };
}

const record = <T extends object>(id: string, data: T) => ({ id, ...data });

export function toCollections(db: DB): Record<WireCollection, WireRecord[]> {
  return {
    meta: [record('settings', db.settings), record('timer', { timer: db.timer })],
    projects: db.projects,
    groups: db.groups,
    tasks: db.tasks,
    activities: db.activities,
    routines: db.routines,
    routineChecks: Object.entries(db.routineChecks).map(([id, routineIds]) => ({ id, routineIds })),
    dayNotes: Object.entries(db.dayNotes).map(([id, text]) => ({ id, text })),
  };
}

/** Every record of the DB as one batch of writes (used to store the first-run data). */
export function everything(db: DB): Changes {
  const put = Object.entries(toCollections(db)).flatMap(([c, records]) =>
    records.map((d) => ({ c: c as WireCollection, d })),
  );
  return { put, del: [] };
}

/** Applies a batch to the in-memory DB exactly as the server will store it. */
export function applyChanges(db: DB, changes: Changes): DB {
  const next: DB = { ...db };
  const puts = new Map<EntityCollection, Map<string, WireRecord>>();
  const dels = new Map<EntityCollection, Set<string>>();

  for (const { c, id } of changes.del) {
    if (isEntity(c)) {
      if (!dels.has(c)) dels.set(c, new Set());
      dels.get(c)!.add(id);
    } else if (c === 'routineChecks') {
      next.routineChecks = { ...next.routineChecks };
      delete next.routineChecks[id];
    } else if (c === 'dayNotes') {
      next.dayNotes = { ...next.dayNotes };
      delete next.dayNotes[id];
    } else if (c === 'meta' && id === 'timer') {
      next.timer = null;
    }
  }

  for (const { c, d } of changes.put) {
    const rec = d as RawRecord;
    if (isEntity(c)) {
      if (!puts.has(c)) puts.set(c, new Map());
      puts.get(c)!.set(d.id, d);
    } else if (c === 'meta' && d.id === 'settings') {
      next.settings = normalizeSettings(withoutId(rec));
    } else if (c === 'meta' && d.id === 'timer') {
      next.timer = (rec.timer as Timer | null) ?? null;
    } else if (c === 'routineChecks') {
      next.routineChecks = { ...next.routineChecks, [d.id]: rec.routineIds as string[] };
    } else if (c === 'dayNotes') {
      next.dayNotes = { ...next.dayNotes, [d.id]: rec.text as string };
    }
  }

  for (const c of ENTITY_COLLECTIONS) {
    const removed = dels.get(c);
    const upserts = puts.get(c);
    if (!removed && !upserts) continue;
    const current = next[c] as unknown as WireRecord[];
    const seen = new Set<string>();
    const updated: WireRecord[] = [];
    for (const item of current) {
      if (removed?.has(item.id)) continue;
      const replacement = upserts?.get(item.id);
      seen.add(item.id);
      updated.push(replacement ?? item);
    }
    for (const [id, rec] of upserts ?? []) if (!seen.has(id)) updated.push(rec);
    (next as unknown as Record<EntityCollection, WireRecord[]>)[c] = updated;
  }
  return next;
}
