// Lists of tasks by their tags.

import type { Task } from '../types';

/** The tags on these tasks, the one on most of them first. */
export function tagsByUse(tasks: Task[]): string[] {
  const uses = new Map<string, number>();
  for (const tag of tasks.flatMap((t) => t.tags)) uses.set(tag, (uses.get(tag) ?? 0) + 1);
  return [...uses].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).map(([tag]) => tag);
}

/**
 * The tasks under each of their tags, and last, under null, those without any. A task with several
 * tags is under each of them, so a tag has everything that belongs to it, as many as its filter shows.
 * `order` lists the tags that go first; others follow by use.
 */
export function underTags(tasks: Task[], order: string[] = []): { tag: string | null; tasks: Task[] }[] {
  const tags = [...new Set([...order, ...tagsByUse(tasks)])];
  return [
    ...tags.map((tag) => ({ tag, tasks: tasks.filter((t) => t.tags.includes(tag)) })),
    { tag: null, tasks: tasks.filter((t) => !t.tags.length) },
  ].filter((s) => s.tasks.length);
}
