import { describe, expect, it } from 'vitest';
import type { Task } from '../types';
import { matcher, readFilter } from './filter';
import { buildSeed, taskDefaults } from './logic';
import { tasksBetween } from './selection';
import { tagsByUse, underTags } from './tags';

const { settings } = buildSeed('2026-11-03');
const task = (id: string, ...tags: string[]): Task => ({ ...taskDefaults(settings), id, title: id, projectId: 'p', groupId: 'g', createdAt: '', updatedAt: '', tags });
const tasks = [task('a', 'web', 'network'), task('b', 'network'), task('c'), task('d', 'vpn', 'network', 'web'), task('e', 'audit')];
const show = (list: Task[], order?: string[]) => underTags(list, order).map((s) => [s.tag, s.tasks.map((t) => t.id).join('')]);

describe('tasks by tag', () => {
  it('go under each of their tags, the most used first and those without any last', () => {
    expect(show(tasks)).toEqual([['network', 'abd'], ['web', 'ad'], ['audit', 'e'], ['vpn', 'd'], [null, 'c']]);
    expect(show([])).toEqual([]);
  });

  it('are as many under a tag as its filter shows', () => {
    for (const { tag, tasks: tagged } of underTags(tasks)) {
      const query = new URLSearchParams({ tag: tag ?? 'none' }).toString();
      expect(tasks.filter(matcher(readFilter(query), { settings, updates: [] }))).toEqual(tagged);
    }
  });

  it('are there once when a tag was stored twice', () => {
    expect(show([task('a', 'web', 'web')])).toEqual([['web', 'a']]);
  });

  it('keep the order from before when tasks are finished, with new tags after it', () => {
    const before = tagsByUse(tasks);
    const later = [...tasks.filter((t) => !['a', 'b'].includes(t.id)), task('f', 'new'), task('g', 'new')];
    expect(show(later).map(([tag]) => tag)).toEqual(['new', 'audit', 'network', 'vpn', 'web', null]);
    expect(show(later, before).map(([tag]) => tag)).toEqual(['network', 'web', 'audit', 'vpn', 'new', null]);
  });
});

describe('Shift+click in a list that has tasks more than once', () => {
  const rows = underTags(tasks).flatMap((s) => s.tasks.map((t) => ({ id: t.id, section: String(s.tag) }))); // abd ad e d c
  const between = (from: [string, string] | null, to: [string, string]) =>
    tasksBetween(rows, from && { section: from[0], id: from[1] }, { section: to[0], id: to[1] }).join('');

  it('goes by the rows you clicked, not by the first place of those tasks', () => {
    expect(between(['web', 'a'], ['web', 'd'])).toBe('ad'); // Not b, which is between them under "network".
    expect(between(['web', 'd'], ['audit', 'e'])).toBe('de');
  });

  it('works upwards, and takes each task once', () => {
    expect(between(['audit', 'e'], ['network', 'b'])).toBe('bdae');
  });

  it('is only the task itself when there is nothing to start from', () => {
    expect(between(null, ['web', 'd'])).toBe('d');
    expect(between(['a section that was closed', 'a'], ['web', 'd'])).toBe('d');
  });

  it('works without sections, where each task is there once', () => {
    expect(tasksBetween(tasks, { id: 'b' }, { id: 'd' })).toEqual(['b', 'c', 'd']);
  });
});
