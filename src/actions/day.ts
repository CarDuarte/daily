// Routines, daily notes and notifications: things that are only yours.

import { categoricalAt } from '../lib/colors';
import { newId } from '../lib/ids';
import { nextOrder, routineDefaults } from '../lib/logic';
import { toStore } from '../lib/wire';
import { save } from '../sync/sync';
import type { Changes, Routine } from '../types';
import { commit, db, del, now, put, toastUndo } from './store';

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
  commit({ put: [put('routines', routine)], del: [] }, 'add routine');
  return routine;
}

export function updateRoutine(id: string, patch: Partial<Routine>) {
  const routine = db().routines.find((r) => r.id === id);
  if (routine) commit({ put: [put('routines', { ...routine, ...patch, updatedAt: now() })], del: [] }, 'edit routine');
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
  toastUndo('Routine deleted.', commit(changes, 'delete routine'));
}

export function toggleRoutine(date: string, routineId: string) {
  const current = db().routineChecks[date] ?? [];
  const checked = !current.includes(routineId);
  const next = checked ? [...current, routineId] : current.filter((x) => x !== routineId);
  commit(
    next.length
      ? { put: [put('routineChecks', { id: date, routineIds: next })], del: [] }
      : { put: [], del: [del('routineChecks', date)] },
    checked ? 'check routine' : 'uncheck routine',
  );
}

export function setDayNote(date: string, text: string) {
  if ((db().dayNotes[date] ?? '') === text) return;
  commit(
    text.trim() ? { put: [put('dayNotes', { id: date, text })], del: [] } : { put: [], del: [del('dayNotes', date)] },
    'edit daily notes',
    `day/${date}`,
  );
}

// Reading a notification isn't something to undo, so these skip the history.

export function markRead(ids: Iterable<string>) {
  const wanted = new Set(ids);
  const unread = db().inbox.filter((n) => wanted.has(n.id) && !n.read);
  if (unread.length) save(toStore(db(), { put: unread.map((n) => put('inbox', { ...n, read: true })), del: [] }));
}

export function clearInbox() {
  const read = db().inbox.filter((n) => n.read);
  if (read.length) save({ put: [], del: read.map((n) => del('inbox', n.id)) });
}
