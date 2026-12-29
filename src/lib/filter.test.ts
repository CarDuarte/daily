import { describe, expect, it } from 'vitest';
import type { DB, Task, Update } from '../types';
import { comparator, isFiltering, matcher, readFilter, readSort, setParam, writeFilter } from './filter';
import { buildSeed, subtaskDefaults, taskDefaults } from './logic';
import { search } from './search';

const TODAY = '2026-11-03';
const seed = buildSeed(TODAY);
const settings = { ...seed.settings, people: [{ id: 'ana', name: 'Ana', color: 'blue' }, { id: 'ben', name: 'Ben', color: 'red' }] };
const task = (id: string, extra: Partial<Task> = {}): Task => ({
  ...taskDefaults(settings), id, title: id, projectId: 'p', groupId: 'g', createdAt: '2026-11-01T12:00:00.000Z', updatedAt: '2026-11-01T12:00:00.000Z', ...extra,
});
const tasks = [
  task('stuck', { statusId: 'stuck', ownerId: 'ana', tags: ['network', 'vpn'], priorityId: 'high', dueDate: '2026-11-01', notes: 'Waiting for the Conexión team' }),
  task('open', { ownerId: 'ben', tags: ['design'], dueDate: '2026-11-08', updatedAt: '2026-10-01T12:00:00.000Z' }),
  task('nobody', { ownerId: 'deleted person', priorityId: 'low' }),
  task('done', { statusId: 'done', ownerId: 'ana', dueDate: '2026-11-01', updatedAt: '2026-10-01T12:00:00.000Z' }),
];
const show = (query: string) => tasks.filter(matcher(readFilter(query), { settings, updates: [] }, TODAY)).map((t) => t.id);

describe('filters', () => {
  it.each([
    ['', ['stuck', 'open', 'nobody', 'done']],
    ['status=stuck', ['stuck']],
    ['owner=ana', ['stuck', 'done']],
    ['owner=ana&owner=ben', ['stuck', 'open', 'done']],
    ['owner=none', ['nobody']],
    ['owner=ana&status=done', ['done']],
    ['tag=vpn&tag=design', ['stuck', 'open']],
    ['tag=none', ['nobody', 'done']],
    ['priority=none', ['open', 'done']],
    ['due=overdue', ['stuck']],
    ['due=week', ['open']],
    ['due=none', ['nobody']],
    ['idle=14', ['open']],
    ['q=conexion+waiting', ['stuck']],
    ['q=%23vpn', ['stuck']],
    ['q=missing', []],
  ])('"%s" shows %j', (query, expected) => {
    expect(show(query)).toEqual(expected);
  });

  it('go by the dates of subtasks too, except those that are done', () => {
    const step = (id: string, dueDate: string, done = false) => ({ ...subtaskDefaults(), id, title: id, dueDate, done });
    const some = [
      task('late step', { dueDate: '2026-11-30', subtasks: [step('a', '2026-11-02'), step('b', '2026-11-06')] }),
      task('step today', { subtasks: [step('a', TODAY)] }),
      task('step done', { subtasks: [step('a', '2026-11-02', true)] }),
      task('done', { statusId: 'done', subtasks: [step('a', '2026-11-02')] }),
    ];
    const shown = (due: string) => some.filter(matcher(readFilter(`due=${due}`), { settings, updates: [] }, TODAY)).map((t) => t.id);
    expect(shown('overdue')).toEqual(['late step']);
    expect(shown('today')).toEqual(['step today']);
    expect(shown('week')).toEqual(['late step', 'step today']);
    expect(shown('none')).toEqual(['step today', 'step done', 'done']);
  });

  it('survive the way into the address and back, next to other settings', () => {
    const query = 'sort=-dueDate&q=two+words&owner=ana&tag=a%26b&due=week';
    const filter = readFilter(query);
    expect(filter.picked.tag).toEqual(['a&b']);
    expect(new URLSearchParams(writeFilter(query, filter)).toString().split('&').sort()).toEqual(query.split('&').sort());
    expect(writeFilter('sort=title&owner=ana', { ...readFilter('') })).toBe('sort=title');
    expect(isFiltering(readFilter('sort=title'))).toBe(false);
    expect(setParam('a=1&sort=title', 'sort', null)).toBe('a=1');
  });

  it('sort by a column, leaving tasks without a value at the end', () => {
    const by = (sort: string) => [...tasks].sort(comparator(readSort(`sort=${sort}`)!, settings)).map((t) => t.id);
    expect(by('dueDate').slice(0, 3)).toEqual(['stuck', 'done', 'open']);
    expect(by('-dueDate')).toEqual(['open', 'stuck', 'done', 'nobody']);
    expect(by('priority')[0]).toBe('stuck');
    expect(by('title')).toEqual(['done', 'nobody', 'open', 'stuck']);
    expect(readSort('sort=nonsense')).toBeNull();
  });
});

describe('search', () => {
  const db: DB = { ...seed, settings, tasks: [...tasks, task('t5', { title: 'Vpn for guests', statusId: 'done' })] };

  it('looks in titles, tags, notes and subtasks, best matches first', () => {
    expect(search(db, 'vpn').tasks.map((f) => [f.task.id, f.excerpt])).toEqual([['t5', null], ['stuck', '#vpn']]);
    expect(search(db, 'conexion TEAM').tasks[0].excerpt).toBe('Waiting for the Conexión team');
    expect(search(db, 'getting').projects.map((p) => p.id)).toEqual(['seed-tour']);
    expect(search(db, '  ').total).toBe(0);
  });

  it('looks in updates too, and the filter for a text finds the same tasks', () => {
    const update = (id: string, taskId: string, text: string, projectId = 'p'): Update => ({ id, taskId, projectId, by: null, text, createdAt: `2026-11-0${id}T10:00:00.000Z`, updatedAt: '' });
    const written = { ...db, updates: [update('1', 'open', 'The invoice is on its way'), update('2', 'open', 'Got the INVOICE,\nnumber 77'), update('3', 'nobody', 'invoice', 'another project')] };
    const { tasks: found, total } = search(written, 'invóice number');
    expect([total, found]).toEqual([1, [{ task: tasks[1], excerpt: 'Got the INVOICE, number 77', part: '2' }]]);
    expect(written.tasks.filter(matcher(readFilter('q=invoice+way'), written, TODAY)).map((t) => t.id)).toEqual(['open']);
    expect(search(db, 'invoice').total).toBe(0);
    const withStep = { ...db, tasks: [task('steps', { subtasks: [{ ...subtaskDefaults(), id: 's7', title: 'Pay the invoice' }] })] };
    expect(search(withStep, 'invoice').tasks[0]).toMatchObject({ excerpt: 'Pay the invoice', part: 's7' });
  });
});
