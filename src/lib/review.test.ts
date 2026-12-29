import { describe, expect, it } from 'vitest';
import type { DB, Task } from '../types';
import { buildSeed, projectDefaults, subtaskDefaults, taskDefaults } from './logic';
import { IDLE_DAYS, KEEP_DAYS, toReview } from './review';
import { addDays } from './dates';

const TODAY = '2026-11-30';
const ago = (days: number) => addDays(TODAY, -days);
const at = (day: string) => `${day}T12:00:00.000Z`;
const LONG = { updatedAt: at(ago(100)) };

/** Ana is signed in as "me"; Ben is someone else with an account. */
function setup(tasks: Partial<Task>[], kept: DB['kept'] = {}): DB {
  const seed = buildSeed(TODAY);
  const settings = {
    ...seed.settings,
    people: [{ id: 'ana', name: 'Ana', color: 'blue', account: 'me' }, { id: 'ben', name: 'Ben', color: 'red', account: 'other' }],
  };
  const project = (id: string, status: 'active' | 'on_hold' | 'archived') => ({ ...projectDefaults(), id, name: id, status, createdAt: '', updatedAt: '' });
  return {
    ...seed,
    settings,
    projects: [project('web', 'active'), project('paused', 'on_hold'), project('old', 'archived')],
    tasks: tasks.map((t, i) => ({ ...taskDefaults(settings), id: `t${i}`, title: `T${i}`, projectId: 'web', groupId: 'g', createdAt: at(ago(200)), ...LONG, ...t })),
    kept,
  };
}
const titles = (db: DB, me = 'me') => toReview(db, me, TODAY).map((t) => t.title);

describe('the order of a review', () => {
  it('is the task untouched for longest first', () => {
    const db = setup([
      { title: 'a month', updatedAt: at(ago(30)) },
      { title: 'a year', updatedAt: at(ago(365)) },
      { title: 'two weeks', updatedAt: at(ago(14)) },
      { title: 'a season', updatedAt: at(ago(90)) },
    ]);
    expect(titles(db)).toEqual(['a year', 'a season', 'a month', 'two weeks']);
  });

  it('is the same for tasks that were changed together, wherever they are in the data', () => {
    const together = [{ id: 'c', title: 'newest', createdAt: at(ago(110)) }, { id: 'b', title: 'second' }, { id: 'a', title: 'first' }];
    expect(titles(setup(together))).toEqual(['first', 'second', 'newest']);
    expect(titles(setup([...together].reverse()))).toEqual(['first', 'second', 'newest']);
  });
});

describe('what a review leaves out', () => {
  const step = (dueDate: string, done = false) => ({ subtasks: [{ ...subtaskDefaults(), id: 's', title: 'S', dueDate, done }] });

  it.each<[string, Partial<Task>, boolean]>([
    ['nothing happened on for long', {}, true],
    ['touched just long enough ago', { updatedAt: at(ago(IDLE_DAYS)) }, true],
    ['touched lately', { updatedAt: at(ago(IDLE_DAYS - 1)) }, false],
    ['planned for today', { plannedFor: TODAY }, false],
    ['planned for later', { plannedFor: addDays(TODAY, 5) }, false],
    ['left from an earlier day’s plan', { plannedFor: ago(1) }, true],
    ['due today', { dueDate: TODAY }, false],
    ['due later', { dueDate: addDays(TODAY, 60) }, false],
    ['overdue', { dueDate: ago(1) }, true],
    ['with a subtask due later', step(addDays(TODAY, 3)), false],
    ['with a finished subtask that would be due later', step(addDays(TODAY, 3), true), true],
    ['stuck', { statusId: 'stuck' }, true],
    ['finished', { statusId: 'done' }, false],
  ])('a task %s', (_, task, shown) => {
    expect(titles(setup([task]))).toEqual(shown ? ['T0'] : []);
  });

  it.each([
    [0, false],
    [KEEP_DAYS - 1, false],
    [KEEP_DAYS, true],
  ])('a task you kept %i days ago: back is %s', (days, back) => {
    expect(titles(setup([{}, {}], { t0: ago(days) }))).toEqual(back ? ['T0', 'T1'] : ['T1']);
  });

  it('archived projects, but not those on hold', () => {
    expect(titles(setup([{ projectId: 'old' }, { projectId: 'paused' }]))).toEqual(['T1']);
  });

  it('tasks of others: you get your own and those of nobody', () => {
    const db = setup([{ title: 'mine', ownerId: 'ana' }, { title: 'Ben’s', ownerId: 'ben' }, { title: 'nobody’s' }, { title: 'of someone deleted', ownerId: 'gone' }]);
    expect(titles(db)).toEqual(['mine', 'nobody’s', 'of someone deleted']);
    // On your own computer nobody signs in, so there is only you.
    expect(titles(db, 'owner')).toHaveLength(4);
  });
});
