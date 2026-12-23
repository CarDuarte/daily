import { describe, expect, it } from 'vitest';
import type { RawCollections, Subtask, Task } from '../types';
import { buildSeed, subtaskDefaults, taskDefaults } from './logic';
import { countWork, dueDatesOf, dueSubtasks, subtaskStatus, withStatus } from './subtasks';
import { fromServer, toCollections } from './wire';

const seed = buildSeed('2026-11-03');
const settings = { ...seed.settings, statuses: [...seed.settings.statuses, { id: 'cancelled', name: 'Cancelled', color: 'gray', kind: 'done' as const }] };
const step = (extra: Partial<Subtask> = {}): Subtask => ({ ...subtaskDefaults(), id: 's', title: 'S', ...extra });
const task = (extra: Partial<Task>): Task => ({ ...seed.tasks[0], ...taskDefaults(settings), ...extra });
const show = (extra: Partial<Subtask>) => subtaskStatus(settings, step(extra)).id;

describe('the status of a subtask', () => {
  it('fits subtasks from before they had one', () => {
    const stored = JSON.parse(JSON.stringify(toCollections(seed))) as RawCollections;
    stored.tasks!.find((t) => t.id === 'seed-t3')!.subtasks = [{ id: 'a', title: 'A', done: true }, { id: 'b', title: 'B', done: false }];
    const { subtasks } = fromServer(stored)!.tasks.find((t) => t.id === 'seed-t3')!;
    expect(subtasks).toEqual([
      { id: 'a', title: 'A', done: true, statusId: null, dueDate: null },
      { id: 'b', title: 'B', done: false, statusId: null, dueDate: null },
    ]);
    expect(subtasks.map((s) => subtaskStatus(settings, s).id)).toEqual(['done', 'todo']);
  });

  it('is the one someone chose', () => {
    expect(show({ statusId: 'stuck' })).toBe('stuck');
    expect(show({ statusId: 'cancelled', done: true })).toBe('cancelled');
    expect(withStatus(settings, step(), 'cancelled')).toEqual(step({ statusId: 'cancelled', done: true }));
    expect(withStatus(settings, step({ statusId: 'done', done: true }), 'working')).toEqual(step({ statusId: 'working', done: false }));
  });

  it('gives way to a tick from an older version, which leaves the status as it was', () => {
    expect(show({ statusId: 'working', done: true })).toBe('done');
    expect(show({ statusId: 'done', done: false })).toBe('todo');
  });

  it('falls back when the chosen one was removed', () => {
    expect([show({ statusId: 'gone' }), show({ statusId: 'gone', done: true })]).toEqual(['todo', 'done']);
  });
});

describe('the dates of subtasks', () => {
  const mixed = [step({ id: 'a', dueDate: '2026-11-05' }), step({ id: 'b', dueDate: '2026-11-01', done: true }), step({ id: 'c' })];

  it('count as long as the subtask and its task are open', () => {
    const tasks = [task({ id: 'open', subtasks: mixed }), task({ id: 'done', statusId: 'done', subtasks: mixed })];
    expect(dueSubtasks(tasks, settings).map((d) => [d.task.id, d.subtask.id, d.dueDate])).toEqual([['open', 'a', '2026-11-05']]);
    expect(dueDatesOf(task({ dueDate: '2026-11-09', subtasks: mixed }))).toEqual(['2026-11-09', '2026-11-05']);
    expect(dueDatesOf(task({}))).toEqual([]);
  });

  it('are counted in words', () => {
    expect([countWork(1, 0), countWork(0, 1), countWork(2, 3)]).toEqual(['1 task', '1 subtask', '2 tasks and 3 subtasks']);
  });
});
