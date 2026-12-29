import { categoricalAt } from '../lib/colors';
import { newId } from '../lib/ids';
import { groupDefaults, nextOrder, projectDefaults } from '../lib/logic';
import { navigate, parseRoute } from '../router';
import { openTaskAtom, sessionAtom } from '../state';
import type { Changes, DB, Group, Project, Timer } from '../types';
import { confirmDialog, openTask } from './feedback';
import { commit, db, del, now, put, type Step, toastUndo } from './store';

/** Clears links to deleted projects/tasks from logged time and the timer. Logged time is kept. */
export function unlinkPuts(d: DB, projectId: string | null, taskIds: Set<string>): Changes['put'] {
  const stamp = now();
  const out: Changes['put'] = [];
  const dropsProject = (id: string | null) => projectId !== null && id === projectId;
  const dropsTask = (id: string | null) => id !== null && taskIds.has(id);
  for (const a of d.activities) {
    if (!dropsProject(a.projectId) && !dropsTask(a.taskId)) continue;
    out.push(
      put('activities', {
        ...a,
        projectId: dropsProject(a.projectId) ? null : a.projectId,
        taskId: dropsTask(a.taskId) || dropsProject(a.projectId) ? null : a.taskId,
        updatedAt: stamp,
      }),
    );
  }
  const timer = d.timer;
  if (timer && (dropsProject(timer.projectId) || dropsTask(timer.taskId))) {
    const next: Timer = { ...timer, projectId: dropsProject(timer.projectId) ? null : timer.projectId, taskId: null };
    out.push(put('meta', { id: 'timer', timer: next }));
  }
  return out;
}

export type ProjectTemplate = 'simple' | 'weekly' | 'phases';

export const PROJECT_TEMPLATES: { id: ProjectTemplate; name: string; groups: string[] }[] = [
  { id: 'simple', name: 'One list', groups: ['Tasks'] },
  { id: 'weekly', name: 'This week · Next week · Later', groups: ['This week', 'Next week', 'Later'] },
  { id: 'phases', name: 'Planning · In progress · Review', groups: ['Planning', 'In progress', 'Review'] },
];

/** Who sees a new project: only you, until you share it. Null means everyone. */
export function startingMembers(): string[] | null {
  const session = sessionAtom.get();
  return session?.accounts && session.user ? [session.user.id] : null;
}

export function createProject(data: Partial<Project>, template: ProjectTemplate = 'simple'): Project {
  const d = db();
  const stamp = now();
  const project: Project = {
    ...projectDefaults(),
    members: startingMembers(),
    color: categoricalAt(d.projects.length),
    ...data,
    id: newId(),
    order: nextOrder(d.projects),
    createdAt: stamp,
    updatedAt: stamp,
  };
  const names = PROJECT_TEMPLATES.find((t) => t.id === template)?.groups ?? ['Tasks'];
  const groups: Group[] = names.map((name, i) => ({
    ...groupDefaults(),
    id: newId(),
    projectId: project.id,
    name,
    color: categoricalAt(i),
    order: i,
    createdAt: stamp,
    updatedAt: stamp,
  }));
  commit({ put: [put('projects', project), ...groups.map((g) => put('groups', g))], del: [] }, 'create project');
  return project;
}

export function updateProject(id: string, patch: Partial<Project>) {
  const project = db().projects.find((p) => p.id === id);
  if (project && Object.keys(patch).length) commit({ put: [put('projects', { ...project, ...patch, updatedAt: now() })], del: [] }, 'edit project');
}

/** Hides projects from everyone but you. */
export function makePrivate(projects: Project[]) {
  const stamp = now();
  const puts = projects.map((p) => put('projects', { ...p, members: startingMembers(), updatedAt: stamp }));
  const message = projects.length === 1 ? `Only you can see “${projects[0].name}” now.` : `Only you can see these ${projects.length} projects now.`;
  toastUndo(message, commit({ put: puts, del: [] }, 'make private'));
}

export function deleteProject(id: string): Step | null {
  const d = db();
  const inProject = (x: { projectId: string | null }) => x.projectId === id;
  const tasks = d.tasks.filter(inProject);
  if (tasks.some((t) => t.id === openTaskAtom.get())) openTask(null);
  return commit(
    {
      put: unlinkPuts(d, id, new Set(tasks.map((t) => t.id))),
      del: [
        del('projects', id),
        ...d.groups.filter(inProject).map((g) => del('groups', g.id)),
        ...tasks.map((t) => del('tasks', t.id)),
        ...d.automations.filter(inProject).map((a) => del('automations', a.id)),
      ],
    },
    'delete project',
  );
}

export async function confirmDeleteProject(project: Project) {
  const tasks = db().tasks.filter((t) => t.projectId === project.id).length;
  const ok = await confirmDialog({
    title: `Delete “${project.name}”?`,
    message: `This deletes the project and its ${tasks} task${tasks === 1 ? '' : 's'} for everyone who can see it. Logged time stays in the daily logs. Archiving the project keeps everything instead.`,
    confirmLabel: 'Delete project',
    danger: true,
  });
  if (!ok) return false;
  const route = parseRoute(window.location.hash);
  if (route.page === 'project' && route.id === project.id) navigate({ page: 'projects' });
  toastUndo(`“${project.name}” deleted.`, deleteProject(project.id));
  return true;
}

export function createGroup(projectId: string, name = 'New group'): Group {
  const siblings = db().groups.filter((g) => g.projectId === projectId);
  const stamp = now();
  const group: Group = {
    ...groupDefaults(),
    id: newId(),
    projectId,
    name,
    color: categoricalAt(siblings.length),
    order: nextOrder(siblings),
    createdAt: stamp,
    updatedAt: stamp,
  };
  commit({ put: [put('groups', group)], del: [] }, 'add group');
  return group;
}

export function updateGroup(id: string, patch: Partial<Group>) {
  const group = db().groups.find((g) => g.id === id);
  if (group) commit({ put: [put('groups', { ...group, ...patch, updatedAt: now() })], del: [] }, 'collapsed' in patch ? 'fold group' : 'edit group');
}

export function deleteGroup(id: string) {
  const d = db();
  const group = d.groups.find((g) => g.id === id);
  const tasks = d.tasks.filter((t) => t.groupId === id);
  const step = commit(
    {
      put: unlinkPuts(d, null, new Set(tasks.map((t) => t.id))),
      del: [del('groups', id), ...tasks.map((t) => del('tasks', t.id))],
    },
    'delete group',
  );
  toastUndo(`“${group?.name}” deleted.`, step);
}
