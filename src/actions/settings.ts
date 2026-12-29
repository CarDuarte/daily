// Settings, saved views, tags, automations and which person is which account.

import { isDateBased } from '../lib/automations';
import { readFilter, writeFilter } from '../lib/filter';
import { CATEGORICAL } from '../lib/colors';
import { addDays, todayKey } from '../lib/dates';
import { newId } from '../lib/ids';
import { automationDefaults, defaultStatusId, nextOrder } from '../lib/logic';
import { countWork, subtaskStatus, withStatus } from '../lib/subtasks';
import { rebase } from '../lib/rebase';
import { labelsOf, prefsOf } from '../lib/wire';
import { sessionAtom } from '../state';
import { sync } from '../sync/sync';
import type { Account, Automation, Changes, DB, SavedView, Settings, Subtask } from '../types';
import { confirmDialog } from './feedback';
import { commit, db, del, now, put, type Step, toastUndo } from './store';
import { updateTasks } from './tasks';

function settingsPuts(current: Settings, next: Settings): Changes['put'] {
  const changed = (part: (s: Settings) => object) => JSON.stringify(part(current)) !== JSON.stringify(part(next));
  return [
    ...(changed(labelsOf) ? [put('meta', { id: 'settings', ...labelsOf(next) })] : []),
    ...(changed(prefsOf) ? [put('meta', { id: 'prefs', ...prefsOf(next) })] : []),
  ];
}

/** Saves settings; tasks using a removed status, priority or person fall back to a default (or none). */
export function updateSettings(next: Settings, label = 'change settings'): Step | null {
  const d = db();
  const statusIds = new Set(next.statuses.map((s) => s.id));
  const priorityIds = new Set(next.priorities.map((p) => p.id));
  const personIds = new Set(next.people.map((p) => p.id));
  const fallback = defaultStatusId(next);
  const stamp = now();
  /** Subtasks go along when their status starts to count as done, or no longer does. */
  const follow = (s: Subtask) => (s.statusId && statusIds.has(s.statusId) && subtaskStatus(d.settings, s).id === s.statusId ? withStatus(next, s, s.statusId) : s);
  const puts = settingsPuts(d.settings, next);
  for (const t of d.tasks) {
    const statusGone = !statusIds.has(t.statusId);
    const priorityGone = t.priorityId !== null && !priorityIds.has(t.priorityId);
    const ownerGone = t.ownerId !== null && !personIds.has(t.ownerId);
    const subtasks = t.subtasks.map(follow);
    const subtasksMoved = subtasks.some((s, i) => s.done !== t.subtasks[i].done);
    if (!statusGone && !priorityGone && !ownerGone && !subtasksMoved) continue;
    puts.push(
      put('tasks', {
        ...t,
        statusId: statusGone ? fallback : t.statusId,
        priorityId: priorityGone ? null : t.priorityId,
        ownerId: ownerGone ? null : t.ownerId,
        subtasks,
        updatedAt: stamp,
      }),
    );
  }
  return commit({ put: puts, del: [] }, label);
}

const patchSettings = (patch: Partial<Settings>, label: string) => updateSettings({ ...db().settings, ...patch }, label);

/** Saving waits this long for news from others, and then goes on without. */
const NEWS_MS = 3000;

/**
 * Saves settings that were edited from `base`, on top of what changed elsewhere in the meantime, also
 * what this browser hasn't heard of yet. Asks first when labels go that are in use. Returns what the
 * settings are then, or null when nothing was saved.
 */
export async function saveSettings(base: Settings, edited: Settings): Promise<Settings | null> {
  await Promise.race([sync('refresh'), new Promise((resolve) => setTimeout(resolve, NEWS_MS))]);
  if (!sessionAtom.get()?.user) return null;
  const next = () => rebase(base, edited, db().settings);
  const uses = usesOfRemoved(db(), next());
  if (uses) {
    const ok = await confirmDialog({
      title: 'Remove labels in use?',
      message: `${uses} a status, priority or person you removed. They will move to the first “To do” status, or lose their priority or owner.`,
      confirmLabel: 'Save changes',
    });
    if (!ok) return null;
  }
  updateSettings(next()); // Something may have changed since the question.
  return db().settings;
}

/** "2 tasks and 1 subtask use", for those with a label that is about to go; null when there are none. */
function usesOfRemoved({ settings, tasks }: DB, next: Settings): string | null {
  const removed = (key: 'statuses' | 'priorities' | 'people') => new Set<string | null>(settings[key].map((l) => l.id).filter((id) => !next[key].some((l) => l.id === id)));
  const [statuses, priorities, people] = [removed('statuses'), removed('priorities'), removed('people')];
  const inTasks = tasks.filter((t) => statuses.has(t.statusId) || priorities.has(t.priorityId) || people.has(t.ownerId)).length;
  const inSubtasks = tasks.flatMap((t) => t.subtasks).filter((s) => !s.done && statuses.has(s.statusId)).length;
  if (!inTasks && !inSubtasks) return null;
  return `${countWork(inTasks, inSubtasks)} ${inTasks + inSubtasks === 1 ? 'uses' : 'use'}`;
}

// ---------- saved views

export function saveView(name: string, query: string): SavedView {
  const view = { id: newId(), name, query };
  patchSettings({ views: [...db().settings.views, view] }, 'save view');
  return view;
}

export const renameView = (id: string, name: string) =>
  patchSettings({ views: db().settings.views.map((v) => (v.id === id ? { ...v, name } : v)) }, 'rename view');

export const deleteView = (id: string) =>
  toastUndo('View removed.', patchSettings({ views: db().settings.views.filter((v) => v.id !== id) }, 'remove view'));

// ---------- tags

/** Renames a tag on every task, in automations and in your saved views; when the new name exists, the two become one. */
export function renameTag(from: string, to: string) {
  const d = db();
  const stamp = now();
  const swap = (tags: string[]) => [...new Set(tags.map((t) => (t === from ? to : t)))];
  const inRule = <T extends object>(part: T): T => ('value' in part && part.value === from && isAboutTag(part) ? { ...part, value: to } : part);
  const tasks = d.tasks.filter((t) => t.tags.includes(from)).map((t) => put('tasks', { ...t, tags: swap(t.tags), updatedAt: stamp }));
  const rules = d.automations
    .map((a) => ({ a, next: { ...a, when: inRule(a.when), if: a.if.map(inRule), then: a.then.map(inRule), updatedAt: stamp } }))
    .filter(({ a, next }) => JSON.stringify([a.when, a.if, a.then]) !== JSON.stringify([next.when, next.if, next.then]))
    .map(({ next }) => put('automations', next));
  const views = d.settings.views.map((v) => {
    const filter = readFilter(v.query);
    if (!filter.picked.tag.includes(from)) return v;
    return { ...v, query: writeFilter(v.query, { ...filter, picked: { ...filter.picked, tag: swap(filter.picked.tag) } }) };
  });
  toastUndo(`#${from} is now #${to} on ${tasks.length} task${tasks.length === 1 ? '' : 's'}.`, commit({ put: [...tasks, ...rules, ...settingsPuts(d.settings, { ...d.settings, views })], del: [] }, 'rename tag'));
}

const isAboutTag = (part: object) =>
  ('on' in part && part.on === 'tag') || ('field' in part && part.field === 'tag') || ('do' in part && (part.do === 'add-tag' || part.do === 'remove-tag'));

export function deleteTag(tag: string) {
  const ids = db().tasks.filter((t) => t.tags.includes(tag)).map((t) => t.id);
  toastUndo(`#${tag} removed from ${ids.length} task${ids.length === 1 ? '' : 's'}.`, updateTasks(ids, (t) => ({ tags: t.tags.filter((x) => x !== tag) }), 'remove tag'));
}

// ---------- people and accounts

/** Says which person in the owner list an account is, or that none is. */
export function linkAccount(accountId: string, personId: string | null) {
  const people = db().settings.people.map((p) => {
    if (p.id === personId) return { ...p, account: accountId };
    return p.account === accountId ? { ...p, account: null } : p;
  });
  patchSettings({ people }, 'link person');
}

/** Adds someone to the owner list for an account. */
export function addPersonFor({ id, name }: Pick<Account, 'id' | 'name'>) {
  const { people } = db().settings;
  const used = new Set(people.map((p) => p.color));
  const color = CATEGORICAL.find((c) => !used.has(c)) ?? CATEGORICAL[people.length % CATEGORICAL.length];
  patchSettings({ people: [...people.map((p) => (p.account === id ? { ...p, account: null } : p)), { id: newId(), name, color, account: id }] }, 'add person');
}

// ---------- automations

export function saveAutomation(data: Partial<Automation> & Pick<Automation, 'when' | 'then'>): Automation {
  const d = db();
  const stamp = now();
  const existing = d.automations.find((a) => a.id === data.id);
  // Date-based rules begin with the next day: switching one on shouldn't change a pile of tasks at once.
  const starts = (data.enabled ?? existing?.enabled ?? true) && isDateBased(data) && !(existing?.enabled && isDateBased(existing));
  const automation: Automation = {
    ...automationDefaults(),
    order: nextOrder(d.automations),
    createdAt: stamp,
    ...existing,
    ...data,
    id: existing?.id ?? newId(),
    since: starts ? addDays(todayKey(), 1) : existing?.since ?? null,
    checkedOn: starts ? todayKey() : existing?.checkedOn ?? null,
    updatedAt: stamp,
  };
  commit({ put: [put('automations', automation)], del: [] }, existing ? 'edit automation' : 'add automation');
  return automation;
}

export const deleteAutomation = (id: string) =>
  toastUndo('Automation deleted.', commit({ put: [], del: [del('automations', id)] }, 'delete automation'));
