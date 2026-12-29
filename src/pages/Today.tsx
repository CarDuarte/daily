import { useRef, useState, type CSSProperties, type ReactNode } from 'react';
import { CalendarDays, ChevronLeft, ChevronRight, Flame, Lightbulb, Play, Plus, Repeat, Search, StickyNote, Sun, Trash2, X } from 'lucide-react';
import {
  completedOn,
  createActivity,
  createTask,
  deleteActivity,
  openActivityDialog,
  openTask,
  setDayNote,
  startTimer,
  toast,
  toggleRoutine,
  updateTask,
  updateTasks,
} from '../actions';
import { CapturedTokens, fieldsOf, useCapture, useQuickProject } from '../components/QuickAdd';
import { BarList } from '../components/Charts';
import { RoutinesDialog } from '../components/Dialogs';
import { SubtaskLine } from '../components/Subtasks';
import { ProjectChip, TaskLine } from '../components/TaskCells';
import { AutoSaveText, CheckCircle, Dot, EmptyState, Popover, ProgressBar, useAnchor, useLocalState } from '../components/ui';
import { fillOf } from '../lib/colors';
import {
  addDays,
  formatLongDate,
  formatMinutes,
  formatRelative,
  formatRelativeInline,
  parseDuration,
  todayKey,
  weekday,
  WEEKDAY_NAMES,
} from '../lib/dates';
import { plain, wordsOf } from '../lib/filter';
import { planned, suggestForToday } from '../lib/insights';
import { byOrder, isDone, priorityRank, routineAppliesOn, routineStreak } from '../lib/logic';
import { isMine } from '../lib/people';
import { type DueSubtask, dueSubtasks } from '../lib/subtasks';
import { navigate } from '../router';
import { useDb, useMe } from '../state';
import type { Task } from '../types';

export function TodayPage({ date: routeDate }: { date: string | null }) {
  const db = useDb();
  const today = todayKey();
  const date = routeDate ?? today;
  const isToday = date === today;
  const [managingRoutines, setManagingRoutines] = useState(false);
  const picker = useRef<HTMLInputElement>(null);
  const go = (d: string) => navigate({ page: 'today', date: d === today ? null : d });

  return (
    <div className="page today-page">
      <header className="page-head">
        <div className="day-nav">
          <button type="button" className="icon-btn" aria-label="Previous day" onClick={() => go(addDays(date, -1))}>
            <ChevronLeft size={20} />
          </button>
          <div>
            <h1>{isToday ? 'Today' : formatRelative(date, today)}</h1>
            <p className="page-sub">{formatLongDate(date)}</p>
          </div>
          <button type="button" className="icon-btn" aria-label="Next day" onClick={() => go(addDays(date, 1))}>
            <ChevronRight size={20} />
          </button>
        </div>
        <div className="page-actions">
          {!isToday && (
            <a className="btn" href="#/today">
              <Sun size={15} aria-hidden="true" /> Back to today
            </a>
          )}
          <span className="date-jump">
            <button
              type="button"
              className="btn"
              onClick={() => {
                try {
                  picker.current?.showPicker();
                } catch {
                  picker.current?.focus();
                }
              }}
            >
              <CalendarDays size={15} aria-hidden="true" /> Go to a day
            </button>
            <input
              ref={picker}
              type="date"
              className="date-native"
              tabIndex={-1}
              aria-hidden="true"
              value={date}
              onChange={(e) => e.target.value && go(e.target.value)}
            />
          </span>
        </div>
      </header>

      <div className="today-grid">
        <div className="stack">
          <PlanCard date={date} />
          <RoutinesCard date={date} onManage={() => setManagingRoutines(true)} />
        </div>
        <div className="stack">
          <TimeLogCard date={date} />
          <section className="card">
            <header className="card-head">
              <h2>Notes</h2>
            </header>
            <AutoSaveText
              key={date}
              value={db.dayNotes[date] ?? ''}
              onSave={(text) => setDayNote(date, text)}
              placeholder="Wins, blockers, ideas: anything worth remembering about this day."
              label={`Notes for ${formatLongDate(date)}`}
              rows={6}
            />
          </section>
        </div>
      </div>
      {managingRoutines && <RoutinesDialog onClose={() => setManagingRoutines(false)} />}
    </div>
  );
}

// ---------- Plan

function PlanCard({ date }: { date: string }) {
  const db = useDb();
  const me = useMe();
  const { settings } = db;
  const isToday = date === todayKey();
  const archived = new Set(db.projects.filter((p) => p.status === 'archived').map((p) => p.id));
  const byPlan = (a: Task, b: Task) =>
    Number(isDone(settings, a)) - Number(isDone(settings, b)) ||
    priorityRank(settings, a.priorityId) - priorityRank(settings, b.priorityId) ||
    byOrder(a, b);

  const plans = db.tasks.filter(planned(db));
  const onDay = plans.filter((t) => t.plannedFor === date).sort(byPlan);
  const plannedIds = new Set(onDay.map((t) => t.id));
  const mine = (t: Task) => !isDone(settings, t) && !archived.has(t.projectId) && isMine(settings, t, me.id);
  const open = (t: Task) => !plannedIds.has(t.id) && mine(t);
  const left = isToday ? plans.filter((t) => !isDone(settings, t) && t.plannedFor! < date).sort(byPlan) : [];
  const leftIds = new Set(left.map((t) => t.id));
  const overdue = isToday ? db.tasks.filter((t) => open(t) && !leftIds.has(t.id) && t.dueDate !== null && t.dueDate < date).sort(byPlan) : [];
  const due = db.tasks.filter((t) => open(t) && !leftIds.has(t.id) && t.dueDate === date).sort(byPlan);
  const subtasks = dueSubtasks(db.tasks.filter(mine), settings).sort((a, b) => a.dueDate.localeCompare(b.dueDate));
  const overdueSubtasks = isToday ? subtasks.filter((s) => s.dueDate < date) : [];
  const subtasksDue = subtasks.filter((s) => s.dueDate === date);
  const suggested = isToday ? suggestForToday(db, me.id, date) : [];
  const finished = db.tasks.filter((t) => !plannedIds.has(t.id) && completedOn(t, settings, date) && isMine(settings, t, me.id));
  const estimated = onDay.filter((t) => !isDone(settings, t)).reduce((sum, t) => sum + (t.estimateHours ?? 0) * 60, 0);
  const goal = settings.dailyGoalMinutes;
  const plannedDone = onDay.filter((t) => isDone(settings, t)).length;
  const pct = onDay.length ? Math.round((plannedDone / onDay.length) * 100) : 0;

  return (
    <section className="card">
      <header className="card-head">
        <div>
          <h2>Plan</h2>
          <p className="card-sub">
            {onDay.length ? `${plannedDone} of ${onDay.length} planned tasks done` : 'What do you want to get done?'}
            {estimated > 0 && (
              <span className={goal && estimated > goal ? 'tone-overdue' : ''}>
                {' · '}
                {formatMinutes(estimated)} still to do{goal && estimated > goal ? `, more than your ${formatMinutes(goal)} day` : ''}
              </span>
            )}
          </p>
        </div>
        {onDay.length > 0 && (
          <div className="head-meter">
            <ProgressBar value={pct} label="Planned tasks done" />
            <span className="num">{pct}%</span>
          </div>
        )}
      </header>
      <QuickAdd date={date} />
      {onDay.length > 0 ? (
        <div className="task-list">
          {onDay.map((t) => (
            <TaskLine
              key={t.id}
              task={t}
              actions={
                <button
                  type="button"
                  className="icon-btn sm reveal"
                  title="Remove from this day"
                  aria-label={`Remove ${t.title} from this day`}
                  onClick={() => updateTask(t.id, { plannedFor: null })}
                >
                  <X size={14} />
                </button>
              }
            />
          ))}
        </div>
      ) : (
        <p className="muted small pad-y">Nothing planned yet. Add a task above, or pull in one that is due.</p>
      )}
      {left.length > 0 && (
        <TaskGroup
          title="Left from earlier days"
          tasks={left}
          date={date}
          action={
            <button type="button" className="btn ghost sm" onClick={() => updateTasks(left.map((t) => t.id), { plannedFor: date })}>
              <Sun size={13} aria-hidden="true" /> Plan {left.length === 1 ? 'it' : 'all'} for today
            </button>
          }
        />
      )}
      {overdue.length + overdueSubtasks.length > 0 && <TaskGroup title="Overdue" tone="overdue" tasks={overdue} subtasks={overdueSubtasks} date={date} />}
      {due.length + subtasksDue.length > 0 && <TaskGroup title={isToday ? 'Due today' : 'Due this day'} tasks={due} subtasks={subtasksDue} date={date} />}
      {suggested.length > 0 && (
        <div className="task-group suggestions">
          <h3 className="sub-head">
            <Lightbulb size={14} aria-hidden="true" /> Suggested
          </h3>
          <div className="task-list">
            {suggested.map(({ task, reasons }) => (
              <div key={task.id} className="suggestion">
                <button type="button" className="suggestion-title" onClick={() => openTask(task.id)}>
                  <span className="truncate">{task.title}</span>
                  <span className="muted small truncate">{reasons.join(' · ')}</span>
                </button>
                <button type="button" className="btn sm" onClick={() => updateTask(task.id, { plannedFor: date })} aria-label={`Plan ${task.title} for today`}>
                  <Sun size={13} aria-hidden="true" /> Plan
                </button>
              </div>
            ))}
          </div>
        </div>
      )}
      {finished.length > 0 && <TaskGroup title="Also finished" tasks={finished} date={date} canPlan={false} />}
    </section>
  );
}

function TaskGroup({
  title,
  tasks,
  subtasks = [],
  date,
  tone,
  canPlan = true,
  action,
}: {
  title: string;
  tasks: Task[];
  subtasks?: DueSubtask[];
  date: string;
  tone?: 'overdue';
  canPlan?: boolean;
  action?: ReactNode;
}) {
  return (
    <div className="task-group">
      <h3 className={`sub-head${tone ? ` tone-${tone}` : ''}`}>
        {title} <span className="count">{tasks.length + subtasks.length}</span>
        {action}
      </h3>
      <div className="task-list">
        {tasks.map((t) => (
          <TaskLine
            key={t.id}
            task={t}
            actions={
              canPlan ? (
                <button type="button" className="btn ghost sm reveal" onClick={() => updateTask(t.id, { plannedFor: date })}>
                  <Sun size={13} aria-hidden="true" /> Plan
                </button>
              ) : undefined
            }
          />
        ))}
        {subtasks.map(({ task, subtask }) => (
          <SubtaskLine key={`${task.id}/${subtask.id}`} task={task} subtask={subtask} />
        ))}
      </div>
    </div>
  );
}

function QuickAdd({ date }: { date: string }) {
  const db = useDb();
  const { text, captured, setText, keepAsText, reset } = useCapture();
  const pick = useAnchor();
  const projects = db.projects.filter((p) => p.status === 'active' || p.status === 'on_hold').sort(byOrder);
  const [projectId, chooseProject] = useQuickProject(projects);

  const add = () => {
    if (!captured.title) return;
    const target = captured.projectId ?? projectId;
    if (!target) {
      toast('Create a project first; new tasks need one.', 'error');
      return;
    }
    createTask({ ...fieldsOf(captured), projectId: target, plannedFor: date });
    reset();
  };

  return (
    <div className="quick-add">
      <form
        className="quick-add-form"
        onSubmit={(e) => {
          e.preventDefault();
          add();
        }}
      >
        <Plus size={16} aria-hidden="true" />
        <input value={text} onChange={(e) => setText(e.target.value)} placeholder="Add a task for this day" aria-label="New task for this day" />
        <select className="select sm" value={projectId} onChange={(e) => chooseProject(e.target.value)} aria-label="Project for the new task">
          {projects.map((p) => (
            <option key={p.id} value={p.id}>
              {p.icon} {p.name}
            </option>
          ))}
        </select>
        <button type="submit" className="btn primary sm" disabled={!captured.title}>
          Add
        </button>
      </form>
      <CapturedTokens captured={captured} onKeep={keepAsText} />
      <button type="button" className="btn ghost sm" onClick={pick.toggle} aria-expanded={Boolean(pick.anchor)}>
        <Search size={14} aria-hidden="true" /> Add an existing task
      </button>
      <Popover anchor={pick.anchor} onClose={pick.close} className="task-picker" label="Add an existing task">
        <TaskPicker date={date} onPicked={pick.close} />
      </Popover>
    </div>
  );
}

function TaskPicker({ date, onPicked }: { date: string; onPicked: () => void }) {
  const db = useDb();
  const [query, setQuery] = useState('');
  const words = wordsOf(query);
  const projectById = new Map(db.projects.map((p) => [p.id, p]));
  const candidates = db.tasks
    .filter(
      (t) =>
        !isDone(db.settings, t) &&
        t.plannedFor !== date &&
        projectById.get(t.projectId)?.status !== 'archived' &&
        words.every((word) => plain(t.title).includes(word)),
    )
    .sort(
      (a, b) =>
        (a.dueDate ?? '9999').localeCompare(b.dueDate ?? '9999') ||
        priorityRank(db.settings, a.priorityId) - priorityRank(db.settings, b.priorityId),
    )
    .slice(0, 12);
  return (
    <div className="picker">
      <input className="input" autoFocus value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search open tasks" aria-label="Search open tasks" />
      <ul className="picker-list">
        {candidates.map((t) => {
          const project = projectById.get(t.projectId);
          return (
            <li key={t.id}>
              <button
                type="button"
                onClick={() => {
                  updateTask(t.id, { plannedFor: date });
                  onPicked();
                }}
              >
                <span className="truncate">{t.title}</span>
                <span className="muted small truncate">
                  {project?.icon} {project?.name}
                  {t.dueDate ? ` · due ${formatRelativeInline(t.dueDate)}` : ''}
                </span>
              </button>
            </li>
          );
        })}
        {!candidates.length && <li className="muted small pad">No open tasks found.</li>}
      </ul>
    </div>
  );
}

// ---------- Routines

function RoutinesCard({ date, onManage }: { date: string; onManage: () => void }) {
  const db = useDb();
  const routines = db.routines.filter((r) => routineAppliesOn(r, date)).sort(byOrder);
  const checks = new Set(db.routineChecks[date] ?? []);
  const done = routines.filter((r) => checks.has(r.id)).length;
  const pct = routines.length ? Math.round((done / routines.length) * 100) : 0;
  return (
    <section className="card">
      <header className="card-head">
        <div>
          <h2>Routines</h2>
          <p className="card-sub">{routines.length ? `${done} of ${routines.length} done` : `Nothing scheduled on ${WEEKDAY_NAMES[weekday(date)]}s`}</p>
        </div>
        <div className="row-gap">
          {routines.length > 0 && (
            <div className="head-meter">
              <ProgressBar value={pct} label="Routines done" />
              <span className="num">{pct}%</span>
            </div>
          )}
          <button type="button" className="btn ghost sm" onClick={onManage}>
            <Repeat size={14} aria-hidden="true" /> Manage
          </button>
        </div>
      </header>
      {routines.length ? (
        <ul className="routine-list">
          {routines.map((r) => {
            const checked = checks.has(r.id);
            const streak = routineStreak(r, db.routineChecks, date);
            return (
              <li key={r.id} className={`routine${checked ? ' is-done' : ''}`}>
                <CheckCircle checked={checked} onChange={() => toggleRoutine(date, r.id)} label={checked ? `Uncheck ${r.name}` : `Check off ${r.name}`} />
                <Dot color={r.color} size={8} />
                <span className="grow">{r.name}</span>
                {streak > 1 && (
                  <span className="streak" title={`${streak} scheduled days in a row`}>
                    <Flame size={14} aria-hidden="true" />
                    {streak} days
                  </span>
                )}
              </li>
            );
          })}
        </ul>
      ) : (
        <EmptyState
          title="No routines for this day"
          action={
            <button type="button" className="btn sm" onClick={onManage}>
              <Plus size={14} aria-hidden="true" /> Add a routine
            </button>
          }
        >
          Routines are recurring activities, like checking backups or a daily walk.
        </EmptyState>
      )}
    </section>
  );
}

// ---------- Time log

function TimeLogCard({ date }: { date: string }) {
  const db = useDb();
  const entries = db.activities
    .filter((a) => a.date === date)
    .sort((a, b) => (a.startTime ?? '99:99').localeCompare(b.startTime ?? '99:99') || a.createdAt.localeCompare(b.createdAt));
  const total = entries.reduce((sum, a) => sum + a.minutes, 0);
  const goal = db.settings.dailyGoalMinutes;
  const pct = goal ? Math.min(100, Math.round((total / goal) * 100)) : 0;
  const projectById = new Map(db.projects.map((p) => [p.id, p]));

  const perProject = new Map<string, number>();
  for (const a of entries) perProject.set(a.projectId ?? '', (perProject.get(a.projectId ?? '') ?? 0) + a.minutes);
  const breakdown = [...perProject.entries()]
    .sort((a, b) => b[1] - a[1])
    .map(([id, minutes]) => {
      const project = projectById.get(id);
      return {
        key: id || 'none',
        text: project?.name ?? 'No project',
        value: minutes,
        label: (
          <>
            <Dot color={project?.color ?? 'gray'} size={8} />
            <span className="truncate">{project?.name ?? 'No project'}</span>
          </>
        ),
      };
    });

  return (
    <section className="card">
      <header className="card-head">
        <div>
          <h2>Time log</h2>
          <p className="card-sub">
            {formatMinutes(total)} logged{goal ? ` of a ${formatMinutes(goal)} goal` : ''}
          </p>
        </div>
        {goal > 0 && (
          <div className="head-meter">
            <ProgressBar value={pct} label="Daily time goal" />
            <span className="num">{pct}%</span>
          </div>
        )}
      </header>
      <LogForm date={date} />
      {entries.length ? (
        <ul className="log-list">
          {entries.map((a) => {
            const project = a.projectId ? projectById.get(a.projectId) : undefined;
            return (
              <li key={a.id} className="log-entry" style={{ '--stop': fillOf(project?.color ?? 'gray') } as CSSProperties}>
                <span className="log-time num">{a.startTime ?? '—'}</span>
                <span className="log-dur num">{formatMinutes(a.minutes)}</span>
                <button type="button" className="log-title" onClick={() => openActivityDialog({ activityId: a.id })}>
                  <span className="truncate">{a.title}</span>
                  {a.notes && <StickyNote size={13} aria-label="Has notes" />}
                </button>
                {project && <ProjectChip project={project} />}
                <button type="button" className="icon-btn sm reveal" aria-label={`Delete ${a.title}`} onClick={() => deleteActivity(a.id)}>
                  <Trash2 size={14} />
                </button>
              </li>
            );
          })}
        </ul>
      ) : (
        <p className="muted small pad-y">
          Nothing logged{date === todayKey() ? ' yet today' : ''}. Use the form above, or the timer at the top of the page.
        </p>
      )}
      {breakdown.length > 1 && (
        <div className="log-breakdown">
          <h3 className="sub-head">By project</h3>
          <BarList items={breakdown} format={formatMinutes} />
        </div>
      )}
    </section>
  );
}

function LogForm({ date }: { date: string }) {
  const db = useDb();
  const [title, setTitle] = useState('');
  const [duration, setDuration] = useState('');
  const [startTime, setStartTime] = useState('');
  const [savedProject, setSavedProject] = useLocalState('daily.log.project', '');
  const projects = db.projects.filter((p) => p.status === 'active' || p.status === 'on_hold').sort(byOrder);
  const projectId = projects.some((p) => p.id === savedProject) ? savedProject : '';
  const minutes = parseDuration(duration);
  const durationOk = minutes !== null && minutes > 0 && minutes <= 24 * 60;
  const valid = title.trim() !== '' && durationOk;
  const canTime = !db.timer && date === todayKey();

  return (
    <form
      className="log-form"
      onSubmit={(e) => {
        e.preventDefault();
        if (!valid || minutes === null) return;
        createActivity({ date, title: title.trim(), minutes, startTime: startTime || null, projectId: projectId || null });
        setTitle('');
        setDuration('');
        setStartTime('');
      }}
    >
      <input className="input log-what" value={title} onChange={(e) => setTitle(e.target.value)} placeholder="What did you work on?" aria-label="What did you work on?" />
      <select className="select sm" value={projectId} onChange={(e) => setSavedProject(e.target.value)} aria-label="Project">
        <option value="">No project</option>
        {projects.map((p) => (
          <option key={p.id} value={p.id}>
            {p.icon} {p.name}
          </option>
        ))}
      </select>
      <input className="input sm log-start" type="time" value={startTime} onChange={(e) => setStartTime(e.target.value)} aria-label="Start time (optional)" />
      <input
        className="input sm log-duration"
        value={duration}
        onChange={(e) => setDuration(e.target.value)}
        placeholder="1h30"
        aria-label="Duration, like 45m or 1h30"
        aria-invalid={duration !== '' && !durationOk}
      />
      <button type="submit" className="btn primary sm" disabled={!valid}>
        Log
      </button>
      <button
        type="button"
        className="btn ghost sm"
        disabled={!canTime}
        title={db.timer ? 'A timer is already running' : date !== todayKey() ? 'Timers run on today' : 'Start a timer instead'}
        onClick={() => {
          startTimer({ title: title.trim(), projectId: projectId || null, taskId: null });
          setTitle('');
        }}
      >
        <Play size={14} aria-hidden="true" /> Timer
      </button>
    </form>
  );
}
