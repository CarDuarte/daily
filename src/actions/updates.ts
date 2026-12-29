// Updates: what people write on a task as the work goes on.

import { newId } from '../lib/ids';
import { sessionAtom } from '../state';
import type { Update } from '../types';
import { commit, db, del, now, put, toastUndo } from './store';

/** Whatever happens to an update also counts as something happening on its task. */
function activity(taskId: string, stamp: string) {
  const task = db().tasks.find((t) => t.id === taskId);
  return task ? [put('tasks', { ...task, updatedAt: stamp })] : [];
}

export function addUpdate(taskId: string, text: string) {
  const task = db().tasks.find((t) => t.id === taskId);
  if (!task || !text.trim()) return;
  const stamp = now();
  const session = sessionAtom.get();
  const by = session?.accounts ? session.user?.id ?? null : null;
  const update: Update = { id: newId(), taskId, projectId: task.projectId, by, text: text.trim(), createdAt: stamp, updatedAt: stamp };
  commit({ put: [...activity(taskId, stamp), put('updates', update)], del: [] }, 'add update');
}

export function editUpdate(id: string, text: string) {
  const update = db().updates.find((u) => u.id === id);
  if (!update || !text.trim() || text.trim() === update.text) return;
  const stamp = now();
  commit({ put: [...activity(update.taskId, stamp), put('updates', { ...update, text: text.trim(), updatedAt: stamp })], del: [] }, 'edit update');
}

export function deleteUpdate(id: string) {
  const update = db().updates.find((u) => u.id === id);
  if (update) toastUndo('Update deleted.', commit({ put: activity(update.taskId, now()), del: [del('updates', id)] }, 'delete update'));
}
