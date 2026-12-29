// What each step in a review does to the task and to the queue, and what is saved of it.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { addDays, todayKey } from '../lib/dates';
import { automationDefaults, buildSeed } from '../lib/logic';
import { toReview } from '../lib/review';
import { applyChanges } from '../lib/wire';
import type { Automation, Changes, DB, SessionInfo, Task } from '../types';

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

const { keepTask, sayReviewed } = await import('./review');
const { removeTasks, setTaskDone, updateTask } = await import('./tasks');
const { undo } = await import('./store');
const { dbAtom, sessionAtom, toastsAtom } = await import('../state');

const TODAY = todayKey();
const FIRST = 'seed-t2';
const session: SessionInfo = { accounts: true, user: { id: 'me', name: 'Ana', login: 'ana@example.com', role: 'member' }, setup: null, configError: null, maxFileBytes: null };
const db = () => dbAtom.get()!;
const task = () => db().tasks.find((t) => t.id === FIRST)!;
const queue = () => toReview(db(), 'me', TODAY).map((t) => t.id);

/** The usual first tasks, untouched for months: the second is the oldest, and Ben's as well as Ana's to do. */
function old(): DB {
  const seed = buildSeed(TODAY);
  const at = (days: number) => `${addDays(TODAY, -days)}T12:00:00.000Z`;
  const tasks = seed.tasks.map((t, i): Task => ({ ...t, dueDate: null, plannedFor: null, createdAt: at(200), updatedAt: at(t.id === FIRST ? 150 : 100 - i) }));
  return { ...seed, tasks, plans: {} };
}

beforeEach(() => {
  sessionAtom.set(session);
  dbAtom.set(old());
  toastsAtom.set([]);
  saved.length = 0;
});

describe('keeping a task', () => {
  it('stores only that you did, in your own space, and leaves the task alone', () => {
    const before = task();
    keepTask(FIRST);
    expect(saved).toEqual([{ put: [{ c: 'kept', d: { id: FIRST, keptOn: TODAY } }], del: [] }]);
    expect(task()).toBe(before);
    expect(queue()).not.toContain(FIRST);
  });

  it('tells nobody and sets off no automation, not even for someone else’s task', () => {
    const people = [{ id: 'ben', name: 'Ben', color: 'red', account: 'ben' }];
    const rule: Automation = { ...automationDefaults(), id: 'r', then: [{ do: 'add-tag', value: 'changed' }], createdAt: '', updatedAt: '' };
    dbAtom.set({ ...old(), settings: { ...old().settings, people }, tasks: old().tasks.map((t) => ({ ...t, ownerId: 'ben' })), automations: [rule] });
    keepTask(FIRST);
    expect(saved).toHaveLength(1);
    expect(saved[0].notify).toBeUndefined();
    expect(saved[0].put.map((p) => p.c)).toEqual(['kept']);
    expect([task().tags, db().inbox]).toEqual([[], []]);
  });
});

describe('a step in a review', () => {
  it.each<[string, () => unknown]>([
    ['keep for now', () => keepTask(FIRST)],
    ['plan for today', () => updateTask(FIRST, { plannedFor: TODAY })],
    ['set a due date', () => updateTask(FIRST, { dueDate: addDays(TODAY, 7) })],
    ['change the status', () => updateTask(FIRST, { statusId: 'stuck' })],
    ['mark as done', () => setTaskDone(FIRST, true)],
    ['delete', () => removeTasks([FIRST])],
  ])('"%s" brings the next task, and undo the same one back as it was', (_, step) => {
    const before = task();
    const [first, second, ...rest] = queue();
    expect(first).toBe(FIRST);
    step();
    expect(queue()).toEqual([second, ...rest]);
    undo();
    expect(queue()).toEqual([first, second, ...rest]);
    expect(task()).toEqual(before);
  });

  it('planning is only yours too: the task doesn’t change', () => {
    updateTask(FIRST, { plannedFor: TODAY });
    expect(saved[0].put).toEqual([{ c: 'plans', d: { id: FIRST, date: TODAY } }]);
  });
});

describe('the message about a step', () => {
  const messages = () => toastsAtom.get().map((t) => t.message);

  it('names the task, makes room for the next one, and takes back its own step', () => {
    const [first, second] = toReview(db(), 'me', TODAY);
    sayReviewed(first, 'is kept for now.', keepTask(first.id));
    expect(messages()).toEqual([`“${first.title}” is kept for now.`.replace(first.title, 'Drag a progress bar to set the percentag…')]);
    sayReviewed(second, 'is kept for now.', keepTask(second.id));
    expect(messages()).toHaveLength(1);
    toastsAtom.get()[0].action!.run();
    expect(queue()[0]).toBe(second.id);
    expect(db().kept).toEqual({ [first.id]: TODAY });
  });

  it('goes away when its step is undone another way', () => {
    sayReviewed(task(), 'is kept for now.', keepTask(FIRST));
    undo();
    expect(messages()).toEqual(['Undone: keep task.']);
  });

  it('isn’t there when nothing changed', () => {
    sayReviewed(task(), 'is now Not started.', updateTask(FIRST, { statusId: task().statusId }));
    expect(messages()).toEqual([]);
    expect(queue()[0]).toBe(FIRST);
  });
});
