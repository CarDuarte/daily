import type { CSSProperties } from 'react';
import { Archive, Ellipsis, FolderKanban, Lock, Pencil, Plus, Star, Trash2 } from 'lucide-react';
import { confirmDeleteProject, makePrivate, openEditProject, openNewProject, updateProject } from '../actions';
import { SharedMark, useWhoSees } from '../components/Accounts';
import { EmptyState, Menu, Pill, ProgressBar, Segmented, useAnchor, useLocalState } from '../components/ui';
import { fillOf } from '../lib/colors';
import { formatRelativeInline, todayKey } from '../lib/dates';
import { byOrder, isDone, PROJECT_STATUSES, projectProgress, projectStatusLabel } from '../lib/logic';
import { hrefOf } from '../router';
import { useDb } from '../state';
import type { Project, ProjectStatus, Task } from '../types';

type Filter = ProjectStatus | 'all';
type Sort = 'manual' | 'due' | 'progress' | 'name';

export function ProjectsPage() {
  const db = useDb();
  const [filter, setFilter] = useLocalState<Filter>('daily.projects.filter', 'active');
  const [sort, setSort] = useLocalState<Sort>('daily.projects.sort', 'manual');
  const count = (status: Filter) => (status === 'all' ? db.projects.length : db.projects.filter((p) => p.status === status).length);

  const rows = db.projects
    .filter((p) => filter === 'all' || p.status === filter)
    .map((p) => ({ project: p, progress: projectProgress(p, db.tasks, db.settings), tasks: db.tasks.filter((t) => t.projectId === p.id) }))
    .sort((a, b) => {
      if (sort === 'name') return a.project.name.localeCompare(b.project.name);
      if (sort === 'progress') return b.progress - a.progress;
      if (sort === 'due') return (a.project.dueDate ?? '9999').localeCompare(b.project.dueDate ?? '9999');
      return Number(b.project.favorite) - Number(a.project.favorite) || byOrder(a.project, b.project);
    });

  return (
    <div className="page">
      <header className="page-head">
        <div>
          <h1>Projects</h1>
          <p className="page-sub">
            {count('active')} active · {db.projects.length} in total
          </p>
        </div>
        <div className="page-actions">
          <button type="button" className="btn primary" onClick={openNewProject}>
            <Plus size={15} aria-hidden="true" /> New project
          </button>
        </div>
      </header>
      <div className="toolbar">
        <Segmented
          value={filter}
          onChange={setFilter}
          label="Show projects"
          options={[
            ...PROJECT_STATUSES.map((s) => ({ value: s.id as Filter, label: `${s.name} ${count(s.id)}` })),
            { value: 'all' as Filter, label: `All ${count('all')}` },
          ]}
        />
        <span className="spacer" />
        <label className="inline-field">
          Sort by
          <select className="select sm" value={sort} onChange={(e) => setSort(e.target.value as Sort)}>
            <option value="manual">Favorites first</option>
            <option value="due">Due date</option>
            <option value="progress">Progress</option>
            <option value="name">Name</option>
          </select>
        </label>
      </div>
      {rows.length ? (
        <div className="project-grid">
          {rows.map(({ project, progress, tasks }) => (
            <ProjectCard key={project.id} project={project} progress={progress} tasks={tasks} />
          ))}
        </div>
      ) : (
        <EmptyState
          icon={<FolderKanban size={28} />}
          title={filter === 'active' || filter === 'all' ? 'No projects yet' : `No ${projectStatusLabel(filter).name.toLowerCase()} projects`}
          action={
            <button type="button" className="btn primary" onClick={openNewProject}>
              <Plus size={15} aria-hidden="true" /> New project
            </button>
          }
        >
          Projects hold your tasks, organized into groups, with a percentage of progress.
        </EmptyState>
      )}
    </div>
  );
}

function ProjectCard({ project, progress, tasks }: { project: Project; progress: number; tasks: Task[] }) {
  const { settings } = useDb();
  const menu = useAnchor();
  const status = projectStatusLabel(project.status);
  const done = tasks.filter((t) => isDone(settings, t)).length;
  const late = project.dueDate !== null && project.dueDate < todayKey() && project.status !== 'completed';
  const shared = useWhoSees(project) !== null;
  return (
    <article className="project-card" style={{ '--accent': fillOf(project.color) } as CSSProperties}>
      <div className="project-card-top">
        <span className="project-icon" aria-hidden="true">
          {project.icon}
        </span>
        <div className="grow min0">
          <h3 className="truncate">
            <a href={hrefOf({ page: 'project', id: project.id })} className="stretched">
              {project.name}
            </a>
          </h3>
          {project.status !== 'active' && (
            <Pill color={status.color} className="sm">
              {status.name}
            </Pill>
          )}
        </div>
        <SharedMark project={project} />
        <button
          type="button"
          className={`icon-btn sm star raised${project.favorite ? ' on' : ''}`}
          aria-pressed={project.favorite}
          aria-label={project.favorite ? `Remove ${project.name} from favorites` : `Add ${project.name} to favorites`}
          onClick={() => updateProject(project.id, { favorite: !project.favorite })}
        >
          <Star size={16} />
        </button>
        <button type="button" className="icon-btn sm raised" onClick={menu.toggle} aria-label={`Actions for ${project.name}`}>
          <Ellipsis size={16} />
        </button>
        <Menu
          anchor={menu.anchor}
          onClose={menu.close}
          items={[
            { label: 'Edit', icon: <Pencil size={15} />, onSelect: () => openEditProject(project.id) },
            ...(shared ? [{ label: 'Make private', icon: <Lock size={15} />, onSelect: () => makePrivate([project]) }] : []),
            project.status === 'archived'
              ? { label: 'Restore', icon: <Archive size={15} />, onSelect: () => updateProject(project.id, { status: 'active' }) }
              : { label: 'Archive', icon: <Archive size={15} />, onSelect: () => updateProject(project.id, { status: 'archived' }) },
            'separator',
            { label: 'Delete', icon: <Trash2 size={15} />, danger: true, onSelect: () => void confirmDeleteProject(project) },
          ]}
        />
      </div>
      {project.description && <p className="project-desc">{project.description}</p>}
      <div className="project-progress">
        <ProgressBar value={progress} label={`Progress of ${project.name}`} />
        <span className="num strong">{progress}%</span>
      </div>
      <div className="project-foot">
        <span>
          {done}/{tasks.length} tasks done
        </span>
        {project.dueDate && <span className={late ? 'tone-overdue' : ''}>Due {formatRelativeInline(project.dueDate)}</span>}
      </div>
    </article>
  );
}
