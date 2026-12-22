// What follows from a change: automations, the next occurrence of repeating tasks, and
// notifications for other people. All of it is saved together with the change itself.

import type { Automation, Changes, DB, Notice, Project, Task } from '../types';
import { type Context, type Message, runOnChanges } from './automations';
import { isDone, statusOf } from './logic';
import { accountOf } from './people';
import { nextOccurrence } from './repeat';

export interface Effects {
  changes: Changes;
  ran: Automation[];
  /** Next occurrences of repeating tasks that were finished. */
  next: Task[];
}

/** More than this many notices of a kind to one person are summed up in one. */
const MAX_SEPARATE = 3;

export function withEffects(db: DB, changes: Changes, context: Context): Effects {
  const automated = runOnChanges(db, changes, context);
  const { changes: complete, next } = addNextOccurrences(db, automated.changes, context);
  const messages: Message[] = [...automated.messages, ...(context.accounts ? changesToTellOthers(db, complete, context) : [])];
  return { changes: deliver(complete, messages, context), ran: automated.ran, next };
}

/** Puts notifications into a change: your own in your list, the others as something to send. */
export function deliver(changes: Changes, messages: Message[], { me, now, accounts }: Context): Changes {
  if (!messages.length) return changes;
  const put = [...changes.put];
  const notify = [...(changes.notify ?? [])];
  for (const { to, ...message } of messages) {
    const notice: Notice = { kind: 'automation', at: now, from: accounts ? me : null, read: false, ...message };
    if (to === me) {
      notice.from = null;
      put.push({ c: 'inbox', d: notice });
    } else notify.push({ to, d: notice });
  }
  return { ...changes, put, notify };
}

function addNextOccurrences(db: DB, changes: Changes, { today, now, newId }: Context): { changes: Changes; next: Task[] } {
  const next: Task[] = [];
  const before = new Map(db.tasks.map((t) => [t.id, t]));
  const put = changes.put.map((p) => {
    if (p.c !== 'tasks') return p;
    const task = p.d as Task;
    const old = before.get(task.id);
    if (!task.repeat || !old || isDone(db.settings, old) || !isDone(db.settings, task)) return p;
    next.push(nextOccurrence(task, db.settings, today, newId(), now));
    // The new task carries the repeat on, so reopening this one doesn't make another.
    return { c: p.c, d: { ...task, repeat: null } };
  });
  return next.length ? { changes: { ...changes, put: [...put, ...next.map((d) => ({ c: 'tasks' as const, d }))] }, next } : { changes, next };
}

/** Tells people when someone else gives them a task, changes the status of theirs, or shares a project. */
function changesToTellOthers(db: DB, changes: Changes, { me, myName, newId }: Context): Message[] {
  const tasks = new Map(db.tasks.map((t) => [t.id, t]));
  const projects = new Map(db.projects.map((p) => [p.id, p]));
  const found = new Map<string, { to: string; kind: Notice['kind']; task: Task }[]>();
  const messages: Message[] = [];

  for (const { c, d } of changes.put) {
    if (c === 'projects') {
      const project = d as Project;
      const before = projects.get(project.id);
      if (!project.members || (before && !before.members)) continue;
      for (const to of project.members) {
        if (to !== me && !before?.members?.includes(to)) {
          const text = `${myName} shared the project “${project.name}” with you`;
          messages.push({ to, id: newId(), kind: 'shared', text, taskId: null, projectId: project.id });
        }
      }
    }
    if (c !== 'tasks') continue;
    const task = d as Task;
    const before = tasks.get(task.id);
    const to = accountOf(db.settings, task.ownerId);
    if (!to || to === me) continue;
    const kind = before?.ownerId !== task.ownerId ? 'assigned' : before && before.statusId !== task.statusId ? 'status' : null;
    if (!kind) continue;
    const key = `${to}/${kind}`;
    found.set(key, [...(found.get(key) ?? []), { to, kind, task }]);
  }

  for (const list of found.values()) {
    const [{ to, kind }] = list;
    if (list.length > MAX_SEPARATE) {
      const text = kind === 'assigned' ? `assigned you ${list.length} tasks` : `changed the status of ${list.length} of your tasks`;
      messages.push({ to, id: newId(), kind, text: `${myName} ${text}`, taskId: null, projectId: null });
      continue;
    }
    for (const { task } of list) {
      const text = kind === 'assigned' ? `assigned you “${task.title}”` : `changed “${task.title}” to ${statusOf(db.settings, task.statusId).name}`;
      messages.push({ to, id: newId(), kind, text: `${myName} ${text}`, taskId: task.id, projectId: task.projectId });
    }
  }
  return messages;
}
