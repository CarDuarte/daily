import { describe, expect, it } from 'vitest';
import type { DB, Task, Update } from '../types';
import { matcher, readFilter } from './filter';
import { finishedPerWeek, linksIn, needsAttention, planned, suggestForToday } from './insights';
import { buildSeed, projectDefaults, subtaskDefaults, taskDefaults } from './logic';
import { buildReport, rangeOf, toHtml, toMarkdown } from './report';
import { toReview } from './review';

const TODAY = '2026-11-03'; // a Tuesday
const seed = buildSeed(TODAY);
const at = (day: string) => `${day}T12:00:00.000Z`;

function setup(tasks: Partial<Task>[]): DB {
  const settings = {
    ...seed.settings,
    people: [{ id: 'ana', name: 'Ana', color: 'blue', account: 'me' }, { id: 'ben', name: 'Ben', color: 'red', account: 'other' }],
  };
  const project = (id: string, order: number, status: 'active' | 'archived' = 'active') => ({ ...projectDefaults(), id, name: id.toUpperCase(), status, order, createdAt: '', updatedAt: '' });
  return {
    ...seed,
    settings,
    projects: [project('web', 0), project('net', 1), project('old', 2, 'archived')],
    tasks: tasks.map((t, i) => ({
      ...taskDefaults(settings), id: `t${i}`, title: `T${i}`, projectId: 'web', groupId: 'g', order: i, createdAt: at('2026-10-01'), updatedAt: at('2026-11-02'), ...t,
    })),
    activities: [],
  };
}
const done = (completed: string, extra: Partial<Task> = {}): Partial<Task> => ({ statusId: 'done', progress: 100, completedAt: at(completed), ...extra });

describe('suggestions for today', () => {
  it('put what is urgent first and say why', () => {
    const db = setup([
      { title: 'someday' },
      { title: 'soon', dueDate: '2026-11-05' },
      { title: 'critical', priorityId: 'critical' },
      { title: 'both', dueDate: '2026-11-04', priorityId: 'high' },
      { title: 'forgotten', statusId: 'working', updatedAt: at('2026-10-14') },
    ]);
    expect(suggestForToday(db, 'me', TODAY).map((s) => [s.task.title, ...s.reasons])).toEqual([
      ['both', 'Due tomorrow', 'High priority'],
      ['soon', 'Due Nov 5'],
      ['critical', 'Critical priority'],
      ['forgotten', 'Started, but untouched for 20 days'],
    ]);
  });

  it('leave out what is planned, done, archived, listed as due, or someone else’s', () => {
    const urgent = { priorityId: 'critical' };
    const db = setup([
      { ...urgent, plannedFor: '2026-11-04' }, { ...urgent, statusId: 'done' }, { ...urgent, projectId: 'old' }, { ...urgent, dueDate: TODAY }, { ...urgent, ownerId: 'ben' },
      { ...urgent, ownerId: 'ana', title: 'mine' },
    ]);
    expect(suggestForToday(db, 'me', TODAY).map((s) => s.task.title)).toEqual(['mine']);
  });
});

describe('a plan', () => {
  it('leaves out what is still open in an archived project, and keeps what was finished there', () => {
    const db = setup([{ plannedFor: TODAY }, { plannedFor: '2026-10-30', projectId: 'old' }, done('2026-10-30', { plannedFor: '2026-10-30', projectId: 'old' }), {}]);
    expect(db.tasks.filter(planned(db)).map((t) => t.id)).toEqual(['t0', 't2']);
  });
});

describe('what needs attention', () => {
  it('counts the same tasks its link shows', () => {
    const db = setup([
      { dueDate: '2026-11-01' }, { statusId: 'stuck' }, { statusId: 'working', updatedAt: at('2026-10-01') }, { statusId: 'working' },
      { priorityId: 'high' }, { priorityId: 'high', ownerId: 'ana' }, { priorityId: 'critical', ownerId: 'someone deleted' }, { priorityId: 'high', statusId: 'done' },
    ]);
    const found = needsAttention(db, 'me', TODAY);
    expect(found.map((a) => [a.key, a.count])).toEqual([['overdue', 1], ['stuck', 1], ['forgotten', 1], ['unowned', 2], ['review', 1]]);
    const open = db.tasks.filter((t) => t.statusId !== 'done');
    for (const { page, query, count } of found) {
      expect(page === 'review' ? toReview(db, 'me', TODAY) : open.filter(matcher(readFilter(query), db, TODAY))).toHaveLength(count);
    }
    expect(needsAttention(setup([{}]), 'me', TODAY)).toEqual([]);
  });

  it('counts what is up for review for you, not for others', () => {
    const old = { updatedAt: at('2026-10-01') };
    const review = (tasks: Partial<Task>[]) => needsAttention(setup(tasks), 'me', TODAY).find((a) => a.key === 'review')?.text;
    expect(review([old, { ...old, ownerId: 'ana' }, { ...old, ownerId: 'ben' }])).toBe('2 tasks for you to review: untouched for 14 days or more');
    expect(review([old])).toBe('1 task for you to review: untouched for 14 days or more');
    expect(review([{ ...old, ownerId: 'ben' }])).toBeUndefined();
  });

  it('says when it is a subtask that is overdue', () => {
    const late = { subtasks: [{ ...subtaskDefaults(), id: 's', title: 'S', dueDate: '2026-11-01' }] };
    const overdue = (...tasks: Partial<Task>[]) => {
      const db = setup(tasks);
      const [first] = needsAttention(db, 'me', TODAY);
      expect(db.tasks.filter(matcher(readFilter(first.query), db, TODAY))).toHaveLength(first.count);
      return first.text;
    };
    expect(overdue(late)).toBe('1 task has an overdue subtask');
    expect(overdue(late, late)).toBe('2 tasks have overdue subtasks');
    expect(overdue({ dueDate: '2026-11-01' }, late)).toBe('2 tasks are overdue or have an overdue subtask');
    expect(overdue({ ...late, dueDate: '2026-11-02' })).toBe('1 task is overdue');
    expect(needsAttention(setup([{ ...late, projectId: 'old' }]), 'me', TODAY)).toEqual([]);
  });

  it('counts finished tasks per week', () => {
    const weeks = finishedPerWeek(setup([done('2026-11-02'), done('2026-10-27'), done('2026-10-28'), done('2025-01-01')]), TODAY, 3);
    expect(weeks).toEqual([{ start: '2026-10-19', count: 0 }, { start: '2026-10-26', count: 2 }, { start: '2026-11-02', count: 1 }]);
  });

  it('finds links in notes', () => {
    expect(linksIn('See https://a.example/x?y=1, (http://b.example) and https://a.example/x?y=1.')).toEqual(['https://a.example/x?y=1', 'http://b.example']);
    expect(linksIn('nothing here')).toEqual([]);
  });
});

describe('reports', () => {
  const db: DB = {
    ...setup([
      done('2026-11-02', { title: 'Fixed *it*', ownerId: 'ana' }), done('2026-10-30', { title: 'Last week' }), { title: 'Going on', statusId: 'working', progress: 40, projectId: 'net' },
      { title: 'Late', dueDate: '2026-11-01' }, { title: 'Far away', dueDate: '2027-01-01' },
    ]),
    activities: [{ id: 'a', date: '2026-11-02', startTime: null, minutes: 90, title: 'x', projectId: 'net', taskId: null, notes: '', createdAt: '', updatedAt: '' }],
    dayNotes: { '2026-11-02': 'Good <day>', '2026-10-01': 'Before' },
  };
  const week = rangeOf('week', 0, TODAY, 1);

  it('know their period', () => {
    expect(week).toEqual({ from: '2026-11-02', to: '2026-11-08', title: 'Nov 2 – Nov 8' });
    expect(rangeOf('month', 1, TODAY, 1)).toMatchObject({ from: '2026-10-01', to: '2026-10-31' });
    expect(rangeOf('month', 11, TODAY, 1)).toMatchObject({ from: '2025-12-01', to: '2025-12-31' });
  });

  it('list what was done, what is going on and what is due, as Markdown', () => {
    expect(toMarkdown(buildReport(db, { range: week, by: 'project', today: TODAY, notes: true }))).toBe(`# Nov 2 – Nov 8

## Done (1)

**WEB**

- Fixed \\*it\\* (Ana)

## In progress (1)

**NET**

- Going on (Working on it, 40%)

## Due next (1)

**WEB**

- Late (overdue since Nov 1)

## My time: 1h 30m

- NET (1h 30m)

## My notes

- Good <day> (Mon, Nov 2)
`);
  });

  it('group by person, filter, and look back', () => {
    const byOwner = buildReport(db, { range: week, by: 'owner', today: TODAY });
    expect(byOwner.sections[0].groups).toEqual([{ name: 'Ana', items: [{ id: 't0', title: 'Fixed *it*', detail: 'WEB' }] }]);
    const lastWeek = buildReport(db, { range: rangeOf('week', 1, TODAY, 1), by: 'project', today: TODAY });
    expect(lastWeek.sections.map((s) => [s.key, s.count])).toEqual([['done', 1]]);
    expect(buildReport(db, { range: week, by: 'project', today: TODAY, ownerId: 'ben' }).sections[0].count).toBe(0);
  });

  it('keep what was done in a project that was archived since, but not what is still open there', () => {
    const old = { projectId: 'old' };
    const archived: DB = {
      ...setup([done('2026-11-02', old), { ...old, statusId: 'working' }, { ...old, dueDate: '2026-11-04' }, { ...old, title: 'Asked around' }]),
      updates: [{ id: 'u', taskId: 't3', projectId: 'old', by: null, text: 'Nobody uses it', createdAt: at('2026-11-02'), updatedAt: at('2026-11-02') }],
    };
    const { sections } = buildReport(archived, { range: week, by: 'project', today: TODAY });
    expect(sections.map((s) => [s.key, s.groups.flatMap((g) => g.items.map((i) => i.title))])).toEqual([['done', ['T0']], ['active', []], ['updated', ['Asked around']], ['next', []]]);
  });

  it('list the updates of their period under the tasks, once each and in the order they were written', () => {
    const update = (taskId: string, day: string, text: string, by: string | null = null): Update => ({ id: `${taskId} ${day}`, taskId, projectId: taskId === 't2' ? 'net' : 'web', by, text, createdAt: at(day), updatedAt: at(day) });
    const written: DB = {
      ...db,
      updates: [
        update('t0', '2026-11-02', 'It *works*\nnow', 'other'), update('t2', '2026-11-03', 'Second', 'me'), update('t2', '2026-11-02', 'First', 'gone'),
        update('t2', '2026-10-28', 'Last week'), update('t3', '2026-11-03', 'Asked for <more> time', 'eva'), update('t4', '2026-10-01', 'Long ago'),
      ],
    };
    const accounts = [{ id: 'eva', name: 'Eva' }];
    const report = buildReport(written, { range: week, by: 'project', today: TODAY, accounts });
    expect(report.sections.map((s) => [s.key, s.count])).toEqual([['done', 1], ['active', 1], ['updated', 1], ['next', 1], ['time', 1]]);
    expect(toMarkdown(report)).toContain(`- Fixed \\*it\\* (Ana)
  - Ben, Nov 2: It \\*works\\* now

## In progress (1)

**NET**

- Going on (Working on it, 40%)
  - Nov 2: First
  - Ana, Nov 3: Second

## Also worked on (1)

**WEB**

- Late
  - Eva, Nov 3: Asked for <more> time

## Due next (1)

**WEB**

- Late (overdue since Nov 1)
`);
    expect(toHtml(report)).toContain('Ben, Nov 2:</span> It *works*<br>now</li>');
    expect(toHtml(report)).toContain('<li>Late<ul><li><span style="color:#666">Eva, Nov 3:</span> Asked for &lt;more&gt; time</li></ul></li>');
    // How things stood back then isn't known, but what was written is.
    const lastWeek = buildReport(written, { range: rangeOf('week', 1, TODAY, 1), by: 'owner', today: TODAY });
    expect(lastWeek.sections.map((s) => [s.key, ...s.groups.flatMap((g) => g.items.map((i) => [i.title, i.updates?.map((u) => u.text)]))])).toEqual([['done', ['Last week', undefined]], ['updated', ['Going on', ['Last week']]]]);
    // Only this person's tasks, whoever wrote on them.
    expect(buildReport(written, { range: week, by: 'project', today: TODAY, ownerId: 'ana' }).sections.flatMap((s) => s.groups.flatMap((g) => g.items.flatMap((i) => i.updates ?? []))).map((u) => u.detail)).toEqual(['Ben, Nov 2']);
  });

  it('escape text for pasting as HTML', () => {
    expect(toHtml(buildReport(db, { range: week, by: 'project', today: TODAY, notes: true }))).toContain('Good &lt;day&gt;');
  });
});
