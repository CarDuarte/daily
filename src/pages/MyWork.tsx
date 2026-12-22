import { useMemo, useState, type CSSProperties } from 'react';
import { ChevronDown, ChevronRight, ListTodo, Search } from 'lucide-react';
import { DateCell, OwnerCell, PriorityCell, ProgressCell, ProjectChip, StatusCell, TaskTitleCell } from '../components/TaskCells';
import { Dot, EmptyState, Segmented, useLocalState } from '../components/ui';
import { fillOf } from '../lib/colors';
import { addDays, startOfWeek, todayKey } from '../lib/dates';
import { byOrder, isDone, priorityRank, statusOf } from '../lib/logic';
import { useDb } from '../state';
import type { DB, Task } from '../types';

type GroupBy = 'due' | 'project' | 'status' | 'priority' | 'owner';

interface Section {
  key: string;
  title: string;
  color?: string;
  tasks: Task[];
}

export function MyWorkPage() {
  const db = useDb();
  const [query, setQuery] = useState('');
  const [projectFilter, setProjectFilter] = useLocalState('daily.work.project', 'all');
  const [groupBy, setGroupBy] = useLocalState<GroupBy>('daily.work.groupBy', 'due');
  const [showDone, setShowDone] = useLocalState('daily.work.showDone', false);
  const [collapsed, setCollapsed] = useState<Set<string>>(() => new Set());

  const projects = db.projects.filter((p) => p.status !== 'archived').sort(byOrder);
  const projectExists = projectFilter === 'all' || db.projects.some((p) => p.id === projectFilter);
  const activeFilter = projectExists ? projectFilter : 'all';
  const q = query.trim().toLowerCase();

  const sections = useMemo(() => {
    const archived = new Set(db.projects.filter((p) => p.status === 'archived').map((p) => p.id));
    const tasks = db.tasks.filter(
      (t) =>
        (activeFilter === 'all' ? !archived.has(t.projectId) : t.projectId === activeFilter) &&
        (showDone || !isDone(db.settings, t)) &&
        (!q || t.title.toLowerCase().includes(q) || t.tags.some((tag) => tag.toLowerCase().includes(q))),
    );
    return buildSections(db, tasks, groupBy);
  }, [db, activeFilter, showDone, q, groupBy]);

  const total = sections.reduce((sum, s) => sum + s.tasks.length, 0);
  const toggle = (key: string) =>
    setCollapsed((current) => {
      const next = new Set(current);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });

  return (
    <div className="page">
      <header className="page-head">
        <div>
          <h1>My work</h1>
          <p className="page-sub">All your tasks across projects, {showDone ? 'including' : 'without'} finished ones.</p>
        </div>
      </header>
      <div className="toolbar">
        <label className="toolbar-search">
          <Search size={15} aria-hidden="true" />
          <input type="search" value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Filter tasks" aria-label="Filter tasks" />
        </label>
        <select className="select sm" value={activeFilter} onChange={(e) => setProjectFilter(e.target.value)} aria-label="Project">
          <option value="all">All projects</option>
          {projects.map((p) => (
            <option key={p.id} value={p.id}>
              {p.icon} {p.name}
            </option>
          ))}
        </select>
        <Segmented
          value={groupBy}
          onChange={setGroupBy}
          label="Group by"
          options={[
            { value: 'due', label: 'Due date' },
            { value: 'project', label: 'Project' },
            { value: 'status', label: 'Status' },
            { value: 'priority', label: 'Priority' },
            { value: 'owner', label: 'Owner' },
          ]}
        />
        <label className="toggle">
          <input type="checkbox" checked={showDone} onChange={(e) => setShowDone(e.target.checked)} />
          Show done
        </label>
      </div>

      {total === 0 ? (
        <EmptyState icon={<ListTodo size={28} />} title={q ? 'No tasks match' : 'Nothing to do'}>
          {q ? 'Try a different filter.' : 'Tasks you add to any project show up here.'}
        </EmptyState>
      ) : (
        <div className="board-scroll">
          {sections.map((section) => {
            const isCollapsed = collapsed.has(section.key);
            return (
              <section
                key={section.key}
                className={`work-section${section.key === 'overdue' ? ' overdue' : ''}`}
                style={section.color ? ({ '--line': fillOf(section.color) } as CSSProperties) : undefined}
              >
                <h2 className="work-head">
                  <button type="button" className="work-toggle" aria-expanded={!isCollapsed} onClick={() => toggle(section.key)}>
                    {isCollapsed ? <ChevronRight size={16} aria-hidden="true" /> : <ChevronDown size={16} aria-hidden="true" />}
                    {section.color && <Dot color={section.color} />}
                    {section.title}
                    <span className="count">{section.tasks.length}</span>
                  </button>
                </h2>
                {!isCollapsed && (
                  <div className="table work-table">
                    <div className="wrow thead">
                      <div className="cell cell-name">Task</div>
                      <div className="cell cell-project">Project</div>
                      <div className="cell center cell-status">Status</div>
                      <div className="cell center cell-priority">Priority</div>
                      <div className="cell center cell-owner">Owner</div>
                      <div className="cell center cell-progress">Progress</div>
                      <div className="cell center cell-due">Due</div>
                    </div>
                    {section.tasks.map((t) => (
                      <WorkRow key={t.id} task={t} />
                    ))}
                  </div>
                )}
              </section>
            );
          })}
        </div>
      )}
    </div>
  );
}

function WorkRow({ task }: { task: Task }) {
  const db = useDb();
  const project = db.projects.find((p) => p.id === task.projectId);
  return (
    <div
      className={`wrow work-row${isDone(db.settings, task) ? ' is-done' : ''}`}
      style={project ? ({ '--stop': fillOf(project.color) } as CSSProperties) : undefined}
    >
      <TaskTitleCell task={task} />
      <div className="cell cell-project">{project && <ProjectChip project={project} />}</div>
      <StatusCell task={task} />
      <PriorityCell task={task} />
      <OwnerCell task={task} />
      <ProgressCell task={task} />
      <DateCell task={task} field="dueDate" />
    </div>
  );
}

function buildSections(db: DB, tasks: Task[], groupBy: GroupBy): Section[] {
  const { settings } = db;
  const byDue = (a: Task, b: Task) =>
    (a.dueDate ?? '9999').localeCompare(b.dueDate ?? '9999') ||
    priorityRank(settings, a.priorityId) - priorityRank(settings, b.priorityId) ||
    byOrder(a, b);
  const sorted = (list: Task[]) => [...list].sort(byDue);

  if (groupBy === 'project') {
    return db.projects
      .slice()
      .sort(byOrder)
      .map((p) => ({ key: p.id, title: `${p.icon} ${p.name}`, color: p.color, tasks: sorted(tasks.filter((t) => t.projectId === p.id)) }))
      .filter((s) => s.tasks.length);
  }
  if (groupBy === 'status') {
    return settings.statuses
      .map((s) => ({ key: s.id, title: s.name, color: s.color, tasks: sorted(tasks.filter((t) => statusOf(settings, t.statusId).id === s.id)) }))
      .filter((s) => s.tasks.length);
  }
  if (groupBy === 'priority') {
    const known = new Set(settings.priorities.map((p) => p.id));
    return [
      ...settings.priorities.map((p) => ({ key: p.id, title: p.name, color: p.color, tasks: tasks.filter((t) => t.priorityId === p.id) })),
      { key: 'none', title: 'No priority', tasks: tasks.filter((t) => !t.priorityId || !known.has(t.priorityId)) },
    ]
      .map((s) => ({ ...s, tasks: sorted(s.tasks) }))
      .filter((s) => s.tasks.length);
  }
  if (groupBy === 'owner') {
    const known = new Set(settings.people.map((p) => p.id));
    return [
      ...settings.people.map((p) => ({ key: p.id, title: p.name, color: p.color, tasks: tasks.filter((t) => t.ownerId === p.id) })),
      { key: 'none', title: 'No owner', tasks: tasks.filter((t) => !t.ownerId || !known.has(t.ownerId)) },
    ]
      .map((s) => ({ ...s, tasks: sorted(s.tasks) }))
      .filter((s) => s.tasks.length);
  }

  const today = todayKey();
  const tomorrow = addDays(today, 1);
  const weekEnd = addDays(startOfWeek(today, settings.weekStartsOn), 6);
  const nextWeekEnd = addDays(weekEnd, 7);
  const buckets: { key: string; title: string; test: (due: string) => boolean }[] = [
    { key: 'overdue', title: 'Overdue', test: (due) => due < today },
    { key: 'today', title: 'Today', test: (due) => due === today },
    { key: 'tomorrow', title: 'Tomorrow', test: (due) => due === tomorrow },
    { key: 'week', title: 'Later this week', test: (due) => due <= weekEnd },
    { key: 'next', title: 'Next week', test: (due) => due <= nextWeekEnd },
    { key: 'later', title: 'Later', test: () => true },
  ];
  const sections: Section[] = buckets.map((b) => ({ key: b.key, title: b.title, tasks: [] }));
  const noDate: Task[] = [];
  const done: Task[] = [];
  for (const t of tasks) {
    if (isDone(settings, t)) done.push(t);
    else if (!t.dueDate) noDate.push(t);
    else sections[buckets.findIndex((b) => b.test(t.dueDate!))].tasks.push(t);
  }
  done.sort((a, b) => (b.completedAt ?? '').localeCompare(a.completedAt ?? ''));
  return [
    ...sections.map((s) => ({ ...s, tasks: sorted(s.tasks) })),
    { key: 'none', title: 'No due date', tasks: sorted(noDate) },
    { key: 'done', title: 'Done', tasks: done },
  ].filter((s) => s.tasks.length);
}
