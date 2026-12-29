import { isoToKey } from '../lib/dates';
import { newId } from '../lib/ids';
import { applyTaskRules, byOrder, defaultStatusId, firstOfKind, groupDefaults, isDone, nextOrder, subtaskDefaults, taskDefaults } from '../lib/logic';
import { repeatFrom } from '../lib/repeat';
import { subtaskStatus, withStatus } from '../lib/subtasks';
import { openTaskAtom } from '../state';
import { openTask } from './feedback';
import { mayReach } from './files';
import type { Changes, Settings, Subtask, Task } from '../types';
import { createGroup, unlinkPuts } from './projects';
import { commit, db, del, now, put, type Step, toastUndo } from './store';

const LABELS: Partial<Record<keyof Task, string>> = {
  statusId: 'change status',
  priorityId: 'change priority',
  ownerId: 'change owner',
  progress: 'change progress',
  dueDate: 'change due date',
  startDate: 'change start date',
  plannedFor: 'change plan',
  tags: 'change tags',
  notes: 'edit notes',
  title: 'rename task',
  subtasks: 'edit subtasks',
  estimateHours: 'change estimate',
  repeat: 'change repeat',
};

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
  commit({ put: [...extra, put('tasks', task)], del: [] }, 'add task');
  return task;
}

/** Changes several tasks in one step; `patch` can depend on the task. */
export function updateTasks(ids: Iterable<string>, patch: Partial<Task> | ((task: Task) => Partial<Task>), label?: string, merge?: string): Step | null {
  const d = db();
  const stamp = now();
  const wanted = new Set(ids);
  let name = label;
  const puts = d.tasks
    .filter((t) => wanted.has(t.id))
    .map((task) => {
      const own = { ...(typeof patch === 'function' ? patch(task) : patch) };
      name ??= LABELS[Object.keys(own)[0] as keyof Task] ?? 'edit task';
      if (own.dueDate !== undefined && task.repeat && own.repeat === undefined) own.repeat = repeatFrom(task.repeat, own.dueDate);
      return put('tasks', { ...task, ...applyTaskRules(task, own, d.settings), updatedAt: stamp });
    });
  return commit({ put: puts, del: [] }, name ?? 'edit task', merge);
}

export const updateTask = (id: string, patch: Partial<Task>) =>
  updateTasks([id], patch, undefined, 'notes' in patch ? `notes/${id}` : undefined);

/** Ticks a task done, or reopens it as not started. */
export function setTaskDone(id: string, done: boolean): Step | null {
  const settings = db().settings;
  const target = done ? firstOfKind(settings, 'done')?.id : defaultStatusId(settings);
  return target ? updateTasks([id], { statusId: target }, done ? 'finish task' : 'reopen task') : null;
}

/** Deletes tasks without a word, for a caller that says so itself. */
export function removeTasks(ids: Iterable<string>): Step | null {
  const tasks = new Set(ids);
  if (!tasks.size) return null;
  if (tasks.has(openTaskAtom.get() ?? '')) openTask(null);
  const label = tasks.size === 1 ? 'delete task' : `delete ${tasks.size} tasks`;
  return commit({ put: unlinkPuts(db(), null, tasks), del: [...tasks].map((id) => del('tasks', id)) }, label);
}

/** Deletes tasks right away; the message offers to take it back. */
export function deleteTasks(ids: Iterable<string>) {
  const tasks = new Set(ids);
  if (tasks.size) toastUndo(tasks.size === 1 ? 'Task deleted.' : `${tasks.size} tasks deleted.`, removeTasks(tasks));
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
    files: [], // They stay with the original, which decides who can open them.
    subtasks: original.subtasks.map((s) => ({ ...s, id: newId() })),
    order: after ? (original.order + after.order) / 2 : original.order + 1,
    createdAt: stamp,
    updatedAt: stamp,
  };
  commit({ put: [put('tasks', copy)], del: [] }, 'duplicate task');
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
  commit({ put: puts, del: [] }, 'move task');
}

/** Moves tasks to the end of a group, keeping their order. */
export function moveTasks(ids: Iterable<string>, groupId: string): Step | null {
  const d = db();
  const group = d.groups.find((g) => g.id === groupId);
  if (!group) return null;
  let order = nextOrder(d.tasks.filter((t) => t.groupId === groupId));
  const orders = new Map(d.tasks.filter((t) => new Set(ids).has(t.id) && t.groupId !== groupId).sort(byOrder).map((t) => [t.id, order++]));
  return updateTasks(orders.keys(), (t) => ({ groupId, projectId: group.projectId, order: orders.get(t.id)! }), orders.size === 1 ? 'move task' : `move ${orders.size} tasks`);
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

export async function moveTaskToProject(taskId: string, projectId: string) {
  const { tasks, projects } = db();
  if (!(await mayReach(tasks.filter((t) => t.id === taskId), projects.find((p) => p.id === projectId)?.members ?? null))) return;
  const group = db().groups.filter((g) => g.projectId === projectId).sort(byOrder)[0] ?? createGroup(projectId, 'Tasks');
  moveTask(taskId, group.id, null);
}

// ---------- subtasks

/** Changes one subtask. Finishing or reopening it moves the progress of its task along; nothing else does. */
export function updateSubtask(taskId: string, id: string, patch: Partial<Pick<Subtask, 'title' | 'statusId' | 'dueDate'>>, label: string) {
  const { settings } = db();
  updateTasks(
    [taskId],
    (task) => {
      const before = task.subtasks.find((s) => s.id === id);
      if (!before) return {};
      const after = patch.statusId ? withStatus(settings, { ...before, ...patch }, patch.statusId) : { ...before, ...patch };
      const subtasks = task.subtasks.map((s) => (s.id === id ? after : s));
      if (after.done === before.done) return { subtasks };
      return { subtasks, progress: Math.round((subtasks.filter((s) => s.done).length / subtasks.length) * 100) };
    },
    label,
  );
}

export function setSubtaskDone(taskId: string, id: string, done: boolean) {
  const { id: statusId } = subtaskStatus(db().settings, { done, statusId: null });
  updateSubtask(taskId, id, { statusId }, done ? 'finish subtask' : 'reopen subtask');
}

export const addSubtask = (taskId: string, title: string) =>
  updateTasks([taskId], (task) => ({ subtasks: [...task.subtasks, { ...subtaskDefaults(), id: newId(), title }] }), 'add subtask');

export const deleteSubtask = (taskId: string, id: string) =>
  toastUndo('Subtask deleted.', updateTasks([taskId], (task) => ({ subtasks: task.subtasks.filter((s) => s.id !== id) }), 'delete subtask'));

// ---------- finished tasks

export function completedOn(task: Task, settings: Settings, date: string): boolean {
  return Boolean(task.completedAt) && isDone(settings, task) && isoToKey(task.completedAt!) === date;
}
