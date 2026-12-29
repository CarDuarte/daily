import { useMemo, useState, type CSSProperties } from 'react';
import { ChevronDown, ChevronRight, History, ListTodo } from 'lucide-react';
import { FilterBar, NoMatches } from '../components/FilterBar';
import { BulkBar, Selectable, SelectAll, SelectToggle } from '../components/Selection';
import { DateCell, OwnerCell, PriorityCell, ProgressCell, ProjectChip, StatusCell, TaskTitleCell } from '../components/TaskCells';
import { Dot, EmptyState, Segmented, useLocalState } from '../components/ui';
import { fillOf } from '../lib/colors';
import { addDays, startOfWeek, todayKey } from '../lib/dates';
import { isFiltering, matcher, readFilter, setParam, writeFilter } from '../lib/filter';
import { byOrder, isDone, priorityRank, statusOf } from '../lib/logic';
import { personOf } from '../lib/people';
import { IDLE_DAYS, toReview } from '../lib/review';
import { tagsByUse, underTags } from '../lib/tags';
import { hrefOf, useQuery } from '../router';
import { useDb, useMe } from '../state';
import type { DB, Task } from '../types';

const GROUPINGS = [
  { value: 'due', label: 'By due date' },
  { value: 'project', label: 'By project' },
  { value: 'status', label: 'By status' },
  { value: 'priority', label: 'By priority' },
  { value: 'owner', label: 'By owner' },
  { value: 'tag', label: 'By tag' },
] as const;
type GroupBy = (typeof GROUPINGS)[number]['value'];

interface Section {
  key: string;
  title: string;
  color?: string;
  tasks: Task[];
}

export function MyWorkPage() {
  const db = useDb();
  const account = useMe();
  const me = personOf(db.settings, account.id);
  const [query, setQuery] = useQuery();
  const [usualGrouping, setUsualGrouping] = useLocalState<GroupBy>('daily.work.groupBy', 'due');
  const [collapsed, setCollapsed] = useState<Set<string>>(() => new Set());

  // Grouping and finished tasks are part of the address too, so a saved view brings them back.
  const params = new URLSearchParams(query);
  const groupBy = GROUPINGS.find((g) => g.value === params.get('group'))?.value ?? usualGrouping;
  const filter = useMemo(() => readFilter(query), [query]);
  const showDone = params.has('done') || filter.picked.status.some((id) => statusOf(db.settings, id).kind === 'done');

  const { shown, visible } = useMemo(() => {
    const archived = new Set(db.projects.filter((p) => p.status === 'archived').map((p) => p.id));
    const inScope = db.tasks.filter((t) => !archived.has(t.projectId) && (showDone || !isDone(db.settings, t)));
    return { visible: inScope, shown: inScope.filter(matcher(filter, db.settings)) };
  }, [db, filter, showDone]);
  // Tags stay in the order they have when you choose the list. Otherwise finishing a task could move
  // the section you are working in.
  const tags = useMemo(() => tagsByUse(shown), [filter, showDone, groupBy]);
  const sections = useMemo(() => buildSections(db, shown, groupBy, tags), [db, shown, groupBy, tags]);

  const rows = sections.filter((s) => !collapsed.has(s.key)).flatMap((s) => s.tasks.map((t) => ({ id: t.id, section: s.key })));
  const review = useMemo(() => toReview(db, account.id, todayKey()).length, [db, account.id]);
  const onlyMine = me !== null && filter.picked.owner.length === 1 && filter.picked.owner[0] === me.id;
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
          <p className="page-sub">
            Tasks from all projects, {showDone ? 'including' : 'without'} finished ones.
            {groupBy === 'tag' && ' One with several tags is under each of them.'}
          </p>
        </div>
        <div className="page-actions">
          {me && (
            <Segmented
              value={onlyMine ? 'mine' : 'all'}
              onChange={(v) => setQuery(writeFilter(query, { ...filter, picked: { ...filter.picked, owner: v === 'mine' ? [me.id] : [] } }))}
              label="Whose tasks"
              options={[
                { value: 'all', label: 'Everyone’s' },
                { value: 'mine', label: 'Mine' },
              ]}
            />
          )}
          {review > 0 && (
            <a className="btn" href={hrefOf({ page: 'review' })} title={`Go through open tasks untouched for ${IDLE_DAYS} days or more, one at a time`}>
              <History size={15} aria-hidden="true" /> Review <span className="count">{review}</span>
            </a>
          )}
        </div>
      </header>
      <div className="toolbar">
        <FilterBar tasks={visible} facets={['status', 'priority', 'owner', 'tag', 'project']} extra={params.has('group') ? '' : `group=${groupBy}`} />
        <span className="spacer" />
        <SelectToggle />
        <select
          className="select sm"
          value={groupBy}
          aria-label="Group tasks"
          onChange={(e) => {
            setUsualGrouping(e.target.value as GroupBy);
            setQuery(setParam(query, 'group', null));
          }}
        >
          {GROUPINGS.map((g) => (
            <option key={g.value} value={g.value}>
              {g.label}
            </option>
          ))}
        </select>
        <label className="toggle">
          <input type="checkbox" checked={showDone} onChange={(e) => setQuery(setParam(query, 'done', e.target.checked ? '1' : null))} />
          Show done
        </label>
      </div>

      {!sections.length ? (
        isFiltering(filter) ? (
          <NoMatches>{showDone ? undefined : 'Nothing unfinished fits the filters above.'}</NoMatches>
        ) : (
          <EmptyState icon={<ListTodo size={28} />} title="Nothing to do">
            Tasks you add to any project show up here.
          </EmptyState>
        )
      ) : (
        <Selectable rows={rows}>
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
                    {!isCollapsed && <SelectAll ids={section.tasks.map((t) => t.id)} name={section.title} />}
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
                        <WorkRow key={t.id} task={t} section={section.key} />
                      ))}
                    </div>
                  )}
                </section>
              );
            })}
          </div>
          <BulkBar />
        </Selectable>
      )}
    </div>
  );
}

function WorkRow({ task, section }: { task: Task; section: string }) {
  const db = useDb();
  const project = db.projects.find((p) => p.id === task.projectId);
  return (
    <div
      className={`wrow work-row${isDone(db.settings, task) ? ' is-done' : ''}`}
      style={project ? ({ '--stop': fillOf(project.color) } as CSSProperties) : undefined}
    >
      <TaskTitleCell task={task} section={section} />
      <div className="cell cell-project">{project && <ProjectChip project={project} />}</div>
      <StatusCell task={task} />
      <PriorityCell task={task} />
      <OwnerCell task={task} />
      <ProgressCell task={task} />
      <DateCell task={task} field="dueDate" />
    </div>
  );
}

function buildSections(db: DB, tasks: Task[], groupBy: GroupBy, tags: string[]): Section[] {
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
  if (groupBy === 'tag') {
    return underTags(tasks, tags).map(({ tag, tasks: tagged }) => ({ key: tag === null ? 'none' : `#${tag}`, title: tag === null ? 'No tags' : `#${tag}`, tasks: sorted(tagged) }));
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
