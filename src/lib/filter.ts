// Which tasks a list shows. A filter is kept in the page's address, like "status=stuck&tag=network".

import type { DB, Settings, Task, Update } from '../types';
import { addDays, diffDays, isoToKey, todayKey } from './dates';
import { isDone, priorityRank, statusOf } from './logic';
import { dueDatesOf } from './subtasks';
import { updatesOn } from './updates';

export type Facet = 'status' | 'priority' | 'owner' | 'tag' | 'project';
export type Due = 'overdue' | 'today' | 'week' | 'none';

export interface Filter {
  /** Every word has to appear somewhere in the task. */
  text: string;
  /** Any of the chosen values will do; NONE stands for "not set". */
  picked: Record<Facet, string[]>;
  /** When the task or one of its subtasks is due; 'none' is about the task alone. */
  due: Due | null;
  /** Only unfinished tasks nothing happened on for this many days. */
  idle: number | null;
}

export const NONE = 'none';
export const FACETS: Facet[] = ['status', 'priority', 'owner', 'tag', 'project'];
const DUES: Due[] = ['overdue', 'today', 'week', 'none'];

export function readFilter(query: string): Filter {
  const params = new URLSearchParams(query);
  const due = params.get('due') as Due;
  const idle = Number(params.get('idle'));
  return {
    text: params.get('q') ?? '',
    picked: Object.fromEntries(FACETS.map((f) => [f, params.getAll(f)])) as Filter['picked'],
    due: DUES.includes(due) ? due : null,
    idle: Number.isInteger(idle) && idle > 0 ? idle : null,
  };
}

/** Writes a filter into a query, keeping what else is in there (like the sort order). */
export function writeFilter(query: string, filter: Filter): string {
  const params = new URLSearchParams(query);
  const set = (name: string, values: string[]) => {
    params.delete(name);
    for (const value of values) params.append(name, value);
  };
  set('q', filter.text ? [filter.text] : []);
  for (const facet of FACETS) set(facet, filter.picked[facet]);
  set('due', filter.due ? [filter.due] : []);
  set('idle', filter.idle ? [String(filter.idle)] : []);
  return params.toString();
}

export function setParam(query: string, name: string, value: string | null): string {
  const params = new URLSearchParams(query);
  if (value) params.set(name, value);
  else params.delete(name);
  return params.toString();
}

export const countFilters = ({ picked, due, idle }: Filter) =>
  FACETS.reduce((sum, f) => sum + picked[f].length, 0) + (due ? 1 : 0) + (idle ? 1 : 0);

export const isFiltering = (filter: Filter) => filter.text.trim() !== '' || countFilters(filter) > 0;

/** The words of a search, without accents or capitals: "Conexión" finds "conexion" and the other way round. */
export const plain = (text: string) => text.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();
export const wordsOf = (text: string) => plain(text).split(/\s+/).filter(Boolean);

export const textOf = (task: Task, updates: Update[]) =>
  plain([task.title, ...task.tags.map((t) => `#${t}`), task.notes, ...updates.map((u) => u.text), ...task.files.map((f) => f.name), ...task.subtasks.map((s) => s.title)].join('\n'));

export function matcher(filter: Filter, { settings, updates }: Pick<DB, 'settings' | 'updates'>, today = todayKey()): (task: Task) => boolean {
  const words = wordsOf(filter.text);
  const written = updatesOn(words.length ? updates : []);
  const { status, priority, owner, tag, project } = filter.picked;
  const known = (list: { id: string }[], id: string | null) => (id !== null && list.some((l) => l.id === id) ? id : NONE);
  const fits = (picked: string[], value: string) => !picked.length || picked.includes(value);
  return (task) => {
    if (!fits(status, statusOf(settings, task.statusId).id)) return false;
    if (!fits(priority, known(settings.priorities, task.priorityId))) return false;
    if (!fits(owner, known(settings.people, task.ownerId))) return false;
    if (!fits(project, task.projectId)) return false;
    if (tag.length && !(task.tags.length ? task.tags.some((t) => tag.includes(t)) : tag.includes(NONE))) return false;
    const open = !isDone(settings, task);
    if (filter.due === 'none' && task.dueDate) return false;
    if (filter.due && filter.due !== 'none') {
      const { due } = filter;
      const fitsDay = (date: string) => (due === 'overdue' ? date < today : date >= today && date <= (due === 'today' ? today : addDays(today, 7)));
      if (!open || !dueDatesOf(task).some(fitsDay)) return false;
    }
    if (filter.idle && (!open || diffDays(today, isoToKey(task.updatedAt)) < filter.idle)) return false;
    if (!words.length) return true;
    const text = textOf(task, written(task));
    return words.every((word) => text.includes(word));
  };
}

// ---------- sorting

export type SortKey = 'title' | 'status' | 'priority' | 'owner' | 'progress' | 'startDate' | 'dueDate';

/** "dueDate" or, the other way round, "-dueDate". */
export function readSort(query: string): { key: SortKey; down: boolean } | null {
  const value = new URLSearchParams(query).get('sort') ?? '';
  const key = value.replace(/^-/, '') as SortKey;
  return ['title', 'status', 'priority', 'owner', 'progress', 'startDate', 'dueDate'].includes(key) ? { key, down: value.startsWith('-') } : null;
}

/** Compares tasks by a column. Tasks without a value always come last. */
export function comparator({ key, down }: { key: SortKey; down: boolean }, settings: Settings): (a: Task, b: Task) => number {
  const rank = (list: { id: string }[], id: string | null) => {
    const i = list.findIndex((l) => l.id === id);
    return i < 0 ? null : i;
  };
  const value = (task: Task): string | number | null => {
    if (key === 'status') return rank(settings.statuses, task.statusId);
    if (key === 'priority') return task.priorityId === null ? null : priorityRank(settings, task.priorityId);
    if (key === 'owner') return settings.people.find((p) => p.id === task.ownerId)?.name ?? null;
    if (key === 'progress') return isDone(settings, task) ? 100 : task.progress;
    return task[key];
  };
  return (a, b) => {
    const x = value(a);
    const y = value(b);
    if (x === null || y === null) return x === y ? 0 : x === null ? 1 : -1;
    const order = typeof x === 'string' && typeof y === 'string' ? x.localeCompare(y, undefined, { numeric: true }) : Number(x) - Number(y);
    return down ? -order : order;
  };
}
