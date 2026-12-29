import { useMemo, useRef, useState, type CSSProperties } from 'react';
import {
  ArrowDown,
  ArrowUp,
  CalendarDays,
  ChevronDown,
  ChevronRight,
  Columns3,
  Copy,
  Ellipsis,
  FolderKanban,
  GripVertical,
  Maximize2,
  Palette,
  Pencil,
  Plus,
  Star,
  Sun,
  Table2,
  Trash2,
  Zap,
} from 'lucide-react';
import {
  confirmDeleteProject,
  confirmDialog,
  createGroup,
  createTask,
  deleteGroup,
  deleteTasks,
  duplicateTask,
  moveTask,
  nudgeTask,
  openAutomations,
  openEditProject,
  openTask,
  updateGroup,
  updateProject,
  updateTask,
} from '../actions';
import { FilterBar, NoMatches } from '../components/FilterBar';
import { BulkBar, Selectable, SelectAll, SelectToggle } from '../components/Selection';
import { DateCell, dueTone, OwnerCell, PriorityCell, ProgressCell, StatusCell, TaskBadges, TaskTitleCell } from '../components/TaskCells';
import {
  Avatar,
  ColorSwatches,
  Dot,
  EmptyState,
  InlineText,
  LevelBars,
  Menu,
  Pill,
  Popover,
  ProgressBar,
  Segmented,
  ToneDot,
  useAnchor,
  useLocalState,
} from '../components/ui';
import { fillOf, toneOf } from '../lib/colors';
import { SharedMark } from '../components/Accounts';
import { formatDate, formatRelative, todayKey } from '../lib/dates';
import { comparator, isFiltering, matcher, readFilter, readSort, setParam, type SortKey } from '../lib/filter';
import {
  averageProgress,
  byOrder,
  effectiveProgress,
  isDone,
  ownerOf,
  priorityOf,
  priorityRank,
  PROJECT_STATUSES,
  projectProgress,
  projectStatusLabel,
  statusOf,
} from '../lib/logic';
import { useQuery } from '../router';
import { useDb } from '../state';
import type { Group, Project, Task } from '../types';

// The task being dragged. Browsers hide dataTransfer contents until drop, so keep it here.
let dragging: string | null = null;

export function BoardPage({ projectId }: { projectId: string }) {
  const db = useDb();
  const [view, setView] = useLocalState<'table' | 'kanban'>(`daily.board.view.${projectId}`, 'table');
  const [hideDone, setHideDone] = useLocalState('daily.board.hideDone', false);
  const [query] = useQuery();
  const filter = useMemo(() => readFilter(query), [query]);
  const project = db.projects.find((p) => p.id === projectId);

  if (!project) {
    return (
      <div className="page">
        <EmptyState icon={<FolderKanban size={28} />} title="Project not found" action={<a className="btn" href="#/projects">All projects</a>}>
          It may have been deleted.
        </EmptyState>
      </div>
    );
  }

  const { settings } = db;
  const groups = db.groups.filter((g) => g.projectId === project.id).sort(byOrder);
  // A task can outlive its group when someone deletes the group while another person adds to it.
  const known = new Set(groups.map((g) => g.id));
  const allTasks = db.tasks
    .filter((t) => t.projectId === project.id)
    .map((t) => (known.has(t.groupId) || !groups.length ? t : { ...t, groupId: groups[0].id }));
  const sort = readSort(query);
  const fits = matcher(filter, db);
  // Asking for a finished status shows finished tasks, whatever the switch says.
  const showDone = !hideDone || filter.picked.status.length > 0;
  const tasks = allTasks.filter((t) => (showDone || !isDone(settings, t)) && fits(t)).sort(byOrder);
  if (sort) tasks.sort(comparator(sort, settings));
  const filtering = isFiltering(filter);
  const rows = view === 'table' ? groups.filter((g) => !g.collapsed).flatMap((g) => tasks.filter((t) => t.groupId === g.id)) : [];

  return (
    <div className="page board-page">
      <BoardHeader project={project} tasks={allTasks} />
      <div className="toolbar">
        <Segmented
          value={view}
          onChange={setView}
          label="View"
          options={[
            { value: 'table', label: 'Table', icon: <Table2 size={15} aria-hidden="true" /> },
            { value: 'kanban', label: 'Kanban', icon: <Columns3 size={15} aria-hidden="true" /> },
          ]}
        />
        <FilterBar tasks={allTasks} facets={['status', 'priority', 'owner', 'tag']} projectId={project.id}>
          <SortSelect />
        </FilterBar>
        <label className="toggle">
          <input type="checkbox" checked={hideDone} onChange={(e) => setHideDone(e.target.checked)} />
          Hide done
        </label>
        <span className="spacer" />
        {view === 'table' && <SelectToggle />}
        <button type="button" className="btn add-group-btn" onClick={() => createGroup(project.id)}>
          <Plus size={15} aria-hidden="true" /> Group
        </button>
      </div>
      {filtering && !tasks.length ? (
        <NoMatches>{hideDone && allTasks.some(fits) ? 'Only finished tasks match, and those are hidden.' : undefined}</NoMatches>
      ) : view === 'table' ? (
        <Selectable rows={rows}>
          <TableView projectId={project.id} groups={groups} tasks={tasks} filtered={filtering || hideDone} filtering={filtering} sorted={sort !== null} />
          <BulkBar />
        </Selectable>
      ) : (
        <KanbanView projectId={project.id} groups={groups} tasks={tasks} />
      )}
    </div>
  );
}

function BoardHeader({ project, tasks }: { project: Project; tasks: Task[] }) {
  const db = useDb();
  const menu = useAnchor();
  const status = projectStatusLabel(project.status);
  const rules = db.automations.filter((a) => a.enabled && (a.projectId === project.id || a.projectId === null)).length;
  const progress = projectProgress(project, db.tasks, db.settings);
  const done = tasks.filter((t) => isDone(db.settings, t)).length;
  return (
    <header className="board-head" style={toneOf(project.color)}>
      <div className="board-title-row">
        <span className="board-icon" aria-hidden="true">
          {project.icon}
        </span>
        <h1 className="board-title">
          <InlineText value={project.name} onSave={(name) => updateProject(project.id, { name })} label="project name" />
        </h1>
        <SharedMark project={project} />
        <button
          type="button"
          className={`icon-btn star${project.favorite ? ' on' : ''}`}
          aria-pressed={project.favorite}
          aria-label={project.favorite ? 'Remove from favorites' : 'Add to favorites'}
          onClick={() => updateProject(project.id, { favorite: !project.favorite })}
        >
          <Star size={18} />
        </button>
        <span className="spacer" />
        <button type="button" className="btn" onClick={() => openAutomations(project.id)} aria-label={`Automate, ${rules} active`}>
          <Zap size={15} aria-hidden="true" /> <span className="wide-only">Automate</span>
          {rules > 0 && <span className="count wide-only">{rules}</span>}
        </button>
        <button type="button" className="btn edit-btn" onClick={() => openEditProject(project.id)} aria-label="Edit project">
          <Pencil size={15} aria-hidden="true" /> <span className="wide-only">Edit</span>
        </button>
        <button type="button" className="icon-btn" onClick={menu.toggle} aria-label="More project actions">
          <Ellipsis size={18} />
        </button>
        <Menu
          anchor={menu.anchor}
          onClose={menu.close}
          items={[
            { label: 'Edit project', icon: <Pencil size={15} />, onSelect: () => openEditProject(project.id) },
            'separator',
            ...PROJECT_STATUSES.filter((s) => s.id !== project.status).map((s) => ({
              label: `Mark as ${s.name.toLowerCase()}`,
              icon: <Dot color={s.color} />,
              onSelect: () => updateProject(project.id, { status: s.id }),
            })),
            'separator',
            { label: 'Delete project', icon: <Trash2 size={15} />, danger: true, onSelect: () => void confirmDeleteProject(project) },
          ]}
        />
      </div>
      <InlineText
        value={project.description}
        onSave={(description) => updateProject(project.id, { description })}
        placeholder="Add a description"
        className="board-desc"
        allowEmpty
        multiline
        label="project description"
      />
      <div className="board-meta">
        <Pill color={status.color}>{status.name}</Pill>
        {(project.startDate || project.dueDate) && (
          <span className="meta-item">
            <CalendarDays size={15} aria-hidden="true" />
            {project.startDate ? formatDate(project.startDate) : 'No start date'} – {project.dueDate ? formatDate(project.dueDate) : 'no due date'}
          </span>
        )}
        <span className="meta-item meta-progress">
          <ProgressBar value={progress} label="Project progress" />
          <strong className="num">{progress}%</strong>
          <span className="muted">{project.progressMode === 'manual' ? 'set by hand' : `${done} of ${tasks.length} tasks done`}</span>
        </span>
      </div>
    </header>
  );
}

// ---------- Table

function TableView({ projectId, groups, tasks, filtered, filtering, sorted }: { projectId: string; groups: Group[]; tasks: Task[]; filtered: boolean; filtering: boolean; sorted: boolean }) {
  if (!groups.length) {
    return (
      <EmptyState
        icon={<Table2 size={28} />}
        title="No groups yet"
        action={
          <button type="button" className="btn primary" onClick={() => createGroup(projectId, 'Tasks')}>
            <Plus size={15} aria-hidden="true" /> Add a group
          </button>
        }
      >
        Groups split a project into sections, like “This week” and “Later”.
      </EmptyState>
    );
  }
  return (
    <div className="board-scroll">
      {groups.map((g) => {
        const own = tasks.filter((t) => t.groupId === g.id);
        // While filtering, groups without a match would only be in the way.
        return filtering && !own.length ? null : <GroupSection key={g.id} group={g} tasks={own} filtered={filtered} sorted={sorted} />;
      })}
      <button type="button" className="btn ghost add-group" onClick={() => createGroup(projectId)}>
        <Plus size={15} aria-hidden="true" /> Add group
      </button>
    </div>
  );
}

function GroupSection({ group, tasks, filtered, sorted }: { group: Group; tasks: Task[]; filtered: boolean; sorted: boolean }) {
  const db = useDb();
  const menu = useAnchor();
  const menuButton = useRef<HTMLButtonElement>(null);
  const [colorAnchor, setColorAnchor] = useState<HTMLElement | null>(null);
  const progress = averageProgress(db.settings, tasks);
  const total = db.tasks.filter((t) => t.groupId === group.id).length;

  const remove = async () => {
    if (!total) return deleteGroup(group.id);
    const ok = await confirmDialog({
      title: `Delete “${group.name}”?`,
      message: `Its ${total} task${total === 1 ? '' : 's'} will be deleted too.`,
      confirmLabel: 'Delete group',
      danger: true,
    });
    if (ok) deleteGroup(group.id);
  };

  return (
    <section className="group" style={{ '--group-color': fillOf(group.color) } as CSSProperties} aria-label={group.name}>
      <div className="group-head">
        <button
          type="button"
          className="icon-btn sm"
          onClick={() => updateGroup(group.id, { collapsed: !group.collapsed })}
          aria-expanded={!group.collapsed}
          aria-label={group.collapsed ? `Expand ${group.name}` : `Collapse ${group.name}`}
        >
          {group.collapsed ? <ChevronRight size={16} /> : <ChevronDown size={16} />}
        </button>
        <span className="group-swatch" aria-hidden="true" />
        <InlineText value={group.name} onSave={(name) => updateGroup(group.id, { name })} className="group-name" label="group name" />
        <span className="group-count">
          {tasks.length}
          {filtered && tasks.length !== total ? ` of ${total}` : ''} {total === 1 ? 'task' : 'tasks'}
        </span>
        <button ref={menuButton} type="button" className="icon-btn sm" onClick={menu.toggle} aria-label={`Actions for group ${group.name}`}>
          <Ellipsis size={16} />
        </button>
        <Menu
          anchor={menu.anchor}
          onClose={menu.close}
          align="start"
          items={[
            { label: 'Change color', icon: <Palette size={15} />, onSelect: () => setColorAnchor(menuButton.current) },
            {
              label: group.collapsed ? 'Expand' : 'Collapse',
              icon: group.collapsed ? <ChevronDown size={15} /> : <ChevronRight size={15} />,
              onSelect: () => updateGroup(group.id, { collapsed: !group.collapsed }),
            },
            'separator',
            { label: 'Delete group', icon: <Trash2 size={15} />, danger: true, onSelect: () => void remove() },
          ]}
        />
        {!group.collapsed && <SelectAll ids={tasks.map((t) => t.id)} name={group.name} />}
        <Popover anchor={colorAnchor} onClose={() => setColorAnchor(null)} label="Group color">
          <div className="pad">
            <ColorSwatches
              value={group.color}
              label="Group color"
              onChange={(color) => {
                updateGroup(group.id, { color });
                setColorAnchor(null);
              }}
            />
          </div>
        </Popover>
      </div>

      {group.collapsed ? (
        <div className="group-collapsed">
          <StatusBattery tasks={tasks} />
          <ProgressBar value={progress} size="sm" label={`Average progress of ${group.name}`} />
          <span className="num">{progress}%</span>
        </div>
      ) : (
        <div className="table">
          <div className="trow thead">
            <div className="cell bar" />
            <div className="cell handle" />
            <div className="cell cell-name">Task</div>
            <SortCell by="status">Status</SortCell>
            <SortCell by="priority">Priority</SortCell>
            <SortCell by="owner">Owner</SortCell>
            <SortCell by="progress">Progress</SortCell>
            <SortCell by="startDate">Start</SortCell>
            <SortCell by="dueDate">Due</SortCell>
            <div className="cell" />
          </div>
          {tasks.map((t) => (
            <TaskRow key={t.id} task={t} group={group} sorted={sorted} />
          ))}
          <AddTaskRow group={group} sorted={sorted} />
          {tasks.length > 0 && (
            <div className="trow tsummary">
              <div className="cell bar faded" />
              <div className="cell handle" />
              <div className="cell cell-name" />
              <div className="cell summary-cell cell-status">
                <StatusBattery tasks={tasks} />
              </div>
              <div className="cell cell-priority" />
              <div className="cell cell-owner" />
              <div className="cell summary-cell cell-progress">
                <ProgressBar value={progress} size="sm" label={`Average progress of ${group.name}`} />
                <span className="num">{progress}%</span>
              </div>
              <div className="cell cell-start" />
              <div className="cell cell-due" />
              <div className="cell" />
            </div>
          )}
        </div>
      )}
    </section>
  );
}

const SORTS: [SortKey, string][] = [
  ['title', 'Name'],
  ['status', 'Status'],
  ['priority', 'Priority'],
  ['owner', 'Owner'],
  ['progress', 'Progress'],
  ['startDate', 'Start date'],
  ['dueDate', 'Due date'],
];

function SortSelect() {
  const [query, setQuery] = useQuery();
  const sort = readSort(query);
  return (
    <select className={`select sm facet-select${sort ? ' on' : ''}`} value={sort?.key ?? ''} onChange={(e) => setQuery(setParam(query, 'sort', e.target.value || null))} aria-label="Sort by">
      <option value="">Own order</option>
      {SORTS.map(([key, label]) => (
        <option key={key} value={key}>
          By {label.toLowerCase()}
        </option>
      ))}
    </select>
  );
}

const CELL_CLASS: Partial<Record<SortKey, string>> = { startDate: 'cell-start', dueDate: 'cell-due' };

function SortCell({ by, children }: { by: SortKey; children: string }) {
  return (
    <div className={`cell center ${CELL_CLASS[by] ?? `cell-${by}`}`}>
      <SortButton by={by}>{children}</SortButton>
    </div>
  );
}

/** Click a column's name to sort by it, again to turn it round, and once more for your own order. */
function SortButton({ by, children }: { by: SortKey; children: string }) {
  const [query, setQuery] = useQuery();
  const sort = readSort(query);
  const active = sort?.key === by;
  const next = !active ? by : sort.down ? null : `-${by}`;
  return (
    <button
      type="button"
      className={`sort-btn${active ? ' active' : ''}`}
      onClick={() => setQuery(setParam(query, 'sort', next))}
      title={next ? `Sort by ${children.toLowerCase()}` : 'Back to your own order'}
      aria-label={`${children}${active ? `, sorted ${sort.down ? 'down' : 'up'}` : ''}`}
    >
      {children}
      {active && (sort.down ? <ArrowDown size={12} aria-hidden="true" /> : <ArrowUp size={12} aria-hidden="true" />)}
    </button>
  );
}

/** Whether the task being dragged can go to a group. While the board is sorted, its place within one can't be chosen. */
function useDroppable(group: Group, sorted: boolean): () => boolean {
  const { tasks } = useDb();
  return () => dragging !== null && !(sorted && tasks.some((t) => t.id === dragging && t.groupId === group.id));
}

function TaskRow({ task, group, sorted }: { task: Task; group: Group; sorted: boolean }) {
  const { settings } = useDb();
  const droppable = useDroppable(group, sorted);
  const [over, setOver] = useState<'before' | 'after' | 'group' | null>(null);
  const rowRef = useRef<HTMLDivElement>(null);
  const menu = useAnchor();
  const today = todayKey();
  return (
    <div
      ref={rowRef}
      className={`trow task-row${isDone(settings, task) ? ' is-done' : ''}${over ? ` drop-${over}` : ''}`}
      onDragOver={(e) => {
        if (dragging === task.id || !droppable()) return;
        e.preventDefault();
        e.dataTransfer.dropEffect = 'move';
        const rect = e.currentTarget.getBoundingClientRect();
        setOver(sorted ? 'group' : e.clientY < rect.top + rect.height / 2 ? 'before' : 'after');
      }}
      onDragLeave={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setOver(null);
      }}
      onDrop={(e) => {
        e.preventDefault();
        const place = over === 'after' ? 'after' : 'before';
        setOver(null);
        if (dragging && dragging !== task.id && droppable()) moveTask(dragging, group.id, sorted ? null : task.id, place);
      }}
    >
      <div className="cell bar" />
      <div
        className="cell handle"
        draggable
        title={sorted ? 'Drag to another group. To choose the place in a group, go back to your own order.' : 'Drag to move'}
        onDragStart={(e) => {
          dragging = task.id;
          e.dataTransfer.effectAllowed = 'move';
          e.dataTransfer.setData('text/plain', task.title);
          if (rowRef.current) e.dataTransfer.setDragImage(rowRef.current, 24, 20);
        }}
        onDragEnd={() => {
          dragging = null;
        }}
      >
        <GripVertical size={15} aria-hidden="true" />
      </div>
      <TaskTitleCell task={task} />
      <StatusCell task={task} />
      <PriorityCell task={task} />
      <OwnerCell task={task} />
      <ProgressCell task={task} />
      <DateCell task={task} field="startDate" />
      <DateCell task={task} field="dueDate" />
      <div className="cell cell-actions">
        <button type="button" className="icon-btn sm reveal" onClick={menu.toggle} aria-label={`More actions for ${task.title}`}>
          <Ellipsis size={16} />
        </button>
        <Menu
          anchor={menu.anchor}
          onClose={menu.close}
          items={[
            { label: 'Open', icon: <Maximize2 size={15} />, onSelect: () => openTask(task.id) },
            {
              label: task.plannedFor === today ? 'Remove from today' : 'Plan for today',
              icon: <Sun size={15} />,
              onSelect: () => updateTask(task.id, { plannedFor: task.plannedFor === today ? null : today }),
            },
            { label: 'Move up', icon: <ArrowUp size={15} />, onSelect: () => nudgeTask(task.id, -1), disabled: sorted },
            { label: 'Move down', icon: <ArrowDown size={15} />, onSelect: () => nudgeTask(task.id, 1), disabled: sorted },
            { label: 'Duplicate', icon: <Copy size={15} />, onSelect: () => duplicateTask(task.id) },
            'separator',
            { label: 'Delete', icon: <Trash2 size={15} />, danger: true, onSelect: () => deleteTasks([task.id]) },
          ]}
        />
      </div>
    </div>
  );
}

function AddTaskRow({ group, sorted }: { group: Group; sorted: boolean }) {
  const droppable = useDroppable(group, sorted);
  const [title, setTitle] = useState('');
  const [over, setOver] = useState(false);
  const add = () => {
    const text = title.trim();
    if (!text) return;
    createTask({ projectId: group.projectId, groupId: group.id, title: text });
    setTitle('');
  };
  return (
    <div
      className={`trow add-task${over ? ' drop-before' : ''}`}
      onDragOver={(e) => {
        if (!droppable()) return;
        e.preventDefault();
        setOver(true);
      }}
      onDragLeave={() => setOver(false)}
      onDrop={(e) => {
        e.preventDefault();
        setOver(false);
        if (dragging && droppable()) moveTask(dragging, group.id, null);
      }}
    >
      <div className="cell bar faded" />
      <div className="cell handle" />
      <label className="cell add-cell">
        <Plus size={15} aria-hidden="true" />
        <input
          value={title}
          onChange={(e) => setTitle(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              e.preventDefault();
              add();
            }
          }}
          onBlur={add}
          placeholder="Add task"
          aria-label={`Add a task to ${group.name}`}
        />
      </label>
    </div>
  );
}

/** The share of each status in a group, as one thin stacked bar. */
function StatusBattery({ tasks }: { tasks: Task[] }) {
  const { settings } = useDb();
  if (!tasks.length) return <span className="battery empty" aria-hidden="true" />;
  const counts = settings.statuses
    .map((s) => ({ s, n: tasks.filter((t) => statusOf(settings, t.statusId).id === s.id).length }))
    .filter((x) => x.n > 0);
  const text = counts.map(({ s, n }) => `${s.name}: ${n}`).join(', ');
  return (
    <span className="battery" role="img" aria-label={`Status breakdown. ${text}`} title={text}>
      {counts.map(({ s, n }) => (
        <span key={s.id} style={{ flexGrow: n, background: fillOf(s.color) }} />
      ))}
    </span>
  );
}

// ---------- Kanban

function KanbanView({ projectId, groups, tasks }: { projectId: string; groups: Group[]; tasks: Task[] }) {
  const { settings } = useDb();
  const [overColumn, setOverColumn] = useState<string | null>(null);
  const groupById = new Map(groups.map((g) => [g.id, g]));
  return (
    <div className="kanban">
      {settings.statuses.map((status) => {
        const column = tasks.filter((t) => statusOf(settings, t.statusId).id === status.id);
        return (
          <section
            key={status.id}
            className={`kanban-col${overColumn === status.id ? ' over' : ''}`}
            style={toneOf(status.color)}
            aria-label={`${status.name}, ${column.length} tasks`}
            onDragOver={(e) => {
              if (!dragging) return;
              e.preventDefault();
              setOverColumn(status.id);
            }}
            onDragLeave={(e) => {
              if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setOverColumn(null);
            }}
            onDrop={(e) => {
              e.preventDefault();
              setOverColumn(null);
              if (dragging) updateTask(dragging, { statusId: status.id });
            }}
          >
            <header className="kanban-head">
              <ToneDot kind={status.kind ?? 'todo'} />
              <h3>{status.name}</h3>
              <span className="count">{column.length}</span>
            </header>
            <div className="kanban-cards">
              {column.map((t) => (
                <KanbanCard key={t.id} task={t} group={groupById.get(t.groupId)} />
              ))}
            </div>
            <KanbanAdd projectId={projectId} groupId={groups[0]?.id} statusId={status.id} />
          </section>
        );
      })}
    </div>
  );
}

function KanbanCard({ task, group }: { task: Task; group?: Group }) {
  const { settings } = useDb();
  const done = isDone(settings, task);
  const priority = priorityOf(settings, task.priorityId);
  const owner = ownerOf(settings, task.ownerId);
  const progress = effectiveProgress(settings, task);
  const tone = dueTone(task, done);
  return (
    <article
      className={`kcard${done ? ' is-done' : ''}`}
      style={group ? ({ '--line': fillOf(group.color) } as CSSProperties) : undefined}
      draggable
      onDragStart={(e) => {
        dragging = task.id;
        e.dataTransfer.effectAllowed = 'move';
        e.dataTransfer.setData('text/plain', task.title);
      }}
      onDragEnd={() => {
        dragging = null;
      }}
    >
      <button type="button" className="kcard-title" onClick={() => openTask(task.id)}>
        {task.title}
      </button>
      <div className="kcard-meta">
        {group && (
          <span className="kcard-group">
            <Dot color={group.color} size={8} />
            {group.name}
          </span>
        )}
        {priority && (
          <span className="mark" style={toneOf(priority.color)}>
            <LevelBars rank={priorityRank(settings, priority.id)} total={settings.priorities.length} />
            <span className="truncate">{priority.name}</span>
          </span>
        )}
        {owner && (
          <span className="mark">
            <Avatar name={owner.name} color={owner.color} />
            <span className="truncate">{owner.name}</span>
          </span>
        )}
        {task.dueDate && (
          <span className={`due${tone ? ` tone-${tone}` : ''}`}>
            <CalendarDays size={13} aria-hidden="true" /> {formatRelative(task.dueDate)}
          </span>
        )}
        <TaskBadges task={task} />
      </div>
      {progress > 0 && !done && (
        <div className="kcard-progress">
          <ProgressBar value={progress} size="sm" label={`Progress of ${task.title}`} />
          <span className="num">{progress}%</span>
        </div>
      )}
    </article>
  );
}

function KanbanAdd({ projectId, groupId, statusId }: { projectId: string; groupId?: string; statusId: string }) {
  const [adding, setAdding] = useState(false);
  const [title, setTitle] = useState('');
  const finish = () => {
    const text = title.trim();
    if (text) createTask({ projectId, groupId, statusId, title: text });
    setTitle('');
  };
  if (!adding) {
    return (
      <button type="button" className="kanban-add" onClick={() => setAdding(true)}>
        <Plus size={15} aria-hidden="true" /> Add task
      </button>
    );
  }
  return (
    <input
      className="input kanban-input"
      autoFocus
      value={title}
      onChange={(e) => setTitle(e.target.value)}
      onKeyDown={(e) => {
        if (e.key === 'Enter') {
          e.preventDefault();
          finish();
        } else if (e.key === 'Escape') {
          e.stopPropagation();
          setTitle('');
          setAdding(false);
        }
      }}
      onBlur={() => {
        finish();
        setAdding(false);
      }}
      placeholder="Task name, then Enter"
      aria-label="New task name"
    />
  );
}
