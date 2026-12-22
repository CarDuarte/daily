// What a new day brings: date-based automations and a reminder of what is due. The app does this
// when it is opened, and the server's daily job for people who have it closed. "npm run build"
// bundles this file into server/generated for Vercel, so nothing here may use the browser.

import type { Changes, DB, Notice, RawCollections } from '../types';
import { type Context, type Message, runOnChanges, runOnDates } from './automations';
import { addDays, toKey } from './dates';
import { deliver } from './effects';
import { newId, stableId } from './ids';
import { isDone } from './logic';
import { isMine, personOf } from './people';
import { applyChanges, fromServer, recordOf, splitPersonal } from './wire';

/** Everything the day changes for one person, or null when there is nothing (left) to do. */
export function newDay(db: DB, context: Context): Changes | null {
  const dated = runOnDates(db, context);
  let changes: Changes = { put: [], del: [] };
  const messages: Message[] = [];
  if (dated) {
    // What a date changes can set off other automations, just like a change made by hand.
    const followed = runOnChanges(db, dated.changes, context);
    changes = followed.changes;
    messages.push(...dated.messages, ...followed.messages);
  }
  changes = deliver(changes, messages, context);
  const reminder = dueReminder(applyChanges(db, changes), context);
  if (reminder) changes.put.push({ c: 'inbox', d: reminder });
  return changes.put.length || changes.notify?.length ? changes : null;
}

/** One notification a day about your tasks that are due, or that became overdue since yesterday. */
export function dueReminder(db: DB, { me, today, now, accounts }: Context): Notice | null {
  const id = stableId('due', today);
  if (db.inbox.some((n) => n.id === id) || (accounts && !personOf(db.settings, me))) return null;
  const archived = new Set(db.projects.filter((p) => p.status === 'archived').map((p) => p.id));
  const yesterday = addDays(today, -1);
  const mine = db.tasks.filter((t) => t.dueDate && !isDone(db.settings, t) && !archived.has(t.projectId) && isMine(db.settings, t, me));
  const due = mine.filter((t) => t.dueDate === today);
  const late = mine.filter((t) => t.dueDate === yesterday);
  const all = [...due, ...late];
  if (!all.length) return null;
  const count = (n: number, one: string, many: string) => (n === 0 ? [] : [n === 1 ? `1 task ${one}` : `${n} tasks ${many}`]);
  const text =
    all.length === 1
      ? `“${all[0].title}” ${due.length ? 'is due today' : 'was due yesterday'}`
      : [...count(due.length, 'is due today', 'are due today'), ...count(late.length, 'was due yesterday', 'were due yesterday')].join(', ');
  const taskId = all.length === 1 ? all[0].id : null;
  return { id, kind: 'due', text, at: now, taskId, projectId: null, from: null, read: false };
}

/** The same from and to stored records, for the server. */
export function morningChanges(collections: RawCollections, { me, now }: { me: string; now: Date }): Changes | null {
  const db = fromServer(collections);
  if (!db) return null;
  const changes = newDay(db, { me, myName: 'Daily', accounts: true, today: toKey(now), now: now.toISOString(), newId });
  if (!changes) return null;
  // Someone may have read today's reminder already, on another device.
  const put = changes.put.filter((p) => p.c !== 'inbox' || !recordOf(db, 'inbox', p.d.id));
  return { notify: [], ...splitPersonal(db, { ...changes, put }) };
}
