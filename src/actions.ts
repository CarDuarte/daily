// Every change goes through commit(): it updates the screen at once and queues the write,
// so writes reach the server in order. On failure the app reloads the server's copy.

import { api, ApiError } from './api';
import { categoricalAt } from './lib/colors';
import { isoToKey, timeOf, todayKey, toKey } from './lib/dates';
import { newId } from './lib/ids';
import {
  activityDefaults,
  applyTaskRules,
  buildSeed,
  byOrder,
  defaultStatusId,
  firstOfKind,
  groupDefaults,
  isDone,
  nextOrder,
  projectDefaults,
  routineDefaults,
  taskDefaults,
} from './lib/logic';
import { applyChanges, everything, fromServer, toCollections } from './lib/wire';
import { navigate, parseRoute } from './router';
import {
  activityDialogAtom,
  bootErrorAtom,
  confirmAtom,
  dbAtom,
  openTaskAtom,
  projectDialogAtom,
  sessionAtom,
  storageAtom,
  toastsAtom,
  type ConfirmRequest,
} from './state';
import type { Activity, Changes, DB, Group, Project, Routine, Settings, Task, Timer, WireCollection, WireRecord } from './types';

// ---------- plumbing

let queue: Promise<unknown> = Promise.resolve();
let writeCount = 0;
let lastLoadedAt = 0;

function enqueue<T>(fn: () => Promise<T>): Promise<T> {
  const run = queue.then(fn);
  queue = run.catch(() => undefined);
  return run;
}

export function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

function markSignedOut() {
  const current = sessionAtom.get();
  sessionAtom.set({ authRequired: true, configError: null, ...current, authenticated: false });
}

function handleFailure(err: unknown) {
  if (err instanceof ApiError && err.status === 401) return markSignedOut();
  toast(errorMessage(err), 'error');
  void refresh();
}

function commit(changes: Changes) {
  const current = dbAtom.get();
  if (!current || (!changes.put.length && !changes.del.length)) return;
  dbAtom.set(applyChanges(current, changes));
  writeCount += 1;
  enqueue(() => api.batch(changes)).catch(handleFailure);
}

function db(): DB {
  const current = dbAtom.get();
  if (!current) throw new Error('Data is not loaded yet');
  return current;
}

const now = () => new Date().toISOString();
const put = <T extends WireRecord>(c: WireCollection, d: T) => ({ c, d });
const del = (c: WireCollection, id: string) => ({ c, id });

// ---------- loading & signing in

export async function boot() {
  bootErrorAtom.set(null);
  try {
    const session = await api.session();
    sessionAtom.set(session);
    if (session.authenticated) await loadState();
  } catch (err) {
    if (err instanceof ApiError && err.status === 401) return markSignedOut();
    bootErrorAtom.set(errorMessage(err));
  }
}

async function loadState() {
  const state = await enqueue(() => api.state());
  storageAtom.set(state.storage);
  let loaded = fromServer(state.collections);
  if (!loaded) {
    // First run: store the welcome data. Fixed ids keep a second tab from duplicating it.
    // Reloading afterwards keeps any records that were stored before the settings existed.
    const seed = buildSeed(todayKey());
    await enqueue(() => api.batch(everything(seed)));
    loaded = fromServer((await enqueue(() => api.state())).collections) ?? seed;
  }
  dbAtom.set(loaded);
  lastLoadedAt = Date.now();
}

/** Reloads from the server, e.g. to pick up changes made on another device. */
export async function refresh() {
  if (!dbAtom.get()) return;
  const writesBefore = writeCount;
  try {
    const state = await enqueue(() => api.state());
    // Edits made while this was loading are newer than the response; keep them.
    if (writesBefore !== writeCount) return;
    const fresh = fromServer(state.collections);
    if (fresh) dbAtom.set(fresh);
    lastLoadedAt = Date.now();
  } catch (err) {
    if (err instanceof ApiError && err.status === 401) markSignedOut();
  }
}

export function refreshIfStale(maxAgeMs = 30_000) {
  if (Date.now() - lastLoadedAt > maxAgeMs) void refresh();
}

export async function login(password: string): Promise<string | null> {
  try {
    await api.login(password);
    const session = await api.session();
    sessionAtom.set(session);
    if (session.authenticated) await loadState();
    return null;
  } catch (err) {
    return errorMessage(err);
  }
}

export async function logout() {
  try {
    await api.logout();
  } finally {
    dbAtom.set(null);
    openTaskAtom.set(null);
    markSignedOut();
  }
}

// ---------- feedback & dialogs

let toastSeq = 0;

export function toast(message: string, kind: 'info' | 'error' = 'info') {
  const id = ++toastSeq;
  toastsAtom.set([...toastsAtom.get(), { id, message, kind }]);
  setTimeout(() => toastsAtom.set(toastsAtom.get().filter((t) => t.id !== id)), kind === 'error' ? 6000 : 3200);
}

export function dismissToast(id: number) {
  toastsAtom.set(toastsAtom.get().filter((t) => t.id !== id));
}

export function confirmDialog(request: Omit<ConfirmRequest, 'resolve'>): Promise<boolean> {
  return new Promise((resolve) => {
    confirmAtom.get()?.resolve(false);
    confirmAtom.set({
      ...request,
      resolve: (ok) => {
        confirmAtom.set(null);
        resolve(ok);
      },
    });
  });
}

export const openTask = (id: string | null) => openTaskAtom.set(id);
export const openNewProject = () => projectDialogAtom.set({ mode: 'create' });
export const openEditProject = (id: string) => projectDialogAtom.set({ mode: 'edit', id });
export const openActivityDialog = (state: { activityId?: string; defaults?: Partial<Activity> } = {}) =>
  activityDialogAtom.set(state);

// ---------- shared cascade helpers

/** Clears links to deleted projects/tasks from logged time and the timer. Logged time is kept. */
function unlinkPuts(d: DB, projectId: string | null, taskIds: Set<string>): Changes['put'] {
  const stamp = now();
  const out: Changes['put'] = [];
  const dropsProject = (id: string | null) => projectId !== null && id === projectId;
  const dropsTask = (id: string | null) => id !== null && taskIds.has(id);
  for (const a of d.activities) {
    if (!dropsProject(a.projectId) && !dropsTask(a.taskId)) continue;
    out.push(
      put('activities', {
        ...a,
        projectId: dropsProject(a.projectId) ? null : a.projectId,
        taskId: dropsTask(a.taskId) || dropsProject(a.projectId) ? null : a.taskId,
        updatedAt: stamp,
      }),
    );
  }
  const timer = d.timer;
  if (timer && (dropsProject(timer.projectId) || dropsTask(timer.taskId))) {
    const next: Timer = { ...timer, projectId: dropsProject(timer.projectId) ? null : timer.projectId, taskId: null };
    out.push(put('meta', { id: 'timer', timer: next }));
  }
  return out;
}

// ---------- projects & groups

export type ProjectTemplate = 'simple' | 'weekly' | 'phases';

export const PROJECT_TEMPLATES: { id: ProjectTemplate; name: string; groups: string[] }[] = [
  { id: 'simple', name: 'One list', groups: ['Tasks'] },
  { id: 'weekly', name: 'This week · Next week · Later', groups: ['This week', 'Next week', 'Later'] },
  { id: 'phases', name: 'Planning · In progress · Review', groups: ['Planning', 'In progress', 'Review'] },
];

export function createProject(data: Partial<Project>, template: ProjectTemplate = 'simple'): Project {
  const d = db();
  const stamp = now();
  const project: Project = {
    ...projectDefaults(),
    color: categoricalAt(d.projects.length),
    ...data,
    id: newId(),
    order: nextOrder(d.projects),
    createdAt: stamp,
    updatedAt: stamp,
  };
  const names = PROJECT_TEMPLATES.find((t) => t.id === template)?.groups ?? ['Tasks'];
  const groups: Group[] = names.map((name, i) => ({
    ...groupDefaults(),
    id: newId(),
    projectId: project.id,
    name,
    color: categoricalAt(i),
    order: i,
    createdAt: stamp,
    updatedAt: stamp,
  }));
  commit({ put: [put('projects', project), ...groups.map((g) => put('groups', g))], del: [] });
  return project;
}

export function updateProject(id: string, patch: Partial<Project>) {
  const project = db().projects.find((p) => p.id === id);
  if (project) commit({ put: [put('projects', { ...project, ...patch, updatedAt: now() })], del: [] });
}

export function deleteProject(id: string) {
  const d = db();
  const groups = d.groups.filter((g) => g.projectId === id);
  const tasks = d.tasks.filter((t) => t.projectId === id);
  if (tasks.some((t) => t.id === openTaskAtom.get())) openTaskAtom.set(null);
  commit({
    put: unlinkPuts(d, id, new Set(tasks.map((t) => t.id))),
    del: [del('projects', id), ...groups.map((g) => del('groups', g.id)), ...tasks.map((t) => del('tasks', t.id))],
  });
}

export async function confirmDeleteProject(project: Project) {
  const tasks = db().tasks.filter((t) => t.projectId === project.id).length;
  const ok = await confirmDialog({
    title: `Delete “${project.name}”?`,
    message: `This deletes the project and its ${tasks} task${tasks === 1 ? '' : 's'}. Time you logged on it stays in your daily log. Archiving the project keeps everything instead.`,
    confirmLabel: 'Delete project',
    danger: true,
  });
  if (!ok) return false;
  const route = parseRoute(window.location.hash);
  if (route.page === 'project' && route.id === project.id) navigate({ page: 'projects' });
  deleteProject(project.id);
  return true;
}

export function createGroup(projectId: string, name = 'New group'): Group {
  const d = db();
  const siblings = d.groups.filter((g) => g.projectId === projectId);
  const stamp = now();
  const group: Group = {
    ...groupDefaults(),
    id: newId(),
    projectId,
    name,
    color: categoricalAt(siblings.length),
    order: nextOrder(siblings),
    createdAt: stamp,
    updatedAt: stamp,
  };
  commit({ put: [put('groups', group)], del: [] });
  return group;
}

export function updateGroup(id: string, patch: Partial<Group>) {
  const group = db().groups.find((g) => g.id === id);
  if (group) commit({ put: [put('groups', { ...group, ...patch, updatedAt: now() })], del: [] });
}

export function deleteGroup(id: string) {
  const d = db();
  const tasks = d.tasks.filter((t) => t.groupId === id);
  commit({
    put: unlinkPuts(d, null, new Set(tasks.map((t) => t.id))),
    del: [del('groups', id), ...tasks.map((t) => del('tasks', t.id))],
  });
}

// ---------- tasks

export function createTask(data: Partial<Task> & { projectId: string }): Task {
  const d = db();
  const stamp = now();
  const extra: Changes['put'] = [];
  let group = d.groups.find((g) => g.id === data.groupId);
  if (!group) group = d.groups.filter((g) => g.projectId === data.projectId).sort(byOrder)[0];
  if (!group) {
    group = { ...groupDefaults(), id: newId(), projectId: data.projectId, name: 'Tasks', color: 'blue', createdAt: stamp, updatedAt: stamp };
    extra.push(put('groups', group));
  }
  const task: Task = {
    ...taskDefaults(d.settings),
    ...data,
    id: newId(),
    projectId: group.projectId,
    groupId: group.id,
    order: nextOrder(d.tasks.filter((t) => t.groupId === group.id)),
    createdAt: stamp,
    updatedAt: stamp,
  };
  if (isDone(d.settings, task)) {
    task.progress = 100;
    task.completedAt = stamp;
  }
  commit({ put: [...extra, put('tasks', task)], del: [] });
  return task;
}

export function updateTask(id: string, patch: Partial<Task>) {
  const d = db();
  const task = d.tasks.find((t) => t.id === id);
  if (!task) return;
  const changes = applyTaskRules(task, patch, d.settings);
  commit({ put: [put('tasks', { ...task, ...changes, updatedAt: now() })], del: [] });
}

/** Ticks a task done, or reopens it as not started. */
export function setTaskDone(id: string, done: boolean) {
  const settings = db().settings;
  const target = done ? firstOfKind(settings, 'done')?.id : defaultStatusId(settings);
  if (target) updateTask(id, { statusId: target });
}

export function deleteTask(id: string) {
  const d = db();
  if (openTaskAtom.get() === id) openTaskAtom.set(null);
  commit({ put: unlinkPuts(d, null, new Set([id])), del: [del('tasks', id)] });
}

export function duplicateTask(id: string): Task | null {
  const d = db();
  const original = d.tasks.find((t) => t.id === id);
  if (!original) return null;
  const siblings = d.tasks.filter((t) => t.groupId === original.groupId).sort(byOrder);
  const after = siblings[siblings.findIndex((t) => t.id === id) + 1];
  const stamp = now();
  const copy: Task = {
    ...original,
    id: newId(),
    title: `${original.title} (copy)`,
    subtasks: original.subtasks.map((s) => ({ ...s, id: newId() })),
    order: after ? (original.order + after.order) / 2 : original.order + 1,
    createdAt: stamp,
    updatedAt: stamp,
  };
  commit({ put: [put('tasks', copy)], del: [] });
  return copy;
}

/**
 * Moves a task into a group, next to another task (or to the end when `anchorId` is null),
 * renumbering that group.
 */
export function moveTask(taskId: string, groupId: string, anchorId: string | null, place: 'before' | 'after' = 'before') {
  const d = db();
  const group = d.groups.find((g) => g.id === groupId);
  if (!group || !d.tasks.some((t) => t.id === taskId)) return;
  const byId = new Map(d.tasks.map((t) => [t.id, t]));
  const ids = d.tasks
    .filter((t) => t.groupId === groupId && t.id !== taskId)
    .sort(byOrder)
    .map((t) => t.id);
  const anchor = anchorId ? ids.indexOf(anchorId) : -1;
  ids.splice(anchor < 0 ? ids.length : anchor + (place === 'after' ? 1 : 0), 0, taskId);
  const stamp = now();
  const puts = ids.flatMap((id, order) => {
    const t = byId.get(id)!;
    if (t.order === order && t.groupId === groupId) return [];
    return [put('tasks', { ...t, order, groupId, projectId: group.projectId, updatedAt: stamp })];
  });
  commit({ put: puts, del: [] });
}

/** Moves a task one place up or down within its group. */
export function nudgeTask(taskId: string, direction: -1 | 1) {
  const d = db();
  const task = d.tasks.find((t) => t.id === taskId);
  if (!task) return;
  const siblings = d.tasks.filter((t) => t.groupId === task.groupId).sort(byOrder);
  const neighbor = siblings[siblings.findIndex((t) => t.id === taskId) + direction];
  if (neighbor) moveTask(taskId, task.groupId, neighbor.id, direction < 0 ? 'before' : 'after');
}

export async function confirmDeleteTask(task: Task) {
  const ok = await confirmDialog({
    title: 'Delete this task?',
    message: `“${task.title}” will be deleted. Time logged on it stays in your daily log.`,
    confirmLabel: 'Delete task',
    danger: true,
  });
  if (ok) deleteTask(task.id);
  return ok;
}

export function moveTaskToProject(taskId: string, projectId: string) {
  const d = db();
  const group = d.groups.filter((g) => g.projectId === projectId).sort(byOrder)[0] ?? createGroup(projectId, 'Tasks');
  moveTask(taskId, group.id, null);
}

// ---------- activities (time log) & timer

export function createActivity(data: Partial<Activity> & { date: string }): Activity {
  const stamp = now();
  const activity: Activity = { ...activityDefaults(), ...data, id: newId(), createdAt: stamp, updatedAt: stamp };
  commit({ put: [put('activities', activity)], del: [] });
  return activity;
}

export function updateActivity(id: string, patch: Partial<Activity>) {
  const activity = db().activities.find((a) => a.id === id);
  if (activity) commit({ put: [put('activities', { ...activity, ...patch, updatedAt: now() })], del: [] });
}

export function deleteActivity(id: string) {
  commit({ put: [], del: [del('activities', id)] });
}

export function startTimer(timer: Omit<Timer, 'startedAt'>) {
  commit({ put: [put('meta', { id: 'timer', timer: { ...timer, startedAt: now() } })], del: [] });
}

/** Stops the timer and logs the elapsed time as an activity on the day it started. */
export function stopTimer(): Activity | null {
  const timer = db().timer;
  if (!timer) return null;
  const started = new Date(timer.startedAt);
  const stamp = now();
  const activity: Activity = {
    ...activityDefaults(),
    id: newId(),
    date: toKey(started),
    startTime: timeOf(timer.startedAt),
    minutes: Math.max(1, Math.round((Date.now() - started.getTime()) / 60_000)),
    title: timer.title.trim() || 'Untitled activity',
    projectId: timer.projectId,
    taskId: timer.taskId,
    createdAt: stamp,
    updatedAt: stamp,
  };
  commit({ put: [put('activities', activity), put('meta', { id: 'timer', timer: null })], del: [] });
  return activity;
}

export function discardTimer() {
  commit({ put: [put('meta', { id: 'timer', timer: null })], del: [] });
}

// ---------- routines, notes & settings

export function createRoutine(name: string): Routine {
  const d = db();
  const stamp = now();
  const routine: Routine = {
    ...routineDefaults(),
    id: newId(),
    name,
    color: categoricalAt(d.routines.length),
    order: nextOrder(d.routines),
    createdAt: stamp,
    updatedAt: stamp,
  };
  commit({ put: [put('routines', routine)], del: [] });
  return routine;
}

export function updateRoutine(id: string, patch: Partial<Routine>) {
  const routine = db().routines.find((r) => r.id === id);
  if (routine) commit({ put: [put('routines', { ...routine, ...patch, updatedAt: now() })], del: [] });
}

export function deleteRoutine(id: string) {
  const d = db();
  const changes: Changes = { put: [], del: [del('routines', id)] };
  for (const [date, ids] of Object.entries(d.routineChecks)) {
    if (!ids.includes(id)) continue;
    const rest = ids.filter((x) => x !== id);
    if (rest.length) changes.put.push(put('routineChecks', { id: date, routineIds: rest }));
    else changes.del.push(del('routineChecks', date));
  }
  commit(changes);
}

export function toggleRoutine(date: string, routineId: string) {
  const current = db().routineChecks[date] ?? [];
  const next = current.includes(routineId) ? current.filter((x) => x !== routineId) : [...current, routineId];
  commit(
    next.length
      ? { put: [put('routineChecks', { id: date, routineIds: next })], del: [] }
      : { put: [], del: [del('routineChecks', date)] },
  );
}

export function setDayNote(date: string, text: string) {
  if ((db().dayNotes[date] ?? '') === text) return;
  commit(text.trim() ? { put: [put('dayNotes', { id: date, text })], del: [] } : { put: [], del: [del('dayNotes', date)] });
}

/** Saves settings; tasks using a removed status, priority or person fall back to a default (or none). */
export function updateSettings(next: Settings) {
  const d = db();
  const statusIds = new Set(next.statuses.map((s) => s.id));
  const priorityIds = new Set(next.priorities.map((p) => p.id));
  const personIds = new Set(next.people.map((p) => p.id));
  const fallback = defaultStatusId(next);
  const stamp = now();
  const puts: Changes['put'] = [put('meta', { id: 'settings', ...next })];
  for (const t of d.tasks) {
    const statusGone = !statusIds.has(t.statusId);
    const priorityGone = t.priorityId !== null && !priorityIds.has(t.priorityId);
    const ownerGone = t.ownerId !== null && !personIds.has(t.ownerId);
    if (!statusGone && !priorityGone && !ownerGone) continue;
    puts.push(
      put('tasks', {
        ...t,
        statusId: statusGone ? fallback : t.statusId,
        priorityId: priorityGone ? null : t.priorityId,
        ownerId: ownerGone ? null : t.ownerId,
        updatedAt: stamp,
      }),
    );
  }
  commit({ put: puts, del: [] });
}

// ---------- export & import

export function exportData() {
  const payload = { app: 'daily', version: 1, exportedAt: now(), collections: toCollections(db()) };
  const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = `daily-export-${todayKey()}.json`;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export async function importData(file: File): Promise<boolean> {
  let parsed: unknown;
  try {
    parsed = JSON.parse(await file.text());
  } catch {
    toast('That file is not valid JSON.', 'error');
    return false;
  }
  const collections = (parsed as { collections?: unknown } | null)?.collections;
  const imported = collections && typeof collections === 'object' ? fromServer(collections as never) : null;
  if (!imported) {
    toast('That file is not a Daily export.', 'error');
    return false;
  }
  const ok = await confirmDialog({
    title: 'Replace all data?',
    message: `Everything in Daily now will be replaced with this file (${imported.projects.length} projects, ${imported.tasks.length} tasks, ${imported.activities.length} logged activities). Export first if you might want the current data back.`,
    confirmLabel: 'Replace everything',
    danger: true,
  });
  if (!ok) return false;
  try {
    writeCount += 1;
    await enqueue(() => api.replaceAll(toCollections(imported)));
    openTaskAtom.set(null);
    await loadState();
    toast('Import complete.');
    return true;
  } catch (err) {
    handleFailure(err);
    return false;
  }
}

// ---------- small queries shared by pages

export function completedOn(task: Task, settings: Settings, date: string): boolean {
  return Boolean(task.completedAt) && isDone(settings, task) && isoToKey(task.completedAt!) === date;
}
