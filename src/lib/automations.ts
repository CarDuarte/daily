// "When this happens, do that." Everything here is a pure function of the data and a change, so
// an automation's work is saved together with the change that caused it, and undone with it too.
// The app runs these; the server's daily job uses the date-based ones (see morning.ts).

import type { Action, Automation, Changes, Condition, DB, Notice, Project, Put, Task, Trigger } from '../types';
import { addDays, diffDays, formatDate, fromKey, isoToKey, WEEKDAY_NAMES } from './dates';
import { stableId } from './ids';
import { applyTaskRules, byOrder, clip, isDone, nextOrder, ownerOf, priorityOf, statusOf, subtaskDefaults, taskDefaults } from './logic';

export interface Context {
  /** The account whose change this is, and what to call them in notifications. */
  me: string;
  myName: string;
  /** False on your own computer, where nobody else could be notified. */
  accounts: boolean;
  today: string;
  /** Timestamp for changed records. */
  now: string;
  newId: () => string;
}

/** A notification to deliver; `to` is an account. */
export interface Message {
  to: string;
  id: string;
  kind?: Notice['kind'];
  text: string;
  taskId: string | null;
  projectId: string | null;
}

export interface Outcome {
  changes: Changes;
  /** Which automations did something. */
  ran: Automation[];
  messages: Message[];
}

const MAX_STEPS = 5000;
const MAX_CATCH_UP_DAYS = 14;

const COUNTERS = ['id', 'updatedAt', 'runs', 'lastRunAt', 'checkedOn'];

/** A change that only says an automation ran, not one to the automation itself. */
export const onlyCounts = ({ c, d, patch }: Put) => patch === true && c === 'automations' && Object.keys(d).every((key) => COUNTERS.includes(key));

export const isDateBased = (rule: Pick<Automation, 'when'>) => ['due', 'idle', 'schedule'].includes(rule.when.on);

// ---------- does it apply?

const allDone = (task: Task) => task.subtasks.length > 0 && task.subtasks.every((s) => s.done);

function triggered(when: Trigger, before: Task | null, after: Task): boolean {
  const became = (key: 'statusId' | 'priorityId' | 'ownerId' | 'groupId', value: string | null) =>
    before !== null && before[key] !== after[key] && (value === null || after[key] === value);
  switch (when.on) {
    case 'status':
      return became('statusId', when.value);
    case 'priority':
      return became('priorityId', when.value);
    case 'owner':
      return after.ownerId !== null && became('ownerId', when.value);
    case 'group':
      return became('groupId', when.value);
    case 'tag':
      return after.tags.includes(when.value) && !before?.tags.includes(when.value);
    case 'created':
      return before === null;
    case 'subtasks-done':
      return before !== null && allDone(after) && !allDone(before);
    default:
      return false;
  }
}

export function meets({ field, is, value }: Condition, task: Task): boolean {
  let same: boolean;
  if (field === 'tag') same = value === null ? task.tags.length === 0 : task.tags.includes(value);
  else same = { status: task.statusId, priority: task.priorityId, owner: task.ownerId, group: task.groupId }[field] === value;
  return same === is;
}

// ---------- what it does

/** The tasks as they will be, while automations are still changing them. */
class Draft {
  readonly tasks: Map<string, Task>;
  readonly touched = new Set<string>();
  readonly db: DB;
  readonly context: Context;
  readonly messages: Message[] = [];

  constructor(db: DB, context: Context) {
    this.db = db;
    this.context = context;
    this.tasks = new Map(db.tasks.map((t) => [t.id, t]));
  }

  set(task: Task) {
    this.tasks.set(task.id, task);
    this.touched.add(task.id);
  }

  endOf(groupId: string): number {
    return nextOrder([...this.tasks.values()].filter((t) => t.groupId === groupId));
  }

  firstGroup(projectId: string): string | undefined {
    return this.db.groups.filter((g) => g.projectId === projectId).sort(byOrder)[0]?.id;
  }
}

function patchFor(action: Action, task: Task, draft: Draft): Partial<Task> | null {
  const { settings, groups } = draft.db;
  switch (action.do) {
    case 'status':
      return settings.statuses.some((s) => s.id === action.value) && action.value !== task.statusId ? { statusId: action.value } : null;
    case 'priority':
      return action.value !== task.priorityId ? { priorityId: action.value } : null;
    case 'owner':
      return action.value !== task.ownerId ? { ownerId: action.value } : null;
    case 'group': {
      const group = groups.find((g) => g.id === action.value);
      return group?.projectId === task.projectId && group.id !== task.groupId ? { groupId: group.id, order: draft.endOf(group.id) } : null;
    }
    case 'add-tag':
      return task.tags.includes(action.value) ? null : { tags: [...task.tags, action.value] };
    case 'remove-tag':
      return task.tags.includes(action.value) ? { tags: task.tags.filter((t) => t !== action.value) } : null;
    case 'due': {
      const dueDate = addDays(draft.context.today, action.days);
      return dueDate !== task.dueDate ? { dueDate } : null;
    }
    case 'subtasks': {
      const known = new Set(task.subtasks.map((s) => s.title));
      const added = action.titles.filter((title) => !known.has(title)).map((title) => ({ ...subtaskDefaults(), id: draft.context.newId(), title }));
      return added.length ? { subtasks: [...task.subtasks, ...added] } : null;
    }
    default:
      return null;
  }
}

/**
 * Carries out a rule for one task (or none, for a schedule). `day` is set for date-based rules,
 * whose new records get fixed ids so two devices running them make one record.
 */
function carryOut(rule: Automation, task: Task | null, draft: Draft, day: string | null) {
  const { settings } = draft.db;
  const { now, newId, today } = draft.context;
  const id = (index: number) => (day ? stableId(rule.id, day, task?.id ?? '', index) : newId());
  let current = task;
  rule.then.forEach((action, index) => {
    if (action.do === 'notify') {
      const person = action.to === 'owner' ? current?.ownerId ?? null : action.to;
      for (const to of recipients(draft, person, day !== null)) {
        draft.messages.push({
          to,
          id: id(index),
          text: fillIn(action.text || defaultText(rule), current, draft, day),
          taskId: current?.id ?? null,
          projectId: current?.projectId ?? rule.projectId,
        });
      }
    } else if (action.do === 'create') {
      const projectId = rule.projectId ?? current?.projectId;
      const inProject = draft.db.groups.some((g) => g.id === action.groupId && g.projectId === projectId);
      const groupId = inProject ? action.groupId! : projectId && draft.firstGroup(projectId);
      if (!projectId || !groupId || draft.tasks.has(id(index))) return;
      draft.set({
        ...taskDefaults(settings),
        id: id(index),
        projectId,
        groupId,
        title: fillIn(action.title, current, draft, day) || 'New task',
        ownerId: action.ownerId,
        priorityId: action.priorityId,
        dueDate: action.dueInDays === null ? null : addDays(day ?? today, action.dueInDays),
        order: draft.endOf(groupId),
        createdAt: now,
        updatedAt: now,
      });
    } else if (current) {
      const patch = patchFor(action, current, draft);
      if (!patch) return;
      current = { ...current, ...applyTaskRules(current, patch, settings, new Date(now)), updatedAt: now };
      draft.set(current);
    }
  });
}

/** You aren't notified of what you did yourself, only of what a date brought about. */
function recipients({ db, context }: Draft, personId: string | null, byDate: boolean): string[] {
  if (!context.accounts) return byDate ? [context.me] : [];
  const account = db.settings.people.find((p) => p.id === personId)?.account;
  return account && (byDate || account !== context.me) ? [account] : [];
}

function defaultText({ when }: Automation): string {
  if (when.on === 'status') return '“{task}” is now {status}';
  if (when.on === 'due') return '“{task}” is due {due}';
  if (when.on === 'idle') return `Nothing happened on “{task}” for ${when.days} days`;
  return '“{task}” in {project}';
}

function fillIn(text: string, task: Task | null, { db, context: { today } }: Draft, day: string | null): string {
  const due = task?.dueDate ? { 0: 'today', 1: 'tomorrow', [-1]: 'since yesterday' }[diffDays(task.dueDate, today)] ?? formatDate(task.dueDate) : '';
  const values: Record<string, string> = {
    task: task?.title ?? '',
    project: db.projects.find((p) => p.id === task?.projectId)?.name ?? '',
    status: task ? statusOf(db.settings, task.statusId).name : '',
    owner: ownerOf(db.settings, task?.ownerId)?.name ?? 'nobody',
    due,
    date: formatDate(day ?? today),
  };
  return clip(text.replace(/\{(task|project|status|owner|due|date)\}/g, (_, name: string) => values[name]).trim(), 500);
}

// ---------- running them

function finish(draft: Draft, base: Changes, ran: Map<string, number>, looked: Look[] = []): Outcome {
  const { now, today } = draft.context;
  const put = base.put.map((p) => (p.c === 'tasks' && draft.touched.has(p.d.id) ? { c: p.c, d: draft.tasks.get(p.d.id)! } : p));
  const listed = new Set(base.put.filter((p) => p.c === 'tasks').map((p) => p.d.id));
  for (const id of draft.touched) if (!listed.has(id)) put.push({ c: 'tasks', d: draft.tasks.get(id)! });
  const rules: Automation[] = [];
  const checked = new Set(looked.filter((l) => !l.project).map((l) => l.rule.id));
  for (const rule of draft.db.automations) {
    const times = ran.get(rule.id) ?? 0;
    if (!times && !checked.has(rule.id)) continue;
    const updated = { ...rule, checkedOn: checked.has(rule.id) ? today : rule.checkedOn, runs: rule.runs + times, lastRunAt: times ? now : rule.lastRunAt };
    put.push({ c: 'automations', d: updated });
    if (times) rules.push(updated);
  }
  for (const project of new Set(looked.flatMap((l) => l.project ?? []))) {
    const days = Object.fromEntries(looked.filter((l) => l.project === project).map((l) => [l.rule.id, today]));
    put.push({ c: 'projects', d: { ...project, checks: { ...project.checks, ...days } } as Project });
  }
  return { changes: { ...base, put }, ran: rules, messages: draft.messages };
}

/** Adds to a change whatever the automations make of it. One can set off another, each once per task. */
export function runOnChanges(db: DB, changes: Changes, context: Context): Outcome {
  const rules = db.automations.filter((a) => a.enabled && !isDateBased(a)).sort(byOrder);
  const changed = changes.put.filter((p) => p.c === 'tasks').map((p) => p.d as Task);
  if (!rules.length || !changed.length) return { changes, ran: [], messages: [] };

  const draft = new Draft(db, context);
  const events: { before: Task | null; after: Task }[] = changed.map((after) => ({ before: draft.tasks.get(after.id) ?? null, after }));
  for (const task of changed) draft.tasks.set(task.id, task);
  const done = new Set<string>();
  const ran = new Map<string, number>();
  for (let step = 0; step < MAX_STEPS && events.length; step++) {
    const { before, after } = events.shift()!;
    for (const rule of rules) {
      const key = `${rule.id}/${after.id}`;
      const task = draft.tasks.get(after.id)!;
      if (done.has(key) || (rule.projectId !== null && rule.projectId !== task.projectId)) continue;
      if (!triggered(rule.when, before, after) || !rule.if.every((c) => meets(c, task))) continue;
      done.add(key);
      ran.set(rule.id, (ran.get(rule.id) ?? 0) + 1);
      carryOut(rule, task, draft, null);
      const updated = draft.tasks.get(after.id)!;
      if (updated !== task) events.push({ before: task, after: updated });
    }
  }
  return finish(draft, changes, ran);
}

export function occursOn(when: Extract<Trigger, { on: 'schedule' }>, day: string): boolean {
  const date = fromKey(day);
  const weekday = date.getDay();
  if (when.every === 'day') return true;
  if (when.every === 'weekday') return weekday >= 1 && weekday <= 5;
  if (when.every === 'week') return weekday === when.day;
  // The 31st means the last day in shorter months.
  const lastDay = new Date(date.getFullYear(), date.getMonth() + 1, 0).getDate();
  return date.getDate() === Math.min(when.day, lastDay);
}

/** A date-based automation still has to look at a project, or with null at everything that isn't private. */
interface Look {
  rule: Automation;
  project: Project | null;
  /** The last day it did. */
  last: string | null;
}

/**
 * An automation for every project remembers one day for all the projects everyone can see. Whoever
 * runs it doesn't see others' private projects though, so each of those remembers its own.
 */
function looksOf(rule: Automation, db: DB): Look[] {
  const everywhere: Look = { rule, project: null, last: rule.checkedOn };
  if (rule.projectId !== null || rule.when.on === 'schedule') return [everywhere];
  return [everywhere, ...db.projects.filter((p) => p.members).map((project) => ({ rule, project, last: project.checks[rule.id] ?? null }))];
}

/** Runs the date-based automations for today and for days nobody opened the app; null when that's done. */
export function runOnDates(db: DB, context: Context): Outcome | null {
  const { today } = context;
  const rules = db.automations.filter((a) => a.enabled && isDateBased(a)).sort(byOrder);
  const looks = rules.flatMap((rule) => looksOf(rule, db)).filter((l) => (l.last ?? '') < today);
  if (!looks.length) return null;
  const draft = new Draft(db, context);
  const hidden = new Set(db.projects.filter((p) => p.members).map((p) => p.id));
  const ran = new Map<string, number>();
  const archived = new Set(db.projects.filter((p) => p.status === 'archived').map((p) => p.id));
  const count = (rule: Automation) => ran.set(rule.id, (ran.get(rule.id) ?? 0) + 1);

  for (const { rule, project, last } of looks) {
    const { when } = rule;
    const covers = (projectId: string) =>
      project ? project.id === projectId : rule.projectId === null ? !hidden.has(projectId) : rule.projectId === projectId;
    const missed = last ? Math.min(MAX_CATCH_UP_DAYS, diffDays(today, last)) : 1;
    for (let back = missed - 1; back >= 0; back--) {
      const day = addDays(today, -back);
      if (rule.since && day < rule.since) continue;
      if (when.on === 'schedule') {
        // Days that pass while its project is archived aren't made up for later either.
        if (!occursOn(when, day) || archived.has(rule.projectId ?? '')) continue;
        carryOut(rule, null, draft, day);
        count(rule);
        continue;
      }
      if (when.on !== 'due' && when.on !== 'idle') continue;
      for (const task of [...draft.tasks.values()]) {
        if (isDone(db.settings, task) || archived.has(task.projectId) || !covers(task.projectId)) continue;
        const start = when.on === 'due' ? task.dueDate : isoToKey(task.updatedAt);
        if (!start || addDays(start, when.days) !== day || !rule.if.every((c) => meets(c, task))) continue;
        carryOut(rule, task, draft, day);
        count(rule);
      }
    }
  }
  return finish(draft, { put: [], del: [] }, ran, looks);
}

// ---------- in words

const quote = (name: string | undefined) => (name ? `“${name}”` : null);

/** Names for the values a rule refers to; null when one was deleted. */
function nameOf(field: 'status' | 'priority' | 'owner' | 'group' | 'tag', value: string | null, db: DB): string | null {
  const { settings } = db;
  if (field === 'tag') return value === null ? 'none' : `#${value}`;
  if (value === null) return 'none';
  if (field === 'status') return quote(settings.statuses.find((s) => s.id === value)?.name);
  if (field === 'priority') return quote(priorityOf(settings, value)?.name);
  if (field === 'owner') return ownerOf(settings, value)?.name ?? null;
  return quote(db.groups.find((g) => g.id === value)?.name);
}

const days = (n: number) => `${n} day${n === 1 ? '' : 's'}`;
const ordinal = (n: number) => `${n}${n % 10 === 1 && n !== 11 ? 'st' : n % 10 === 2 && n !== 12 ? 'nd' : n % 10 === 3 && n !== 13 ? 'rd' : 'th'}`;

export interface Description {
  when: string;
  conditions: string[];
  actions: string[];
  /** It refers to a status, person or group that no longer exists. */
  broken: boolean;
}

export function describeAutomation(rule: Pick<Automation, 'when' | 'if' | 'then'>, db: DB): Description {
  let broken = false;
  const name = (field: Parameters<typeof nameOf>[0], value: string | null) => {
    const found = nameOf(field, value, db);
    if (found === null) broken = true;
    return found ?? '(deleted)';
  };
  const { when } = rule;
  let text: string;
  switch (when.on) {
    case 'status':
    case 'priority':
      text = when.value === null ? `When the ${when.on} changes` : `When the ${when.on} becomes ${name(when.on, when.value)}`;
      break;
    case 'owner':
      text = `When a task is assigned to ${when.value === null ? 'anyone' : name('owner', when.value)}`;
      break;
    case 'group':
      text = when.value === null ? 'When a task moves to another group' : `When a task moves to ${name('group', when.value)}`;
      break;
    case 'tag':
      text = `When #${when.value} is added`;
      break;
    case 'created':
      text = 'When a task is created';
      break;
    case 'subtasks-done':
      text = 'When all subtasks are done';
      break;
    case 'due':
      text = when.days === 0 ? 'When a due date arrives' : when.days < 0 ? `${days(-when.days)} before a due date` : `${days(when.days)} after a due date`;
      break;
    case 'idle':
      text = `When nothing happens on a task for ${days(when.days)}`;
      break;
    case 'schedule':
      text = { day: 'Every day', weekday: 'Every weekday', week: `Every ${WEEKDAY_NAMES[when.day]}`, month: `On the ${ordinal(when.day)} of every month` }[when.every];
  }
  const conditions = rule.if.map(({ field, is, value }) => {
    if (value === null) return `${field === 'tag' ? 'it has' : `the ${field} is`} ${is ? (field === 'tag' ? 'no tags' : 'not set') : field === 'tag' ? 'a tag' : 'set'}`;
    if (field === 'tag') return `it ${is ? 'has' : 'doesn’t have'} ${name('tag', value)}`;
    return `the ${field} is ${is ? '' : 'not '}${name(field, value)}`;
  });
  const actions = rule.then.map((action) => {
    switch (action.do) {
      case 'status':
        return `set the status to ${name('status', action.value)}`;
      case 'priority':
        return action.value === null ? 'clear the priority' : `set the priority to ${name('priority', action.value)}`;
      case 'owner':
        return action.value === null ? 'remove the owner' : `assign it to ${name('owner', action.value)}`;
      case 'group':
        return `move it to ${name('group', action.value)}`;
      case 'add-tag':
        return `add #${action.value}`;
      case 'remove-tag':
        return `remove #${action.value}`;
      case 'due':
        return action.days === 0 ? 'make it due today' : `make it due in ${days(action.days)}`;
      case 'subtasks':
        return `add ${action.titles.length === 1 ? `the subtask “${action.titles[0]}”` : `${action.titles.length} subtasks`}`;
      case 'notify':
        return `notify ${action.to === 'owner' ? 'its owner' : name('owner', action.to)}`;
      case 'create':
        return `create the task “${action.title}”`;
    }
  });
  return { when: text, conditions, actions, broken };
}

export function sentence(description: Description): string {
  const { when, conditions, actions } = description;
  return `${when}${conditions.length ? `, if ${conditions.join(' and ')}` : ''}, ${actions.join(' and ')}`;
}
