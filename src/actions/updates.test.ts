// Updates on tasks: what is saved of them, and that they stay with their task wherever it goes.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { matcher, readFilter } from '../lib/filter';
import { buildSeed } from '../lib/logic';
import { applyChanges } from '../lib/wire';
import type { Changes, DB, Update } from '../types';

const saved: Changes[] = [];
vi.mock('../sync/sync', async () => {
  const { dbAtom } = await import('../state');
  return {
    lastRefresh: () => 0,
    save: (changes: Changes) => {
      saved.push(changes);
      dbAtom.set(applyChanges(dbAtom.get()!, changes));
    },
  };
});

const { addUpdate, deleteUpdate, editUpdate } = await import('./updates');
const { deleteTasks, duplicateTask, moveTask, moveTasks, moveTaskToProject, setTaskDone, updateTask } = await import('./tasks');
const { deleteGroup, deleteProject } = await import('./projects');
const { redo, undo } = await import('./store');
const { dbAtom, sessionAtom } = await import('../state');

const LONG_AGO = '2026-09-01T10:00:00.000Z';
const [T1, T2] = ['seed-t1', 'seed-t2']; // Both in the group seed-tour-first of the project seed-tour.
const db = () => dbAtom.get()!;
const task = (id = T1) => db().tasks.find((t) => t.id === id)!;
const written = (id: string, taskId: string, text = id): Update => ({ id, taskId, projectId: 'seed-tour', by: null, text, createdAt: LONG_AGO, updatedAt: LONG_AGO });
/** Which updates there are, and where. */
const places = () => Object.fromEntries(db().updates.map((u) => [u.id, u.projectId]));
const byId = (state: DB) => [state.projects, state.groups, state.tasks, state.updates].map((list) => [...list].sort((a, b) => (a.id < b.id ? -1 : 1)));

beforeEach(() => {
  const seed = buildSeed('2026-11-03');
  dbAtom.set({ ...seed, tasks: seed.tasks.map((t) => ({ ...t, updatedAt: LONG_AGO })), updates: [written('u1', T1), written('u2', T1), written('u3', T2)] });
  sessionAtom.set({ accounts: false, user: { id: 'owner', name: '', login: '', role: 'admin' }, setup: null, configError: null, maxFileBytes: null });
  saved.length = 0;
});

describe('an update', () => {
  it('is saved with who wrote it, when and where, and counts as activity on its task', () => {
    addUpdate(T1, '  Called them back.\nThey agree. ');
    const update = db().updates.at(-1)!;
    expect(update).toEqual({ id: expect.any(String), taskId: T1, projectId: 'seed-tour', by: null, text: 'Called them back.\nThey agree.', createdAt: update.updatedAt, updatedAt: expect.stringMatching(/Z$/) });
    // Nothing else of the task is sent, so what others change about it at this moment stays.
    expect(saved).toEqual([{ put: [{ c: 'tasks', patch: true, d: { id: T1, updatedAt: update.createdAt } }, { c: 'updates', d: update }], del: [] }]);

    sessionAtom.set({ ...sessionAtom.get()!, accounts: true });
    addUpdate(T1, 'With an account');
    expect(db().updates.at(-1)!.by).toBe('owner');
  });

  it('ends the days on which nothing happened, also when it is edited or deleted', () => {
    const idle = () => db().tasks.filter(matcher(readFilter('idle=14'), db())).some((t) => t.id === T1);
    for (const change of [() => addUpdate(T1, 'New'), () => editUpdate('u1', 'Edited'), () => deleteUpdate('u1')]) {
      dbAtom.set({ ...db(), tasks: db().tasks.map((t) => ({ ...t, updatedAt: LONG_AGO })) });
      expect(idle()).toBe(true);
      change();
      expect(idle()).toBe(false);
    }
  });

  it('can be edited, which sends only the text', () => {
    editUpdate('u1', 'Better words ');
    const { text, createdAt, updatedAt } = db().updates[0];
    expect([text, createdAt, updatedAt > createdAt]).toEqual(['Better words', LONG_AGO, true]);
    expect(saved[0].put).toEqual([{ c: 'tasks', patch: true, d: { id: T1, updatedAt } }, { c: 'updates', patch: true, d: { id: 'u1', text, updatedAt } }]);
  });

  it('isn’t saved when there is nothing to save', () => {
    addUpdate(T1, ' \n ');
    addUpdate('no task', 'Hello?');
    editUpdate('u1', 'u1');
    editUpdate('u1', ' ');
    editUpdate('gone', 'Hello?');
    deleteUpdate('gone');
    expect(saved).toEqual([]);
  });

  it('can be taken back also when someone moved its task meanwhile', () => {
    addUpdate(T1, 'New');
    dbAtom.set(applyChanges(db(), { put: [{ c: 'tasks', patch: true, d: { id: T1, projectId: 'seed-inbox' } as never }], del: [] }));
    expect(places()).toMatchObject({ u1: 'seed-inbox', u2: 'seed-inbox' });
    undo();
    expect(places()).toEqual({ u1: 'seed-inbox', u2: 'seed-inbox', u3: 'seed-tour' });
  });

  it('can be taken back and brought back, with the time of its task', () => {
    const before = db();
    addUpdate(T1, 'New');
    const after = db();
    undo();
    expect(byId(db())).toEqual(byId(before));
    redo();
    expect(byId(db())).toEqual(byId(after));
    undo();
    editUpdate('u1', 'Edited');
    deleteUpdate('u1');
    deleteUpdate('u2');
    expect(places()).toEqual({ u3: 'seed-tour' });
    for (let i = 0; i < 3; i++) undo();
    expect(byId(db())).toEqual(byId(before));
  });
});

describe('updates follow their task', () => {
  it('to another project, however it gets there, and back again', async () => {
    const before = db();
    const moves = [() => moveTask(T1, 'seed-inbox-tasks', null), () => moveTasks([T1], 'seed-inbox-tasks'), () => moveTaskToProject(T1, 'seed-inbox')];
    for (const move of moves) {
      await move();
      expect([task().projectId, places()]).toEqual(['seed-inbox', { u1: 'seed-inbox', u2: 'seed-inbox', u3: 'seed-tour' }]);
      // The server takes them along itself, so they aren't sent. And they weren't edited by that.
      expect(saved.at(-1)!.put.map((p) => p.c)).toEqual(expect.not.arrayContaining(['updates']));
      expect(db().updates.map((u) => u.updatedAt)).toEqual([LONG_AGO, LONG_AGO, LONG_AGO]);
      undo();
      expect(byId(db())).toEqual(byId(before));
    }
  });

  it('back again on undo, also one that was written in between', () => {
    moveTask(T1, 'seed-inbox-tasks', null);
    dbAtom.set({ ...db(), updates: [...db().updates, { ...written('theirs', T1), projectId: 'seed-inbox', by: 'eva' }] });
    undo();
    expect(places()).toEqual({ u1: 'seed-tour', u2: 'seed-tour', u3: 'seed-tour', theirs: 'seed-tour' });
  });

  it('and leave behind what isn’t with it: that is from someone who can’t see it any more', () => {
    dbAtom.set({ ...db(), updates: [...db().updates, { ...written('stray', T1), projectId: 'seed-inbox' }] });
    deleteTasks([T1]);
    expect(places()).toEqual({ u3: 'seed-tour', stray: 'seed-inbox' });
    undo();
    expect(places()).toEqual({ u1: 'seed-tour', u2: 'seed-tour', u3: 'seed-tour', stray: 'seed-inbox' });
  });

  it('but aren’t touched when it stays in its project, or changes otherwise', () => {
    moveTask(T1, 'seed-tour-next', null);
    updateTask(T1, { title: 'Renamed' });
    setTaskDone(T1, true);
    expect(saved.flatMap((s) => s.put).filter((p) => p.c === 'updates')).toEqual([]);
  });

  it('when it is deleted, alone or with its group or project, and come back with it', () => {
    const before = db();
    const deletions: [() => void, string[]][] = [
      [() => deleteTasks([T1]), ['u3']],
      [() => deleteTasks([T1, T2]), []],
      [() => deleteGroup('seed-tour-first'), []],
      [() => void deleteProject('seed-tour'), []],
    ];
    for (const [remove, left] of deletions) {
      remove();
      expect(Object.keys(places())).toEqual(left);
      undo();
      expect(byId(db())).toEqual(byId(before));
    }
  });

  it('come back after their task, so a change sent in parts never has one without it', () => {
    deleteProject('seed-tour');
    undo();
    const order = saved.at(-1)!.put.map((p) => p.c);
    expect(order.lastIndexOf('tasks')).toBeLessThan(order.indexOf('updates'));
  });

  it('and stay with it when it is copied, or repeated', () => {
    duplicateTask(T1);
    updateTask(T1, { repeat: { every: 1, unit: 'week' } });
    setTaskDone(T1, true);
    expect(db().tasks).toHaveLength(10);
    expect(db().updates.map((u) => u.taskId)).toEqual([T1, T1, T2]);
  });
});
