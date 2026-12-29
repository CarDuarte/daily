import type {
  Activity,
  Automation,
  DB,
  Group,
  Label,
  Notice,
  Project,
  ProjectStatus,
  Routine,
  Settings,
  StatusKind,
  Subtask,
  Task,
  Update,
  User,
} from '../types';
import { addDays, weekday } from './dates';

export function defaultSettings(): Settings {
  return {
    statuses: [
      { id: 'todo', name: 'Not started', color: 'gray', kind: 'todo' },
      { id: 'working', name: 'Working on it', color: 'warning', kind: 'active' },
      { id: 'stuck', name: 'Stuck', color: 'critical', kind: 'active' },
      { id: 'done', name: 'Done', color: 'good', kind: 'done' },
    ],
    priorities: [
      { id: 'critical', name: 'Critical', color: 'p4' },
      { id: 'high', name: 'High', color: 'p3' },
      { id: 'medium', name: 'Medium', color: 'p2' },
      { id: 'low', name: 'Low', color: 'p1' },
    ],
    people: [],
    views: [],
    favorites: [],
    collapsed: [],
    inboxProject: null,
    weekStartsOn: 1,
    dailyGoalMinutes: 360,
  };
}

export function projectDefaults(): Omit<Project, 'id' | 'createdAt' | 'updatedAt'> {
  return {
    name: 'Untitled project',
    description: '',
    color: 'blue',
    icon: '📁',
    status: 'active',
    startDate: null,
    dueDate: null,
    progressMode: 'auto',
    manualProgress: 0,
    favorite: false,
    members: null,
    checks: {},
    order: 0,
  };
}

export function groupDefaults(): Omit<Group, 'id' | 'projectId' | 'createdAt' | 'updatedAt'> {
  return { name: 'New group', color: 'blue', order: 0, collapsed: false };
}

export function taskDefaults(settings: Settings): Omit<Task, 'id' | 'projectId' | 'groupId' | 'createdAt' | 'updatedAt'> {
  return {
    title: 'New task',
    statusId: defaultStatusId(settings),
    priorityId: null,
    ownerId: null,
    progress: 0,
    startDate: null,
    dueDate: null,
    plannedFor: null,
    estimateHours: null,
    tags: [],
    notes: '',
    files: [],
    subtasks: [],
    repeat: null,
    order: 0,
    completedAt: null,
  };
}

export function subtaskDefaults(): Omit<Subtask, 'id' | 'title'> {
  return { done: false, statusId: null, dueDate: null };
}

/** With its times, which the others leave out: lists are sorted by them, so one that came without mustn't break those. */
export function updateDefaults(): Omit<Update, 'id'> {
  return { taskId: '', projectId: '', by: null, text: '', createdAt: '', updatedAt: '' };
}

export function activityDefaults(): Omit<Activity, 'id' | 'date' | 'createdAt' | 'updatedAt'> {
  return { startTime: null, minutes: 30, title: '', projectId: null, taskId: null, notes: '' };
}

export function routineDefaults(): Omit<Routine, 'id' | 'createdAt' | 'updatedAt'> {
  return { name: 'New routine', days: [0, 1, 2, 3, 4, 5, 6], color: 'blue', order: 0, archived: false };
}

export function automationDefaults(): Omit<Automation, 'id' | 'createdAt' | 'updatedAt'> {
  return {
    projectId: null,
    enabled: true,
    when: { on: 'status', value: null },
    if: [],
    then: [],
    since: null,
    checkedOn: null,
    runs: 0,
    lastRunAt: null,
    order: 0,
  };
}

export function noticeDefaults(): Omit<Notice, 'id' | 'text' | 'at'> {
  return { kind: 'automation', taskId: null, projectId: null, from: null, read: false };
}

export const PROJECT_STATUSES: { id: ProjectStatus; name: string; color: string }[] = [
  { id: 'active', name: 'Active', color: 'blue' },
  { id: 'on_hold', name: 'On hold', color: 'warning' },
  { id: 'completed', name: 'Completed', color: 'good' },
  { id: 'archived', name: 'Archived', color: 'gray' },
];

export const projectStatusLabel = (status: ProjectStatus) =>
  PROJECT_STATUSES.find((s) => s.id === status) ?? PROJECT_STATUSES[0];

/** Shortens a text without cutting an emoji in half, which the database couldn't store. */
export const clip = (text: string, max: number) => [...text].slice(0, max).join('');

/** A text on one line and not too long, for a notification: the server refuses a change with one of over 2,000 characters. */
export function brief(text: string, max: number): string {
  const line = text.replace(/\s+/g, ' ').trim();
  const cut = clip(line, max);
  return cut === line ? line : `${cut.trimEnd()}…`;
}

/** "Ana, Ben and Eva" */
export const listed = (parts: string[]) => (parts.length < 2 ? parts.join('') : `${parts.slice(0, -1).join(', ')} and ${parts.at(-1)}`);

// ---------- statuses, priorities & people

export function statusOf(settings: Settings, id: string | null | undefined): Label {
  return settings.statuses.find((s) => s.id === id) ?? settings.statuses[0];
}

export function priorityOf(settings: Settings, id: string | null | undefined): Label | null {
  return id ? settings.priorities.find((p) => p.id === id) ?? null : null;
}

export function ownerOf(settings: Settings, id: string | null | undefined): Label | null {
  return id ? settings.people.find((p) => p.id === id) ?? null : null;
}

export function kindOf(settings: Settings, statusId: string | null | undefined): StatusKind {
  return statusOf(settings, statusId)?.kind ?? 'todo';
}

export function firstOfKind(settings: Settings, kind: StatusKind): Label | undefined {
  return settings.statuses.find((s) => s.kind === kind);
}

export function defaultStatusId(settings: Settings): string {
  return (firstOfKind(settings, 'todo') ?? settings.statuses.find((s) => s.kind !== 'done') ?? settings.statuses[0]).id;
}

export function isDone(settings: Settings, task: Task): boolean {
  return kindOf(settings, task.statusId) === 'done';
}

export function clampProgress(value: number): number {
  return Math.min(100, Math.max(0, Math.round(Number.isFinite(value) ? value : 0)));
}

export function effectiveProgress(settings: Settings, task: Task): number {
  return isDone(settings, task) ? 100 : clampProgress(task.progress);
}

/** 0 = highest priority; tasks without a priority sort last. */
export function priorityRank(settings: Settings, id: string | null): number {
  const i = id ? settings.priorities.findIndex((p) => p.id === id) : -1;
  return i < 0 ? settings.priorities.length : i;
}

/**
 * Keeps status and percentage consistent when a task changes:
 * - a "done" status means 100%, and reaching 100% marks the task done;
 * - dropping below 100% reopens a done task; moving off 0% starts a "to do" task;
 * - reopening a task as "to do" resets it to 0%.
 */
export function applyTaskRules(task: Task, patch: Partial<Task>, settings: Settings, now = new Date()): Partial<Task> {
  const out: Partial<Task> = { ...patch };
  const wasDone = isDone(settings, task);
  const stamp = now.toISOString();

  if (patch.statusId !== undefined && patch.statusId !== task.statusId) {
    const kind = kindOf(settings, patch.statusId);
    if (kind === 'done') {
      if (!wasDone) {
        out.progress = 100;
        out.completedAt = stamp;
      }
    } else if (wasDone) {
      out.completedAt = null;
      if (kind === 'todo') out.progress = 0;
    }
    return out;
  }

  if (patch.progress !== undefined) {
    const progress = clampProgress(patch.progress);
    out.progress = progress;
    if (progress === effectiveProgress(settings, task)) return out;
    if (progress >= 100 && !wasDone) {
      const done = firstOfKind(settings, 'done');
      if (done) {
        out.statusId = done.id;
        out.completedAt = stamp;
      }
    } else if (progress < 100 && wasDone) {
      const reopen = firstOfKind(settings, 'active') ?? firstOfKind(settings, 'todo');
      if (reopen) {
        out.statusId = reopen.id;
        out.completedAt = null;
      }
    } else if (progress > 0 && kindOf(settings, task.statusId) === 'todo') {
      const active = firstOfKind(settings, 'active');
      if (active) out.statusId = active.id;
    }
  }
  return out;
}

export function averageProgress(settings: Settings, tasks: Task[]): number {
  if (!tasks.length) return 0;
  return Math.round(tasks.reduce((sum, t) => sum + effectiveProgress(settings, t), 0) / tasks.length);
}

export function projectProgress(project: Project, tasks: Task[], settings: Settings): number {
  if (project.progressMode === 'manual') return clampProgress(project.manualProgress);
  return averageProgress(settings, tasks.filter((t) => t.projectId === project.id));
}

// ---------- ordering

export function byOrder<T extends { order: number; createdAt: string }>(a: T, b: T): number {
  return a.order - b.order || a.createdAt.localeCompare(b.createdAt);
}

export function nextOrder(list: { order: number }[]): number {
  return list.length ? Math.max(...list.map((x) => x.order)) + 1 : 0;
}

// ---------- routines

export function routineAppliesOn(routine: Routine, date: string): boolean {
  return !routine.archived && routine.days.includes(weekday(date));
}

/** Consecutive scheduled days the routine was done, counting back from `date`. */
export function routineStreak(routine: Routine, checks: Record<string, string[]>, date: string): number {
  if (!routine.days.length) return 0;
  const done = (d: string) => checks[d]?.includes(routine.id) ?? false;
  let day = date;
  // An unchecked today doesn't break the streak yet.
  if (!done(day)) day = addDays(day, -1);
  let streak = 0;
  for (let i = 0; i < 366; i++, day = addDays(day, -1)) {
    if (!routine.days.includes(weekday(day))) continue;
    if (!done(day)) break;
    streak++;
  }
  return streak;
}

// ---------- first run

/** `user` is who it is for when there are accounts: only they see its projects, and tasks can belong to them. */
export function buildSeed(today: string, user?: User | null): DB {
  const now = new Date().toISOString();
  const stamps = { createdAt: now, updatedAt: now };
  const settings = defaultSettings();
  settings.inboxProject = 'seed-inbox';
  if (user) settings.people = [{ id: user.id, name: user.name, color: 'blue', account: user.id }];
  const members = user ? [user.id] : null;
  const projects: Project[] = [
    {
      ...projectDefaults(),
      ...stamps,
      id: 'seed-inbox',
      name: 'Inbox',
      icon: '📥',
      color: 'gray',
      description: 'Quick tasks that don’t belong to a project yet.',
      members,
      order: 0,
    },
    {
      ...projectDefaults(),
      ...stamps,
      id: 'seed-tour',
      name: 'Getting started',
      icon: '🚀',
      color: 'blue',
      description: 'A short tour of what Daily can do. Delete this project when you are done with it.',
      startDate: today,
      dueDate: addDays(today, 7),
      members,
      order: 1,
    },
  ];
  const groups: Group[] = [
    { ...groupDefaults(), ...stamps, id: 'seed-inbox-tasks', projectId: 'seed-inbox', name: 'Tasks', color: 'gray' },
    { ...groupDefaults(), ...stamps, id: 'seed-tour-first', projectId: 'seed-tour', name: 'Try these first', color: 'blue' },
    { ...groupDefaults(), ...stamps, id: 'seed-tour-next', projectId: 'seed-tour', name: 'Then explore', color: 'violet', order: 1 },
  ];
  const task = (id: string, groupId: string, order: number, title: string, extra: Partial<Task> = {}): Task => ({
    ...taskDefaults(settings),
    ...stamps,
    id,
    projectId: 'seed-tour',
    groupId,
    order,
    title,
    ...extra,
  });
  const tasks: Task[] = [
    task('seed-t1', 'seed-tour-first', 0, 'Click a status to change it', {
      statusId: 'working',
      priorityId: 'high',
      progress: 40,
      dueDate: today,
    }),
    task('seed-t2', 'seed-tour-first', 1, 'Drag a progress bar to set the percentage', { priorityId: 'medium' }),
    task('seed-t3', 'seed-tour-first', 2, 'Open this task to see its subtasks and notes', {
      statusId: 'working',
      priorityId: 'medium',
      progress: 33,
      notes: 'Every task has notes, updates, subtasks, dates, tags and a time log. Subtasks have their own status and due date, and checking them moves the progress bar.',
      subtasks: [
        { ...subtaskDefaults(), id: 'seed-s1', title: 'Open the task', done: true },
        { ...subtaskDefaults(), id: 'seed-s2', title: 'Check a subtask' },
        { ...subtaskDefaults(), id: 'seed-s3', title: 'Watch the progress change' },
      ],
    }),
    task('seed-t4', 'seed-tour-first', 3, 'Tick the circle to mark a task done', { priorityId: 'low' }),
    task('seed-t5', 'seed-tour-next', 0, 'Plan your day on the Today page', { plannedFor: today, priorityId: 'medium' }),
    task('seed-t6', 'seed-tour-next', 1, 'Log time with the timer in the top bar', { dueDate: addDays(today, 1) }),
    task('seed-t7', 'seed-tour-next', 2, 'Create your first real project', { priorityId: 'high', dueDate: addDays(today, 3) }),
    task('seed-t8', 'seed-tour-next', 3, 'Rename statuses and priorities in Settings', { dueDate: addDays(today, 7) }),
  ];
  const routines: Routine[] = [
    { ...routineDefaults(), ...stamps, id: 'seed-r1', name: 'Plan the day', days: [1, 2, 3, 4, 5], color: 'blue' },
    { ...routineDefaults(), ...stamps, id: 'seed-r2', name: 'Log what I worked on', days: [1, 2, 3, 4, 5], color: 'aqua', order: 1 },
  ];
  return {
    settings,
    timer: null,
    projects,
    groups,
    tasks,
    updates: [],
    automations: [],
    activities: [],
    routines,
    inbox: [],
    routineChecks: {},
    dayNotes: {},
    plans: { 'seed-t5': today },
    kept: {},
  };
}
