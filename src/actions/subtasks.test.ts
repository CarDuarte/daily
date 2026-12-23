// What a change to a subtask does to its task, and what is saved of it.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { buildSeed, subtaskDefaults } from '../lib/logic';
import { subtaskStatus } from '../lib/subtasks';
import { applyChanges } from '../lib/wire';
import type { Changes, Label, Task } from '../types';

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

const { addSubtask, deleteSubtask, setSubtaskDone, updateSubtask, updateTask } = await import('./tasks');
const { updateSettings } = await import('./settings');
const { undo } = await import('./store');
const { dbAtom } = await import('../state');

const ID = 'seed-t3'; // It has three subtasks, the first of them done.
const db = () => dbAtom.get()!;
const task = () => db().tasks.find((t) => t.id === ID)!;
const status = (i: number) => subtaskStatus(db().settings, task().subtasks[i]).id;
const [first, second, third] = ['seed-s1', 'seed-s2', 'seed-s3'];

beforeEach(() => {
  dbAtom.set(buildSeed('2026-11-03'));
  saved.length = 0;
});

describe('subtasks', () => {
  it('move the progress of their task when they are finished or reopened', () => {
    setSubtaskDone(ID, second, true);
    expect([status(1), task().progress, task().statusId]).toEqual(['done', 67, 'working']);
    updateSubtask(ID, third, { statusId: 'done' }, 'change subtask status');
    expect([task().subtasks[2].done, task().progress, task().statusId]).toEqual([true, 100, 'done']);
    setSubtaskDone(ID, first, false);
    expect([status(0), task().progress, task().statusId]).toEqual(['todo', 67, 'working']);
  });

  it('leave the progress alone otherwise, also when someone set it by hand', () => {
    updateTask(ID, { progress: 50 });
    updateSubtask(ID, second, { statusId: 'stuck' }, 'change subtask status');
    updateSubtask(ID, second, { dueDate: '2026-11-09' }, 'change subtask date');
    updateSubtask(ID, second, { title: 'Renamed' }, 'rename subtask');
    addSubtask(ID, 'One more');
    expect(task()).toMatchObject({ progress: 50, statusId: 'working' });
    expect(task().subtasks[1]).toEqual({ id: second, title: 'Renamed', done: false, statusId: 'stuck', dueDate: '2026-11-09' });
    expect(task().subtasks[3]).toMatchObject({ title: 'One more', ...subtaskDefaults() });
  });

  it('are saved without the rest of the task, so others can go on editing that', () => {
    updateSubtask(ID, second, { dueDate: '2026-11-09' }, 'change subtask date');
    expect(saved).toHaveLength(1);
    expect(saved[0].put).toEqual([{ c: 'tasks', patch: true, d: { id: ID, subtasks: task().subtasks, updatedAt: task().updatedAt } }]);
  });

  it('come back with undo, together with the progress they moved', () => {
    const before = structuredClone(task().subtasks);
    updateSubtask(ID, second, { dueDate: '2026-11-09' }, 'change subtask date');
    setSubtaskDone(ID, second, true);
    deleteSubtask(ID, second);
    expect(task().subtasks.map((s) => s.id)).toEqual([first, third]);
    undo();
    expect([status(1), task().subtasks[1].dueDate, task().progress]).toEqual(['done', '2026-11-09', 67]);
    undo();
    undo();
    expect(task().subtasks).toEqual(before);
    expect(task().progress).toBe(33);
  });

  it('stay as they are when the one to change was deleted meanwhile', () => {
    updateSubtask(ID, 'gone', { statusId: 'done' }, 'change subtask status');
    setSubtaskDone('no task', first, true);
    expect(saved).toEqual([]);
  });
});

describe('subtasks and the statuses in Settings', () => {
  const statuses = (change: (all: Label[]) => Label[]) => updateSettings({ ...db().settings, statuses: change(db().settings.statuses) });
  const progress = (t: Task) => t.subtasks.map((s) => s.done);

  it('go along when their status starts to count as done, and when it no longer does', () => {
    updateSubtask(ID, second, { statusId: 'stuck' }, 'change subtask status');
    statuses((all) => all.map((s) => (s.id === 'stuck' ? { ...s, name: 'Dropped', kind: 'done' } : s)));
    expect([progress(task()), status(1)]).toEqual([[true, true, false], 'stuck']);
    statuses((all) => all.map((s) => (s.id === 'stuck' ? { ...s, kind: 'active' } : s)));
    expect([progress(task()), status(1)]).toEqual([[true, false, false], 'stuck']);
  });

  it('keep their tick when their status is removed', () => {
    updateSubtask(ID, second, { statusId: 'stuck' }, 'change subtask status');
    updateSubtask(ID, first, { statusId: 'done' }, 'change subtask status');
    statuses((all) => [...all.filter((s) => s.id !== 'stuck' && s.id !== 'done'), { id: 'finished', name: 'Finished', color: 'good', kind: 'done' }]);
    expect([status(0), status(1)]).toEqual(['finished', 'todo']);
    expect(progress(task())).toEqual([true, false, false]);
  });
});
