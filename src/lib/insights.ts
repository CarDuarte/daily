// What the data says you could look at: suggestions for today, and what needs attention.

import type { DB, Settings, Task } from '../types';
import { addDays, diffDays, formatMinutes, formatRelativeInline, fromKey, isoToKey, startOfWeek } from './dates';
import { isDone, kindOf, priorityOf, priorityRank } from './logic';
import { isMine } from './people';
import { IDLE_DAYS, toReview } from './review';
import { dueDatesOf } from './subtasks';

export interface Suggestion {
  task: Task;
  reasons: string[];
}

/**
 * Which tasks are on a plan, for whatever day. One that is still open in an archived project isn't;
 * what was finished there stays part of its day.
 */
export function planned({ projects, settings }: DB): (task: Task) => boolean {
  const archived = new Set(projects.filter((p) => p.status === 'archived').map((p) => p.id));
  return (t) => t.plannedFor !== null && (isDone(settings, t) || !archived.has(t.projectId));
}

const openProjects = (db: DB) => new Set(db.projects.filter((p) => p.status === 'active').map((p) => p.id));

/** Statuses for work that can't go on, by their usual names. */
const isStuck = (settings: Settings, statusId: string) =>
  kindOf(settings, statusId) === 'active' && /stuck|block|wait|hold/i.test(settings.statuses.find((s) => s.id === statusId)?.name ?? '');

/** Tasks worth planning today, best first, each with why. What is due or overdue is listed elsewhere. */
export function suggestForToday(db: DB, me: string, today: string, limit = 5): Suggestion[] {
  const { settings } = db;
  const projects = openProjects(db);
  return db.tasks
    .filter((t) => !isDone(settings, t) && !t.plannedFor && projects.has(t.projectId) && isMine(settings, t, me) && !(t.dueDate && t.dueDate <= today))
    .map((task) => {
      const reasons: [number, string][] = [];
      const daysLeft = task.dueDate ? diffDays(task.dueDate, today) : null;
      if (daysLeft !== null && daysLeft <= 7) reasons.push([44 - daysLeft * 4, `Due ${formatRelativeInline(task.dueDate!, today)}`]);
      const rank = priorityRank(settings, task.priorityId);
      if (rank < 2 && settings.priorities.length > 2) reasons.push([30 - rank * 10, `${priorityOf(settings, task.priorityId)!.name} priority`]);
      if (kindOf(settings, task.statusId) === 'active') {
        const idle = diffDays(today, isoToKey(task.updatedAt));
        const stuck = isStuck(settings, task.statusId);
        if (idle >= 7) reasons.push([stuck ? 14 : 24, `${stuck ? 'Stuck' : 'Started'}, but untouched for ${idle} days`]);
        else if (!stuck) reasons.push([18, 'Already started']);
      }
      if (task.estimateHours && task.estimateHours <= 1) reasons.push([6, `Takes ${formatMinutes(task.estimateHours * 60)}`]);
      reasons.sort((a, b) => b[0] - a[0]);
      return { task, score: reasons.reduce((sum, [points]) => sum + points, 0), reasons: reasons.slice(0, 2).map(([, text]) => text) };
    })
    .filter((s) => s.score >= 18)
    .sort((a, b) => b.score - a.score || a.task.createdAt.localeCompare(b.task.createdAt))
    .slice(0, limit)
    .map(({ task, reasons }) => ({ task, reasons }));
}

export interface Attention {
  key: string;
  text: string;
  count: number;
  /** Where to see exactly these tasks. */
  page: 'work' | 'review';
  /** The filter for My work. */
  query: string;
}

export function needsAttention(db: DB, me: string, today: string): Attention[] {
  const { settings } = db;
  const archived = new Set(db.projects.filter((p) => p.status === 'archived').map((p) => p.id));
  const open = db.tasks.filter((t) => !archived.has(t.projectId) && !isDone(settings, t));
  const stuck = settings.statuses.filter((s) => isStuck(settings, s.id)).map((s) => s.id);
  const started = settings.statuses.filter((s) => s.kind === 'active' && !stuck.includes(s.id)).map((s) => s.id);
  const important = settings.priorities.slice(0, settings.priorities.length > 2 ? 2 : 1).map((p) => p.id);
  const knownOwner = new Set(settings.people.map((p) => p.id));
  const many = (n: number, one: string, more: string) => (n === 1 ? `1 task ${one}` : `${n} tasks ${more}`);
  const query = (parts: Record<string, string | string[]>) =>
    new URLSearchParams(Object.entries(parts).flatMap(([name, value]) => [value].flat().map((v) => [name, v]))).toString();

  const late = open.filter((t) => dueDatesOf(t).some((date) => date < today));
  const overdue = late.length;
  const themselves = late.filter((t) => t.dueDate && t.dueDate < today).length;
  const lateText =
    themselves === overdue
      ? many(overdue, 'is overdue', 'are overdue')
      : themselves === 0
        ? many(overdue, 'has an overdue subtask', 'have overdue subtasks')
        : `${overdue} tasks are overdue or have an overdue subtask`;
  const blocked = open.filter((t) => stuck.includes(t.statusId)).length;
  const forgotten = open.filter((t) => started.includes(t.statusId) && diffDays(today, isoToKey(t.updatedAt)) >= IDLE_DAYS).length;
  const unowned = settings.people.length
    ? open.filter((t) => t.priorityId && important.includes(t.priorityId) && (!t.ownerId || !knownOwner.has(t.ownerId))).length
    : 0;
  const review = toReview(db, me, today).length;
  const all: Attention[] = [
    { key: 'overdue', page: 'work', count: overdue, text: lateText, query: query({ due: 'overdue' }) },
    { key: 'stuck', page: 'work', count: blocked, text: many(blocked, 'is stuck', 'are stuck'), query: query({ status: stuck }) },
    {
      key: 'forgotten',
      page: 'work',
      count: forgotten,
      text: `${many(forgotten, 'was started, but nothing happened on it', 'were started, but nothing happened on them')} for ${IDLE_DAYS} days or more`,
      query: query({ status: started, idle: String(IDLE_DAYS) }),
    },
    {
      key: 'unowned',
      page: 'work',
      count: unowned,
      text: many(unowned, 'with a high priority has no owner', 'with a high priority have no owner'),
      query: query({ priority: important, owner: 'none' }),
    },
    { key: 'review', page: 'review', count: review, text: `${many(review, 'for you to review', 'for you to review')}: untouched for ${IDLE_DAYS} days or more`, query: '' },
  ];
  return all.filter((a) => a.count > 0);
}

/** Finished tasks per week, oldest first; the last one is the current week. */
export function finishedPerWeek(db: DB, today: string, weeks = 12): { start: string; count: number }[] {
  const thisWeek = startOfWeek(today, db.settings.weekStartsOn);
  const counts = new Map(Array.from({ length: weeks }, (_, i) => [addDays(thisWeek, (i - weeks + 1) * 7), 0]));
  for (const t of db.tasks) {
    if (!t.completedAt || !isDone(db.settings, t)) continue;
    const week = startOfWeek(isoToKey(t.completedAt), db.settings.weekStartsOn);
    if (counts.has(week)) counts.set(week, counts.get(week)! + 1);
  }
  return [...counts].map(([start, count]) => ({ start, count }));
}

/** Web addresses in a text, for showing them as links. */
export function linksIn(text: string): string[] {
  const found = text.match(/https?:\/\/[^\s<>"')\]]+/g) ?? [];
  return [...new Set(found.map((url) => url.replace(/[.,;:!?]+$/, '')))].filter((url) => URL.canParse(url));
}

export const monthOf = (date: string) => fromKey(date).toLocaleDateString(undefined, { month: 'long', year: 'numeric' });
