// Changes the server hasn't confirmed yet. They are kept in localStorage, written the moment
// you make them, so closing the tab or losing the connection doesn't lose them. All tabs share
// the same outbox and whichever is open delivers it (see sync.ts, which lets one at a time in).

import type { Changes } from '../types';

export interface Entry {
  key: string;
  changes: Changes;
}

let prefix = 'daily.outbox.';
/** Holds entries that don't fit in localStorage, or when the browser blocks it. */
const memory = new Map<string, Changes>();
let lastTime = 0;
let count = 0;

/** Each person has their own outbox, so nothing is delivered into someone else's account. */
export function open(userId: string) {
  prefix = `daily.outbox.${userId}.`;
  memory.clear();
  lastTime = 0;
}

/** Keys sort in the order the changes were made, also across tabs and clock corrections. */
function nextKey(): string {
  if (!lastTime) lastTime = Math.max(0, ...keys().map((key) => Number(key.slice(prefix.length).split('-')[0]) || 0));
  const time = Math.max(Date.now(), lastTime);
  count = time === lastTime ? count + 1 : 0;
  lastTime = time;
  const unique = Math.random().toString(36).slice(2, 8);
  return `${prefix}${String(time).padStart(14, '0')}-${String(count).padStart(5, '0')}-${unique}`;
}

function keys(): string[] {
  try {
    return Object.keys(localStorage).filter((key) => key.startsWith(prefix));
  } catch {
    return [];
  }
}

export function add(changes: Changes) {
  const key = nextKey();
  try {
    localStorage.setItem(key, JSON.stringify(changes));
  } catch {
    memory.set(key, changes);
  }
}

/** Every waiting entry, oldest first. */
export function list(): Entry[] {
  const entries: Entry[] = [...memory].map(([key, changes]) => ({ key, changes }));
  for (const key of keys()) {
    try {
      entries.push({ key, changes: JSON.parse(localStorage.getItem(key) ?? '') as Changes });
    } catch {
      // Delivered by another tab a moment ago.
    }
  }
  return entries.sort((a, b) => (a.key < b.key ? -1 : 1));
}

export const size = () => memory.size + keys().length;

/** True when some changes would be lost by closing this tab now. */
export const hasUnstored = () => memory.size > 0;

export function remove(entries: Entry[]) {
  for (const { key } of entries) {
    memory.delete(key);
    try {
      localStorage.removeItem(key);
    } catch {
      // Then it was never stored there either.
    }
  }
}

export const clear = () => remove(list());

/** Combines entries into one; for each record the latest change is what counts. */
export function merge(entries: Entry[]): Changes {
  const latest = new Map<string, { put: Changes['put'][number] } | { del: Changes['del'][number] }>();
  for (const { changes } of entries) {
    // Within one entry deletions come first, the same as on the server.
    for (const del of changes.del) latest.set(`${del.c}/${del.id}`, { del });
    for (const put of changes.put) latest.set(`${put.c}/${put.d.id}`, { put });
  }
  const merged: Changes = { put: [], del: [], notify: entries.flatMap((e) => e.changes.notify ?? []) };
  for (const change of latest.values()) {
    if ('put' in change) merged.put.push(change.put);
    else merged.del.push(change.del);
  }
  return merged;
}

/** Shrinks a long outbox after a failed delivery, when many entries hold versions of the same task. */
export function compact(entries: Entry[]) {
  if (entries.length < 2) return;
  const last = entries[entries.length - 1];
  try {
    localStorage.setItem(last.key, JSON.stringify(merge(entries)));
  } catch {
    return; // No room for it; the separate entries are still complete.
  }
  memory.delete(last.key);
  remove(entries.slice(0, -1));
}
