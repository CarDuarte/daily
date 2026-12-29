import type { DB, Project, Task, Update } from '../types';
import { plain, textOf, wordsOf } from './filter';
import { isDone } from './logic';
import { updatesOn } from './updates';

export interface Found {
  /** When the words aren't in the title, `excerpt` shows where they are; `part` is the update or subtask, if it is one. */
  tasks: { task: Task; excerpt: string | null; part: string | null }[];
  projects: Project[];
  /** How many tasks match in all. */
  total: number;
}

/** Finds tasks and projects that contain every word. Open tasks and matches in the title come first. */
export function search(db: DB, query: string, limit = 8): Found {
  const words = wordsOf(query);
  if (!words.length) return { tasks: [], projects: [], total: 0 };
  const all = (text: string) => words.every((word) => text.includes(word));
  const updates = updatesOn(db.updates);
  const scored = db.tasks
    .filter((task) => all(textOf(task, updates(task))))
    .map((task) => {
      const title = plain(task.title);
      const score = (title.startsWith(words[0]) ? 8 : 0) + (all(title) ? 4 : 0) + (all(plain(task.tags.join(' '))) ? 2 : 0) + (isDone(db.settings, task) ? 0 : 5);
      return { task, score };
    })
    .sort((a, b) => b.score - a.score || b.task.updatedAt.localeCompare(a.task.updatedAt));
  return {
    total: scored.length,
    tasks: scored.slice(0, limit).map(({ task }) => ({ task, ...(all(plain(task.title)) ? NOWHERE_ELSE : placeOf(task, updates(task), words)) })),
    projects: db.projects.filter((p) => all(plain(`${p.name} ${p.description}`))).slice(0, 4),
  };
}

const AROUND = 34;
const NOWHERE_ELSE = { excerpt: null, part: null };

/** A few words around the first match outside the title. */
function placeOf(task: Task, updates: Update[], words: string[]): { excerpt: string | null; part: string | null } {
  const missing = words.find((word) => !plain(task.title).includes(word))!;
  const tag = task.tags.find((t) => plain(`#${t}`).includes(missing));
  if (tag) return { excerpt: `#${tag}`, part: null };
  const places = [[task.notes], ...updates.map((u) => [u.text, u.id]), ...task.files.map((f) => [f.name]), ...task.subtasks.map((s) => [s.title, s.id])];
  for (const [text, part = null] of places) {
    const line = text.replace(/\s+/g, ' ');
    // Accents may take extra characters in the plain text; close enough for an excerpt.
    const at = plain(line).indexOf(missing);
    if (at < 0) continue;
    const from = Math.max(0, at - AROUND);
    const to = Math.min(line.length, at + missing.length + AROUND);
    return { excerpt: `${from ? '…' : ''}${line.slice(from, to).trim()}${to < line.length ? '…' : ''}`, part };
  }
  return NOWHERE_ELSE;
}
