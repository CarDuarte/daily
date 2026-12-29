// What an export file adds to the data that is here. It can only add: nothing that is here is
// changed or removed, whoever it belongs to. New records get an id made from their own one and the
// account that adds them. So they never take the place of another record, not even of one this
// person can't see, and a file that is added twice is only there once.

import type { Account, Action, Automation, Changes, DB, Group, Label, Project, Put, Settings, Task, Update, User, WireCollection, WireRecord } from '../types';
import { isDateBased } from './automations';
import { addDays, isDateKey } from './dates';
import { NONE, plain } from './filter';
import { stableId } from './ids';
import { byOrder, groupDefaults, listed, nextOrder, projectDefaults, statusOf } from './logic';
import { likelyPerson, personOf } from './people';
import type { Labels } from './read';
import { FIRST_INBOX, inboxOf, isOnlyMine } from './start';
import { labelsOf } from './wire';

export interface Adding {
  changes: Changes;
  added: { projects: number; tasks: number; updates: number; activities: number; routines: number; notes: number; automations: number; views: number };
  /** In the file, but here already. */
  known: { projects: number; tasks: number };
  /** What the file's tasks need in the lists of statuses, priorities and people. */
  labels: string[];
  /** Automations that would also work on what other people have. */
  leftOut: number;
  /** Updates on tasks that other people see by now. */
  updatesLeftOut: number;
}

export interface Adder {
  user: Pick<User, 'id' | 'name'>;
  /** Everyone who can sign in, or null on your own computer, where nobody does. */
  accounts: Pick<Account, 'id' | 'name'>[] | null;
  today: string;
}

const sameName = (a: { name: string }, b: { name: string }) => plain(a.name).trim() === plain(b.name).trim();

/**
 * Finds the file's statuses, priorities and people among those here, going by name. The lists are
 * everyone's, so one that is missing is only added when something from the file uses it.
 */
function matchLabels(here: Settings, file: Settings, { user, accounts }: Adder) {
  const lists: Labels = { statuses: [...here.statuses], priorities: [...here.priorities], people: [...here.people] };
  const added: string[] = [];

  const finder = (name: keyof Labels, fits: (here: Label, label: Label) => boolean, prepare = (label: Label): Label => label) => {
    const found = new Map<string, string>();
    return (id: string | null): string | null => {
      const label = file[name].find((l) => l.id === id);
      if (!label) return null;
      if (!found.has(label.id)) {
        const newId = stableId('import', name, label.id, label.name);
        const match = lists[name].find((l) => l.id === newId || fits(l, label));
        if (!match) {
          // Behind the last one of its kind, so a status for open work doesn't end up after "Done".
          const last = lists[name].map((l) => l.kind).lastIndexOf(label.kind);
          lists[name].splice(last < 0 ? lists[name].length : last + 1, 0, { ...prepare(label), id: newId });
          added.push(label.name);
        }
        found.set(label.id, match?.id ?? newId);
      }
      return found.get(label.id)!;
    };
  };

  // Only names tell who is who: the accounts in a file from another install are other people's.
  const withoutAccounts = file.people.map((p) => ({ ...p, account: null }));
  const me = personOf(here, user.id);
  const meInFile = likelyPerson(withoutAccounts, user.name) ?? (me && likelyPerson(withoutAccounts, me.name));
  const accountFor = (person: Label) =>
    accounts?.find((a) => !lists.people.some((p) => p.account === a.id) && likelyPerson([{ ...person, account: null }], a.name))?.id ?? null;

  return {
    lists,
    added,
    status: finder('statuses', (l, label) => sameName(l, label) && (l.kind === 'done') === (label.kind === 'done')),
    priority: finder('priorities', sameName),
    person: finder(
      'people',
      (l, label) => (me && label.id === meInFile?.id ? l.id === me.id : sameName(l, label)),
      (label) => ({ ...label, account: accountFor(label) }),
    ),
    /**
     * The account here of whoever wrote an update, or their name when they have none. A file from
     * someone's own computer names nobody, because only the person adding it used that one.
     */
    writer: (by: string | null): { by: string | null; name?: string } => {
      const person = by === null ? undefined : personOf(file, by);
      if (!accounts) return { by: null, name: person?.name };
      if (by === null || (person && person.id === meInFile?.id)) return { by: user.id };
      const same = person && [...here.people.map((p) => ({ name: p.name, id: p.account })), ...accounts].find((a) => a.id && sameName(a, person));
      return same ? { by: same.id! } : { by: null, name: person?.name };
    },
  };
}

/** The file with every task in a group of its own project, and in the Inbox when it lost its project. */
function withEveryTaskInPlace(file: DB): DB {
  const projects = new Map(file.projects.map((p) => [p.id, p]));
  const groups = new Map(file.groups.map((g) => [g.id, g]));
  const first = new Map<string, Group>();
  for (const g of [...file.groups].sort(byOrder)) if (!first.has(g.projectId)) first.set(g.projectId, g);
  const tasks = file.tasks.map((task): Task => {
    const { createdAt, updatedAt } = task;
    let project = projects.get(task.projectId) ?? inboxOf({ ...file, projects: [...projects.values()] });
    if (!project) {
      project = { ...projectDefaults(), id: FIRST_INBOX, name: 'Inbox', icon: '📥', createdAt, updatedAt };
      projects.set(project.id, project);
    }
    if (groups.get(task.groupId)?.projectId === project.id) return task;
    let group = first.get(project.id);
    if (!group) {
      group = { ...groupDefaults(), id: `${project.id}/tasks`, projectId: project.id, name: 'Tasks', createdAt, updatedAt };
      first.set(project.id, group);
      groups.set(group.id, group);
    }
    return { ...task, projectId: project.id, groupId: group.id };
  });
  return { ...file, projects: [...projects.values()], groups: [...groups.values()], tasks };
}

export function additions(here: DB, given: DB, adder: Adder): Adding {
  const { user, accounts, today } = adder;
  const file = withEveryTaskInPlace(given);
  const { lists, added: labels, status, priority, person, writer } = matchLabels(here.settings, file.settings, adder);
  const added: Adding['added'] = { projects: 0, tasks: 0, updates: 0, activities: 0, routines: 0, notes: 0, automations: 0, views: 0 };
  const known: Adding['known'] = { projects: 0, tasks: 0 };
  const put: Put[] = [];
  const add = (c: WireCollection, d: WireRecord) => put.push({ c, d });

  const idOf = (id: string, n = 1) => stableId('import', user.id, id, n);
  /** What everyone starts with has the same ids everywhere, so there the text has to be the same too. */
  const isSame = (id: string, a: string, b: string) => !id.startsWith('seed-') || a === b;
  const finder = <T extends { id: string }>(records: T[], textOf: (record: T) => string) => {
    const byId = new Map(records.map((r) => [r.id, r]));
    return (record: T): T | undefined => {
      const found = byId.get(record.id);
      return found && isSame(record.id, textOf(found), textOf(record)) ? found : byId.get(idOf(record.id));
    };
  };

  // ---------- projects and their groups. These tell where something from the file is, or goes.
  const projectIds = new Map<string, string>();
  const groupIds = new Map<string, string>();
  const taskIds = new Map<string, string>();
  /** Projects only this person sees: those are the only ones that anything is added to. */
  const mine = new Set<string>();

  const findTask = finder(here.tasks, (t) => t.title);
  for (const t of file.tasks) {
    const task = findTask(t);
    if (task) taskIds.set(t.id, task.id);
  }
  const newTasks = file.tasks.filter((t) => !taskIds.has(t.id)).sort(byOrder);
  const withNewTasks = new Set(newTasks.map((t) => t.projectId));
  known.tasks = file.tasks.length - newTasks.length;

  const onlyMine = (p: Project | undefined): p is Project => p !== undefined && isOnlyMine(p, accounts !== null);
  const projects = new Map(here.projects.map((p) => [p.id, p]));
  const myInbox = inboxOf(here);
  const filesInbox = inboxOf(file);
  const place = (p: Project): { target?: Project; shared?: Project; id: string } => {
    if (p === filesInbox && onlyMine(myInbox)) return { target: myInbox, id: myInbox.id };
    let shared: Project | undefined;
    for (let n = 0; ; n++) {
      const id = n ? idOf(p.id, n) : p.id;
      const found = projects.get(id);
      if (!found && n) return { shared, id };
      if (!found || (!n && !isSame(p.id, found.name, p.name))) continue;
      if (onlyMine(found)) return { target: found, id };
      shared ??= found;
    }
  };

  const takenGroups = new Set(here.groups.map((g) => g.id));
  const newGroupId = (id: string) => {
    for (let n = 1; ; n++) if (!takenGroups.has(idOf(id, n))) return idOf(id, n);
  };
  let order = nextOrder(here.projects);
  for (const p of [...file.projects].sort(byOrder)) {
    const { target, shared, id } = place(p);
    if (target || shared) known.projects++;
    if (shared && !withNewTasks.has(p.id)) {
      projectIds.set(p.id, shared.id);
      continue;
    }
    projectIds.set(p.id, id);
    mine.add(id);
    if (!target) {
      // Someone else sees the project here by now. What is new goes into one of its own, so they don't see that.
      const name = shared ? `${p.name} (imported)` : p.name;
      add('projects', { ...p, id, name, members: accounts && [user.id], checks: {}, order: order++ } as Project);
      added.projects++;
    }
    const siblings = here.groups.filter((g) => g.projectId === target?.id);
    let last = nextOrder(siblings);
    for (const g of file.groups.filter((x) => x.projectId === p.id).sort(byOrder)) {
      const existing = siblings.find((x) => x.id === g.id) ?? siblings.find((x) => sameName(x, g));
      const groupId = existing?.id ?? newGroupId(g.id);
      groupIds.set(g.id, groupId);
      if (!existing) add('groups', { ...g, id: groupId, projectId: id, order: target ? last++ : g.order } as Group);
    }
  }

  // ---------- tasks, after those that are in their group already
  const places = new Map<string, number>();
  for (const t of here.tasks) places.set(t.groupId, Math.max(places.get(t.groupId) ?? 0, t.order + 1));
  const orderIn = (groupId: string, own: number) => {
    const next = places.get(groupId);
    if (next === undefined) return own;
    places.set(groupId, next + 1);
    return next;
  };
  for (const t of newTasks) {
    const id = idOf(t.id);
    const groupId = groupIds.get(t.groupId)!;
    taskIds.set(t.id, id);
    add('tasks', {
      ...t,
      id,
      projectId: projectIds.get(t.projectId)!,
      groupId,
      order: orderIn(groupId, t.order),
      statusId: status(statusOf(file.settings, t.statusId).id)!,
      priorityId: priority(t.priorityId),
      ownerId: person(t.ownerId),
      subtasks: t.subtasks.map((s) => ({ ...s, statusId: status(s.statusId) })),
      files: [],
    } as Task);
    if (file.kept[t.id]) add('kept', { id, keptOn: file.kept[t.id] } as WireRecord);
    added.tasks++;
  }

  // ---------- updates, also on tasks that are here already, as long as nobody else sees those
  let updatesLeftOut = 0;
  const findUpdate = finder(here.updates, (u) => u.text);
  const projectOf = new Map([...here.tasks, ...put.filter((p) => p.c === 'tasks').map((p) => p.d as Task)].map((t) => [t.id, t.projectId]));
  for (const u of file.updates) {
    const taskId = taskIds.get(u.taskId);
    const projectId = projectOf.get(taskId ?? '');
    if (!taskId || !projectId || findUpdate(u)) continue;
    if (!mine.has(projectId) && !onlyMine(projects.get(projectId))) {
      updatesLeftOut++;
      continue;
    }
    const { by, name } = writer(u.by);
    add('updates', { ...u, id: idOf(u.id), taskId, projectId, by, text: name ? `${name}: ${u.text}` : u.text } as Update);
    added.updates++;
  }

  // ---------- automations. One for every project would start to work on other people's too.
  let leftOut = 0;
  const findRule = finder(here.automations, () => '');
  let ruleOrder = nextOrder(here.automations);
  const inHere: Record<string, (id: string) => string | null | undefined> = { status, priority, owner: person, group: (id) => groupIds.get(id) };
  /** Tags are the same everywhere; what refers to something deleted goes on doing so. */
  const ruleValue = (field: string, value: string | null) => (value === null ? null : inHere[field]?.(value) ?? value);
  const ruleAction = (action: Action): Action => {
    if (action.do === 'notify') return { ...action, to: action.to === 'owner' ? 'owner' : person(action.to) ?? action.to };
    if (action.do === 'create') {
      return { ...action, groupId: ruleValue('group', action.groupId), ownerId: person(action.ownerId), priorityId: priority(action.priorityId) };
    }
    return 'value' in action ? ({ ...action, value: ruleValue(action.do, action.value) } as Action) : action;
  };
  for (const rule of [...file.automations].sort(byOrder)) {
    if (findRule(rule)) continue;
    const projectId = rule.projectId && projectIds.get(rule.projectId);
    if (projectId === undefined) continue; // Its project was deleted.
    if (projectId === null ? accounts !== null : !mine.has(projectId)) {
      leftOut++;
      continue;
    }
    add('automations', {
      ...rule,
      id: idOf(rule.id),
      projectId,
      when: 'value' in rule.when ? { ...rule.when, value: ruleValue(rule.when.on, rule.when.value) } : rule.when,
      if: rule.if.map((c) => ({ ...c, value: ruleValue(c.field, c.value) })),
      then: rule.then.map(ruleAction),
      // Rules about dates begin tomorrow, the same as when one is switched on.
      since: isDateBased(rule) ? addDays(today, 1) : null,
      checkedOn: isDateBased(rule) ? today : null,
      runs: 0,
      lastRunAt: null,
      order: ruleOrder++,
    } as Automation);
    added.automations++;
  }

  // ---------- what is personal: logged time, routines, notes and saved views
  const findActivity = finder(here.activities, (a) => a.title);
  for (const a of file.activities) {
    if (findActivity(a)) continue;
    add('activities', { ...a, id: idOf(a.id), projectId: projectIds.get(a.projectId ?? '') ?? null, taskId: taskIds.get(a.taskId ?? '') ?? null } as WireRecord);
    added.activities++;
  }

  const routineIds = new Map<string, string>();
  const findRoutine = finder(here.routines, (r) => r.name);
  let routineOrder = nextOrder(here.routines);
  for (const r of [...file.routines].sort(byOrder)) {
    const routine = findRoutine(r) ?? here.routines.find((x) => sameName(x, r));
    routineIds.set(r.id, routine?.id ?? idOf(r.id));
    if (routine) continue;
    add('routines', { ...r, id: idOf(r.id), order: routineOrder++ } as WireRecord);
    added.routines++;
  }
  for (const [date, ids] of Object.entries(file.routineChecks)) {
    const now = here.routineChecks[date] ?? [];
    const more = ids.flatMap((id) => routineIds.get(id) ?? []).filter((id) => !now.includes(id));
    if (isDateKey(date) && more.length) add('routineChecks', { id: date, routineIds: [...now, ...more] } as WireRecord);
  }
  for (const [date, text] of Object.entries(file.dayNotes)) {
    const now = here.dayNotes[date]?.trimEnd() ?? '';
    if (!isDateKey(date) || !text.trim() || now.includes(text.trim())) continue;
    add('dayNotes', { id: date, text: now ? `${now}\n\n${text}` : text } as WireRecord);
    added.notes++;
  }

  const queryHere = (query: string) => {
    const params = new URLSearchParams(query);
    for (const [name, find] of Object.entries({ status, priority, owner: person, project: (id: string) => projectIds.get(id) })) {
      const values = params.getAll(name).map((value) => (value === NONE ? value : (find(value) ?? value)));
      params.delete(name);
      for (const value of values) params.append(name, value);
    }
    return params.toString();
  };
  const { views } = here.settings;
  const newViews = file.settings.views
    .filter((v) => !views.some((x) => x.id === v.id || x.id === idOf(v.id)))
    .map((v) => ({ id: idOf(v.id), name: v.name, query: queryHere(v.query) }));
  added.views = newViews.length;
  if (newViews.length) add('meta', { id: 'prefs', views: [...views, ...newViews] } as WireRecord);

  // First, so nothing arrives before the status or person it refers to.
  if (labels.length) put.unshift({ c: 'meta', d: { id: 'settings', ...labelsOf({ ...here.settings, ...lists }) } as WireRecord });
  return { changes: { put, del: [] }, added, known, labels, leftOut, updatesLeftOut };
}

// ---------- in words

const count = (n: number, one: string, many = `${one}s`) => (n ? [`${n} ${n === 1 ? one : many}`] : []);

/** "10 projects, 666 tasks and 1 routine" */
export const describeAdded = ({ added }: Adding): string =>
  listed([
    ...count(added.projects, 'project'),
    ...count(added.tasks, 'task'),
    ...count(added.updates, 'update on a task', 'updates on tasks'),
    ...count(added.activities, 'logged activity', 'logged activities'),
    ...count(added.routines, 'routine'),
    ...count(added.notes, 'daily note'),
    ...count(added.automations, 'automation'),
    ...count(added.views, 'saved view'),
  ]);

/** What in a file isn't added, and why; empty when nothing is left out. */
export function describeLeftOut({ leftOut, updatesLeftOut }: Adding): string {
  return [
    leftOut > 0 && `${leftOut === 1 ? '1 automation is' : `${leftOut} automations are`} left out, because ${leftOut === 1 ? 'it' : 'they'} would also work on other people’s projects.`,
    updatesLeftOut > 0 && `${updatesLeftOut === 1 ? '1 update is left out, because other people see its task.' : `${updatesLeftOut} updates are left out, because other people see their tasks.`}`,
  ]
    .filter(Boolean)
    .join(' ');
}

/** What adding a file does, to read before saying yes to it. */
export function describeAdding(adding: Adding, withOthers: boolean): string {
  const { added, known, labels } = adding;
  const here = listed([...count(known.projects, 'project'), ...count(known.tasks, 'task')]);
  const one = known.projects + known.tasks === 1;
  return [
    `This adds ${describeAdded(adding) || 'a few details'}. Nothing that is here now is changed or removed.`,
    here && `${here} in the file ${one ? 'is' : 'are'} here already and ${one ? 'stays' : 'stay'} as ${one ? 'it is' : 'they are'}.`,
    withOthers && added.projects > 0 && 'Only you will see the new projects, until you share them.',
    labels.length > 0 && `Also added to the statuses, priorities and people${withOthers ? ' that everyone shares' : ''}: ${labels.join(', ')}.`,
    describeLeftOut(adding),
  ]
    .filter(Boolean)
    .join(' ');
}
