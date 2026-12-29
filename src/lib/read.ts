// Reads stored records into what the app works with. Projects, tasks and labels are shared, so
// whatever one browser stores, all others show: a value that is missing or has another form than
// expected gets its default here, instead of breaking everyone's screen.

import type { Action, Automation, Condition, EntityCollection, EntityMap, Label, RawRecord, Repeat, SavedView, Settings, Subtask, Task, TaskFile, Trigger } from '../types';
import { isDateKey } from './dates';
import {
  activityDefaults,
  automationDefaults,
  defaultSettings,
  groupDefaults,
  noticeDefaults,
  projectDefaults,
  routineDefaults,
  subtaskDefaults,
  taskDefaults,
  updateDefaults,
} from './logic';

export const list = <T>(value: unknown): T[] => (Array.isArray(value) ? value : []);

const isText = (value: unknown): value is string => typeof value === 'string';
const isTextOrNull = (value: unknown) => value === null || isText(value);
const isWhole = (value: unknown) => Number.isInteger(value);
const isObject = (value: unknown): value is Record<string, unknown> => Boolean(value) && typeof value === 'object' && !Array.isArray(value);
const texts = (value: unknown) => list(value).filter(isText);

/** What to show for a date or time that can't be read. */
const DAYS: Record<string, string | null> = { startDate: null, dueDate: null, plannedFor: null, since: null, checkedOn: null, date: '1970-01-01' };
const LONG_AGO = new Date(0).toISOString();
const TIMES: Record<string, string | null> = { completedAt: null, lastRunAt: null, createdAt: LONG_AGO, updatedAt: LONG_AGO, at: LONG_AGO };

function fits(value: unknown, standard: unknown): boolean {
  if (standard === null) return value === null || isText(value) || typeof value === 'number';
  return Array.isArray(standard) ? Array.isArray(value) : typeof value === typeof standard && value !== null;
}

function fill<T extends object>(defaults: T, record: RawRecord): T & RawRecord {
  const out: Record<string, unknown> = { ...record };
  for (const [key, standard] of Object.entries(defaults)) if (!fits(record[key], standard)) out[key] = standard;
  for (const key of Object.keys(DAYS)) if (key in out && !isDateKey(String(out[key]))) out[key] = DAYS[key];
  for (const key of Object.keys(TIMES)) if (key in out && Number.isNaN(Date.parse(String(out[key])))) out[key] = TIMES[key];
  return out as T & RawRecord;
}

// ---------- settings

export type Labels = Pick<Settings, 'statuses' | 'priorities' | 'people'>;
export type Prefs = Omit<Settings, keyof Labels>;

function normalizeLabels(value: unknown, fallback: Label[]): Label[] {
  if (!Array.isArray(value) || !value.length) return fallback;
  return value
    .filter((l): l is Label => Boolean(l) && typeof l.id === 'string' && typeof l.name === 'string')
    .map((l) => ({ ...l, color: typeof l.color === 'string' ? l.color : 'gray' }));
}

export function readLabels(raw: Record<string, unknown>): Labels {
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

export function readPrefs(raw: Record<string, unknown>): Prefs {
  return {
    views: list<Partial<SavedView>>(raw.views)
      .filter((v): v is SavedView => Boolean(v) && typeof v.id === 'string' && typeof v.name === 'string' && typeof v.query === 'string')
      .map(({ id, name, query }) => ({ id, name, query })),
    favorites: texts(raw.favorites),
    collapsed: texts(raw.collapsed),
    inboxProject: isText(raw.inboxProject) ? raw.inboxProject : null,
    weekStartsOn: raw.weekStartsOn === 0 ? 0 : 1,
    dailyGoalMinutes:
      typeof raw.dailyGoalMinutes === 'number' && raw.dailyGoalMinutes >= 0 ? raw.dailyGoalMinutes : defaultSettings().dailyGoalMinutes,
  };
}

// ---------- parts of tasks and automations

const REPEAT_UNITS: Repeat['unit'][] = ['day', 'week', 'month', 'year'];

function readRepeat(value: unknown): Repeat | null {
  const repeat = value as Partial<Repeat> | null | undefined;
  if (!repeat || !REPEAT_UNITS.includes(repeat.unit!) || !Number.isInteger(repeat.every) || repeat.every! < 1) return null;
  return repeat as Repeat;
}

const readSubtasks = (value: unknown): Subtask[] =>
  list<RawRecord>(value).flatMap((s) => (isObject(s) && isText(s.id) && isText(s.title) ? [fill(subtaskDefaults(), s) as unknown as Subtask] : []));

const readFiles = (value: unknown): TaskFile[] =>
  list<Partial<TaskFile>>(value).flatMap((f) =>
    isObject(f) && isText(f.id) && isText(f.name)
      ? [{ id: f.id, name: f.name, size: Number(f.size) || 0, by: isText(f.by) ? f.by : null, addedAt: Number.isNaN(Date.parse(String(f.addedAt))) ? LONG_AGO : String(f.addedAt) }]
      : [],
  );

type Part = Record<string, unknown>;

const TRIGGERS: Record<Trigger['on'], (part: Part) => boolean> = {
  status: (p) => isTextOrNull(p.value),
  priority: (p) => isTextOrNull(p.value),
  owner: (p) => isTextOrNull(p.value),
  group: (p) => isTextOrNull(p.value),
  tag: (p) => isText(p.value),
  created: () => true,
  'subtasks-done': () => true,
  due: (p) => isWhole(p.days),
  idle: (p) => isWhole(p.days),
  schedule: (p) => ['day', 'weekday', 'week', 'month'].includes(p.every as string) && isWhole(p.day),
};

const ACTIONS: Record<Action['do'], (part: Part) => boolean> = {
  status: (p) => isText(p.value),
  priority: (p) => isTextOrNull(p.value),
  owner: (p) => isTextOrNull(p.value),
  group: (p) => isText(p.value),
  'add-tag': (p) => isText(p.value),
  'remove-tag': (p) => isText(p.value),
  due: (p) => isWhole(p.days),
  subtasks: (p) => Array.isArray(p.titles) && p.titles.every(isText),
  notify: (p) => isText(p.to) && isText(p.text),
  create: (p) => isText(p.title) && [p.groupId, p.ownerId, p.priorityId].every(isTextOrNull) && (p.dueInDays === null || isWhole(p.dueInDays)),
};

const isTrigger = (part: unknown): part is Trigger => isObject(part) && Object.hasOwn(TRIGGERS, String(part.on)) && TRIGGERS[part.on as Trigger['on']](part);
const isAction = (part: unknown): part is Action => isObject(part) && Object.hasOwn(ACTIONS, String(part.do)) && ACTIONS[part.do as Action['do']](part);
const isCondition = (part: unknown): part is Condition =>
  isObject(part) && ['status', 'priority', 'owner', 'group', 'tag'].includes(part.field as string) && typeof part.is === 'boolean' && isTextOrNull(part.value);

/** An automation with a part that can't be read is turned off: doing half of it could be wrong. */
function readAutomation(record: RawRecord): Automation {
  const rule = fill(automationDefaults(), record) as unknown as Automation;
  const conditions = list(record.if).filter(isCondition);
  const actions = list(record.then).filter(isAction);
  const complete = isTrigger(record.when) && conditions.length === list(record.if).length && actions.length === list(record.then).length;
  return { ...rule, when: isTrigger(record.when) ? record.when : { on: 'created' }, if: conditions, then: actions, enabled: rule.enabled && complete };
}

// ---------- records

export const READERS: { [C in EntityCollection]: (record: RawRecord, settings: Settings) => EntityMap[C] } = {
  projects: (r) =>
    ({
      ...fill(projectDefaults(), r),
      members: Array.isArray(r.members) ? texts(r.members) : null,
      checks: Object.fromEntries(Object.entries(isObject(r.checks) ? r.checks : {}).filter(([, day]) => isText(day))),
    }) as unknown as EntityMap['projects'],
  groups: (r) => fill(groupDefaults(), r) as unknown as EntityMap['groups'],
  tasks: (r, settings) =>
    ({ ...fill(taskDefaults(settings), r), tags: texts(r.tags), files: readFiles(r.files), subtasks: readSubtasks(r.subtasks), repeat: readRepeat(r.repeat) }) as unknown as Task,
  updates: (r) => fill(updateDefaults(), r) as unknown as EntityMap['updates'],
  automations: readAutomation,
  activities: (r) => fill(activityDefaults(), r) as unknown as EntityMap['activities'],
  routines: (r) => fill(routineDefaults(), r) as unknown as EntityMap['routines'],
  inbox: (r) => fill(noticeDefaults(), r) as unknown as EntityMap['inbox'],
};
