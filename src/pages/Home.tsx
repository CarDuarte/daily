import { ArrowRight, CircleCheck, FolderKanban, Plus, Sun, TriangleAlert } from 'lucide-react';
import { openNewProject } from '../actions';
import { BarList, ChartCard, ColumnChart, deltaOf, StackedBar, StatTile, type BarItem } from '../components/Charts';
import { WhoAreYou } from '../components/Accounts';
import { SubtaskLine } from '../components/Subtasks';
import { TaskLine } from '../components/TaskCells';
import { Dot, EmptyState, ProgressBar } from '../components/ui';
import { toneOf } from '../lib/colors';
import {
  addDays,
  diffDays,
  formatDate,
  formatLongDate,
  formatMinutes,
  formatRelativeInline,
  fromKey,
  greeting,
  isoToKey,
  startOfWeek,
  todayKey,
} from '../lib/dates';
import { finishedPerWeek, needsAttention, planned } from '../lib/insights';
import { byOrder, isDone, priorityRank, projectProgress, routineAppliesOn, statusOf } from '../lib/logic';
import { dueDatesOf, dueSubtasks } from '../lib/subtasks';
import { hrefOf } from '../router';
import { useDb, useMe } from '../state';

const MAX_PROJECT_BARS = 8;

export function HomePage() {
  const db = useDb();
  const me = useMe();
  const { settings } = db;
  const today = todayKey();
  const weekStart = startOfWeek(today, settings.weekStartsOn);
  const lastWeekStart = addDays(weekStart, -7);
  // Compare the week so far with the same stretch of last week.
  const lastWeekSameDay = addDays(lastWeekStart, diffDays(today, weekStart));

  const archived = new Set(db.projects.filter((p) => p.status === 'archived').map((p) => p.id));
  const open = db.tasks.filter((t) => !archived.has(t.projectId) && !isDone(settings, t));
  const overdue = open.filter((t) => dueDatesOf(t).some((date) => date < today));
  const activeProjects = db.projects
    .filter((p) => p.status === 'active')
    .sort((a, b) => Number(b.favorite) - Number(a.favorite) || byOrder(a, b));

  const completedBetween = (from: string, to: string) =>
    db.tasks.filter((t) => {
      if (!t.completedAt || !isDone(settings, t)) return false;
      const day = isoToKey(t.completedAt);
      return day >= from && day <= to;
    }).length;
  const minutesBetween = (from: string, to: string) =>
    db.activities.filter((a) => a.date >= from && a.date <= to).reduce((sum, a) => sum + a.minutes, 0);

  const doneThisWeek = completedBetween(weekStart, today);
  const doneLastWeek = completedBetween(lastWeekStart, lastWeekSameDay);
  const minutesThisWeek = minutesBetween(weekStart, today);
  const minutesLastWeek = minutesBetween(lastWeekStart, lastWeekSameDay);

  const minutesByDay = new Map<string, number>();
  for (const a of db.activities) minutesByDay.set(a.date, (minutesByDay.get(a.date) ?? 0) + a.minutes);
  const days = Array.from({ length: 14 }, (_, i) => addDays(today, i - 13));
  const columns = days.map((d) => ({
    key: d,
    label: String(fromKey(d).getDate()),
    detail: formatDate(d, true),
    value: (minutesByDay.get(d) ?? 0) / 60,
  }));

  // The time log only takes up room here for people who use it.
  const logsTime = db.activities.some((a) => a.date >= addDays(today, -60));
  const attention = needsAttention(db, me.id, today);
  const weeks = finishedPerWeek(db, today);
  const weekColumns = weeks.map(({ start, count }, i) => ({
    key: start,
    label: i % 2 === (weeks.length - 1) % 2 ? formatDate(start) : '',
    detail: start === weekStart ? 'This week so far' : `Week of ${formatDate(start)}`,
    value: count,
  }));

  const statusSegments = settings.statuses
    .filter((s) => s.kind !== 'done')
    .map((s) => ({
      key: s.id,
      label: s.name,
      color: s.color,
      value: open.filter((t) => statusOf(settings, t.statusId).id === s.id).length,
    }));

  const projectById = new Map(db.projects.map((p) => [p.id, p]));
  const weekMinutesByProject = new Map<string, number>();
  for (const a of db.activities) {
    if (a.date < weekStart || a.date > today) continue;
    weekMinutesByProject.set(a.projectId ?? '', (weekMinutesByProject.get(a.projectId ?? '') ?? 0) + a.minutes);
  }
  const ranked = [...weekMinutesByProject.entries()].sort((a, b) => b[1] - a[1]);
  const projectBars: BarItem[] = ranked.slice(0, MAX_PROJECT_BARS).map(([id, minutes]) => {
    const project = projectById.get(id);
    const name = project?.name ?? 'No project';
    return {
      key: id || 'none',
      text: name,
      value: minutes,
      label: (
        <>
          <Dot color={project?.color ?? 'gray'} size={8} />
          <span className="truncate">{name}</span>
        </>
      ),
    };
  });
  const rest = ranked.slice(MAX_PROJECT_BARS).reduce((sum, [, minutes]) => sum + minutes, 0);
  if (rest > 0) projectBars.push({ key: 'other', text: 'Other projects', value: rest, label: <span>Other projects</span> });

  const dueSoon = [...open.flatMap((task) => (task.dueDate ? [{ task, subtask: null, dueDate: task.dueDate }] : [])), ...dueSubtasks(open, settings)]
    .filter((d) => d.dueDate <= addDays(today, 7))
    .sort((a, b) => a.dueDate.localeCompare(b.dueDate) || priorityRank(settings, a.task.priorityId) - priorityRank(settings, b.task.priorityId))
    .slice(0, 8);

  const onPlan = planned(db);
  const plannedToday = db.tasks.filter((t) => t.plannedFor === today && onPlan(t));
  const plannedDone = plannedToday.filter((t) => isDone(settings, t)).length;
  const routinesToday = db.routines.filter((r) => routineAppliesOn(r, today));
  const routinesDone = routinesToday.filter((r) => db.routineChecks[today]?.includes(r.id)).length;
  const minutesToday = minutesByDay.get(today) ?? 0;
  const goal = settings.dailyGoalMinutes;
  const share = (part: number, whole: number) => (whole ? Math.min(100, Math.round((part / whole) * 100)) : 0);

  return (
    <div className="page">
      <header className="page-head">
        <div>
          <h1>{me.name ? `${greeting()}, ${me.name.split(' ')[0]}` : greeting()}</h1>
          <p className="page-sub">{formatLongDate(today)}</p>
        </div>
        <div className="page-actions">
          <a className="btn" href="#/today">
            <Sun size={15} aria-hidden="true" /> Plan today
          </a>
          <button type="button" className="btn primary" onClick={openNewProject}>
            <Plus size={15} aria-hidden="true" /> New project
          </button>
        </div>
      </header>

      <WhoAreYou />

      <div className="stat-row">
        <StatTile label="Active projects" value={String(activeProjects.length)} />
        <StatTile label="Open tasks" value={String(open.length)} />
        <StatTile
          label="Overdue"
          value={String(overdue.length)}
          note={
            overdue.length ? (
              <a href="#/work?due=overdue" className="tone-overdue">
                <TriangleAlert size={13} aria-hidden="true" /> Show in My work
              </a>
            ) : (
              'Nothing overdue'
            )
          }
        />
        <StatTile label="Done this week" value={String(doneThisWeek)} delta={deltaOf(doneThisWeek, doneLastWeek, String, 'last week')} />
        {logsTime && (
          <StatTile
            label="Time logged this week"
            value={formatMinutes(minutesThisWeek)}
            delta={deltaOf(minutesThisWeek, minutesLastWeek, formatMinutes, 'last week')}
          />
        )}
      </div>

      <div className="dash-grid">
        <section className="card span-2">
          <header className="card-head">
            <div>
              <h2>Project progress</h2>
              <p className="card-sub">Active projects</p>
            </div>
            <a className="btn ghost sm" href="#/projects">
              All projects
            </a>
          </header>
          {activeProjects.length ? (
            <ul className="progress-list">
              {activeProjects.map((p) => {
                const pct = projectProgress(p, db.tasks, settings);
                const tasks = db.tasks.filter((t) => t.projectId === p.id);
                const done = tasks.filter((t) => isDone(settings, t)).length;
                const late = p.dueDate !== null && p.dueDate < today;
                return (
                  <li key={p.id}>
                    <a className="progress-row" href={hrefOf({ page: 'project', id: p.id })} style={toneOf(p.color)}>
                      <span className="pr-name">
                        <span aria-hidden="true">{p.icon}</span>
                        <span className="truncate">{p.name}</span>
                      </span>
                      <ProgressBar value={pct} label={`Progress of ${p.name}`} />
                      <span className="num strong pr-pct">{pct}%</span>
                      <span className="muted small pr-count">
                        {done}/{tasks.length} tasks
                      </span>
                      <span className={`small pr-due ${late ? 'tone-overdue' : 'muted'}`}>
                        {p.dueDate ? `Due ${formatRelativeInline(p.dueDate)}` : ''}
                      </span>
                    </a>
                  </li>
                );
              })}
            </ul>
          ) : (
            <EmptyState
              icon={<FolderKanban size={28} />}
              title="No active projects"
              action={
                <button type="button" className="btn primary" onClick={openNewProject}>
                  <Plus size={15} aria-hidden="true" /> New project
                </button>
              }
            />
          )}
        </section>

        <section className="card">
          <header className="card-head">
            <div>
              <h2>Today</h2>
              <p className="card-sub">{formatDate(today, true)}</p>
            </div>
            <a className="btn ghost sm" href="#/today">
              Open
            </a>
          </header>
          <dl className="today-summary">
            <div>
              <dt>Planned tasks</dt>
              <dd>
                <ProgressBar value={share(plannedDone, plannedToday.length)} label="Planned tasks done" />
                <span className="num">
                  {plannedDone}/{plannedToday.length}
                </span>
              </dd>
            </div>
            <div>
              <dt>Routines</dt>
              <dd>
                <ProgressBar value={share(routinesDone, routinesToday.length)} label="Routines done" />
                <span className="num">
                  {routinesDone}/{routinesToday.length}
                </span>
              </dd>
            </div>
            <div>
              <dt>Time logged</dt>
              <dd>
                <ProgressBar value={share(minutesToday, goal)} label="Daily time goal" />
                <span className="num">{formatMinutes(minutesToday)}</span>
              </dd>
            </div>
          </dl>
          {plannedToday.length > 0 && (
            <div className="task-list compact">
              {plannedToday
                .filter((t) => !isDone(settings, t))
                .slice(0, 4)
                .map((t) => (
                  <TaskLine key={t.id} task={t} showDue={false} />
                ))}
            </div>
          )}
        </section>

        <section className="card span-2">
          <header className="card-head">
            <div>
              <h2>Needs attention</h2>
              <p className="card-sub">In all projects you can see</p>
            </div>
          </header>
          {attention.length ? (
            <ul className="attention">
              {attention.map((a) => (
                <li key={a.key}>
                  <a href={hrefOf({ page: a.page }, a.query)}>
                    <TriangleAlert size={15} aria-hidden="true" />
                    <span className="grow">{a.text}</span>
                    <ArrowRight size={15} aria-hidden="true" />
                  </a>
                </li>
              ))}
            </ul>
          ) : (
            <p className="muted small all-good">
              <CircleCheck size={15} aria-hidden="true" /> Nothing is overdue, stuck or forgotten.
            </p>
          )}
        </section>

        <ChartCard
          title="Open tasks by status"
          subtitle={`${open.length} open ${open.length === 1 ? 'task' : 'tasks'}`}
          table={{ columns: ['Status', 'Tasks'], rows: statusSegments.map((s) => [s.label, s.value]) }}
        >
          {open.length ? <StackedBar segments={statusSegments} /> : <p className="muted small">No open tasks.</p>}
        </ChartCard>

        <ChartCard
          title="Finished tasks"
          subtitle="Per week, last 12 weeks"
          table={{ columns: ['Week of', 'Finished'], rows: weeks.map((w) => [formatDate(w.start), w.count]) }}
        >
          <ColumnChart
            data={weekColumns}
            formatTick={String}
            formatValue={(n) => `${n} ${n === 1 ? 'task' : 'tasks'}`}
            highlightKey={weekStart}
            ariaLabel="Tasks finished per week over the last 12 weeks"
          />
        </ChartCard>

        <section className="card span-2">
          <header className="card-head">
            <div>
              <h2>Coming up</h2>
              <p className="card-sub">Overdue and due in the next 7 days</p>
            </div>
            <a className="btn ghost sm" href="#/work">
              My work
            </a>
          </header>
          {dueSoon.length ? (
            <div className="task-list">
              {dueSoon.map(({ task, subtask }) =>
                subtask ? <SubtaskLine key={`${task.id}/${subtask.id}`} task={task} subtask={subtask} /> : <TaskLine key={task.id} task={task} />,
              )}
            </div>
          ) : (
            <p className="muted small">Nothing due in the next week.</p>
          )}
        </section>

        {logsTime && (
          <>
            <ChartCard
              title="Time by project"
              subtitle="This week"
              table={{ columns: ['Project', 'Time'], rows: projectBars.map((b) => [b.text, formatMinutes(b.value)]) }}
            >
              {projectBars.length ? <BarList items={projectBars} format={formatMinutes} /> : <p className="muted small">No time logged this week yet.</p>}
            </ChartCard>

            <ChartCard
              className="span-2"
              title="Time logged"
              subtitle="Last 14 days, in hours"
              table={{ columns: ['Day', 'Time logged'], rows: columns.map((c) => [c.detail, formatMinutes(c.value * 60)]) }}
            >
              {columns.some((c) => c.value > 0) ? (
                <ColumnChart
                  data={columns}
                  formatTick={(h) => `${h}h`}
                  formatValue={(h) => formatMinutes(h * 60)}
                  highlightKey={today}
                  ariaLabel="Hours logged per day over the last 14 days"
                />
              ) : (
                <p className="muted small">No time logged in the last 14 days. The timer in the top bar is the quickest way to start.</p>
              )}
            </ChartCard>
          </>
        )}
      </div>
    </div>
  );
}
