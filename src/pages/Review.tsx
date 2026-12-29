// Open tasks that nothing happened on for a while, one at a time, to decide what becomes of each.

import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type MouseEvent, type ReactNode } from 'react';
import { CalendarDays, CircleCheck, CircleDot, ExternalLink, History, Hourglass, Maximize2, Sun, Trash2 } from 'lucide-react';
import { historyAtom, keepTask, openTask, removeTasks, sayReviewed, setTaskDone, updateTask } from '../actions';
import { SharedMark } from '../components/Accounts';
import { usePageKeys } from '../components/Shortcuts';
import { dueTone, TaskBadges } from '../components/TaskCells';
import { Avatar, EmptyState, LabelPicker, LevelBars, Pill, Popover, ProgressBar, useAnchor } from '../components/ui';
import { fillOf, toneOf } from '../lib/colors';
import { addDays, formatDate, formatRelativeInline, formatTimestamp, isDateKey, isoToKey, startOfWeek, todayKey } from '../lib/dates';
import { linksIn } from '../lib/insights';
import { isDone, ownerOf, priorityOf, priorityRank, statusOf } from '../lib/logic';
import { IDLE_DAYS, idleDays, KEEP_DAYS, toReview } from '../lib/review';
import { hrefOf } from '../router';
import { useAtom, useDb, useMe } from '../state';
import type { Task } from '../types';

export function ReviewPage() {
  const db = useDb();
  const me = useMe();
  const queue = toReview(db, me.id, todayKey());
  const task = useCurrent(queue);
  const left = task && !queue.includes(task) ? queue.length + 1 : queue.length;
  const [atStart] = useState(left);

  useEffect(() => {
    document.getElementById('main')?.scrollTo(0, 0);
  }, [task?.id]);

  return (
    <div className="page review-page">
      <header className="page-head">
        <div>
          <h1>Review</h1>
          <p className="page-sub">
            Untouched for {IDLE_DAYS} days or more, longest first. What you keep comes back in {KEEP_DAYS} days.
          </p>
        </div>
        {task && (
          <div className="review-left">
            <ProgressBar value={atStart ? ((atStart - left) / atStart) * 100 : 0} label="Reviewed on this visit" />
            <strong className="num">{left} left</strong>
          </div>
        )}
      </header>
      <p className="sr-only" role="status">
        {task ? `${task.title}. ${left} left.` : 'Nothing left to review.'}
      </p>
      {task ? (
        <div className="review">
          <ReviewTask key={task.id} task={task} last={left === 1} />
          <ReviewActions task={task} />
        </div>
      ) : (
        <EmptyState
          icon={<CircleCheck size={28} />}
          title="Nothing left to review"
          action={
            <a className="btn" href={hrefOf({ page: 'work' })}>
              Go to My work
            </a>
          }
        >
          An open task shows up here when nothing happened on it for {IDLE_DAYS} days, unless it is planned or due today or later.
        </EmptyState>
      )}
    </div>
  );
}

/**
 * The task on the screen: the first in the queue. It stays until you take a step or take one back,
 * so when someone else changes it meanwhile, no other task takes its place under your hands.
 */
function useCurrent(queue: Task[]): Task | undefined {
  const { settings, tasks } = useDb();
  const history = useAtom(historyAtom); // A new one with every step, undo and redo.
  const [held, hold] = useState({ history, id: queue[0]?.id });
  const stays = held.history === history ? tasks.find((t) => t.id === held.id && !isDone(settings, t)) : undefined;
  const current = stays ?? queue[0];
  if (held.history !== history || held.id !== current?.id) hold({ history, id: current?.id });
  return current;
}

// ---------- the task

function ReviewTask({ task, last }: { task: Task; last: boolean }) {
  const { settings, projects } = useDb();
  const today = todayKey();
  const project = projects.find((p) => p.id === task.projectId);
  const status = statusOf(settings, task.statusId);
  const priority = priorityOf(settings, task.priorityId);
  const owner = ownerOf(settings, task.ownerId);
  const tone = dueTone(task, false, today);
  const days = idleDays(task, today);
  return (
    <article className={`card review-task${last ? ' last' : ''}`} style={{ '--stop': fillOf(project?.color ?? 'gray') } as CSSProperties}>
      <div className="review-from">
        {project && (
          <a className="crumb" href={hrefOf({ page: 'project', id: project.id })}>
            <span aria-hidden="true">{project.icon}</span>
            {project.name}
          </a>
        )}
        {project && <SharedMark project={project} />}
        <span className="review-age" title={formatTimestamp(task.updatedAt)}>
          <History size={14} aria-hidden="true" />
          Last touched {days > 1 ? `${formatDate(isoToKey(task.updatedAt))}, ${days} days ago` : formatRelativeInline(isoToKey(task.updatedAt), today)}
        </span>
      </div>
      <h2 className="review-title">{task.title}</h2>
      <div className="review-facts">
        <Pill color={status.color} className={status.kind ?? 'todo'}>
          {status.name}
        </Pill>
        {priority && (
          <span className="mark" style={toneOf(priority.color)}>
            <LevelBars rank={priorityRank(settings, priority.id)} total={settings.priorities.length} />
            {priority.name}
          </span>
        )}
        {owner && (
          <span className="mark">
            <Avatar name={owner.name} color={owner.color} />
            {owner.name}
          </span>
        )}
        {task.dueDate && <span className={`due${tone ? ` tone-${tone}` : ''}`}>Due {formatRelativeInline(task.dueDate, today)}</span>}
        {(task.subtasks.length > 0 || task.files.length > 0 || task.repeat) && <TaskBadges task={task} />}
        {task.tags.length > 0 && (
          <span className="review-tags">
            {task.tags.map((t) => (
              <span key={t}>#{t}</span>
            ))}
          </span>
        )}
      </div>
      {task.notes.trim() ? <p className="review-notes">{task.notes.trim()}</p> : <p className="review-notes empty">No notes</p>}
      {linksIn(task.notes).map((url) => (
        <a key={url} className="note-link truncate" href={url} target="_blank" rel="noreferrer">
          <ExternalLink size={13} aria-hidden="true" /> {url.replace(/^https?:\/\//, '')}
        </a>
      ))}
    </article>
  );
}

// ---------- what to do with it

interface Action {
  /** Pressing it does the same as the button. Named as in KeyboardEvent.key. */
  key: string;
  label: string;
  /** For the bar on phones, where there is less room. */
  short?: string;
  icon: ReactNode;
  run: (e: MouseEvent<HTMLElement>) => void;
  look?: 'primary' | 'danger';
  /** Set when it opens a list to choose from. */
  open?: boolean;
}

/** Clicks sooner than this after a task appeared were meant for the one before it. */
const UNSEEN_MS = 400;

function ReviewActions({ task }: { task: Task }) {
  const { settings } = useDb();
  const today = todayKey();
  const { id } = task;
  const due = useAnchor();
  const status = useAnchor();
  const bar = useRef<HTMLDivElement>(null);
  const shownAt = useRef(0);
  useChoosing(due.anchor);
  useChoosing(status.anchor);

  useLayoutEffect(() => {
    shownAt.current = performance.now();
    due.close();
    status.close();
  }, [id, due.close, status.close]);

  usePageKeys((key) => {
    const button = [...(bar.current?.querySelectorAll('button') ?? [])].find((b) => b.getAttribute('aria-keyshortcuts')?.toLowerCase() === key);
    button?.click();
    return Boolean(button);
  });

  const icon = { size: 18, 'aria-hidden': true } as const;
  const actions: Action[] = [
    { key: 'K', label: 'Keep for now', icon: <Hourglass {...icon} />, look: 'primary', run: () => sayReviewed(task, 'is kept for now.', keepTask(id)) },
    { key: 'T', label: 'Plan for today', short: 'Today', icon: <Sun {...icon} />, run: () => sayReviewed(task, 'is planned for today.', updateTask(id, { plannedFor: today })) },
    { key: 'M', label: 'Mark as done', short: 'Done', icon: <CircleCheck {...icon} />, run: () => sayReviewed(task, 'is done.', setTaskDone(id, true)) },
    { key: 'D', label: 'Set a due date', short: 'Due date', icon: <CalendarDays {...icon} />, run: due.toggle, open: Boolean(due.anchor) },
    { key: 'S', label: 'Change the status', short: 'Status', icon: <CircleDot {...icon} />, run: status.toggle, open: Boolean(status.anchor) },
    { key: 'O', label: 'Open the full task', short: 'Open', icon: <Maximize2 {...icon} />, run: () => openTask(id) },
    { key: 'Delete', label: 'Delete', icon: <Trash2 {...icon} />, look: 'danger', run: () => sayReviewed(task, 'is deleted.', removeTasks([id])) },
  ];

  return (
    <div ref={bar} className="card review-actions" role="group" aria-label={`What to do with ${task.title}`}>
      {actions.map(({ key, label, short = label, icon, run, look = '', open }) => (
        <button
          key={key}
          type="button"
          className={`menu-item review-action ${look}`}
          aria-label={label}
          aria-keyshortcuts={key}
          aria-expanded={open}
          onClick={(e) => performance.now() - shownAt.current > UNSEEN_MS && run(e)}
        >
          {icon}
          <span className="long">{label}</span>
          <span className="short">{short}</span>
          <kbd className="kbd" aria-hidden="true">
            {key === 'Delete' ? 'Del' : key}
          </kbd>
        </button>
      ))}
      <Popover anchor={due.anchor} onClose={due.close} label="Due date" className="menu">
        <DueChoices
          today={today}
          clearable={task.dueDate !== null}
          onPick={(dueDate) => {
            due.close();
            sayReviewed(task, dueDate ? `is due ${formatRelativeInline(dueDate, today)}.` : 'has no due date now.', updateTask(id, { dueDate }));
          }}
        />
      </Popover>
      <LabelPicker
        anchor={status.anchor}
        onClose={status.close}
        labels={settings.statuses}
        value={statusOf(settings, task.statusId).id}
        onPick={(statusId) => statusId && sayReviewed(task, `is now ${statusOf(settings, statusId).name}.`, updateTask(id, { statusId }))}
      />
    </div>
  );
}

/** Puts the focus in a list that opened, for choosing with the arrow keys and Enter, and back on its button after. */
function useChoosing(anchor: HTMLElement | null) {
  useEffect(() => {
    if (!anchor) return;
    const choices = () => [...document.querySelectorAll<HTMLElement>('.popover :is(button, input):not(:disabled)')];
    const all = choices();
    (all.find((c) => c.matches('[aria-selected="true"]')) ?? all[0])?.focus();
    const onKey = (e: KeyboardEvent) => {
      const step = e.key === 'ArrowDown' ? 1 : e.key === 'ArrowUp' ? -1 : 0;
      const now = choices();
      const at = now.indexOf(e.target as HTMLElement);
      if (!step || at < 0 || e.target instanceof HTMLInputElement) return;
      e.preventDefault();
      now[(at + step + now.length) % now.length].focus();
    };
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('keydown', onKey);
      if (document.activeElement === document.body) anchor.focus();
    };
  }, [anchor]);
}

function DueChoices({ today, clearable, onPick }: { today: string; clearable: boolean; onPick: (date: string | null) => void }) {
  const [day, setDay] = useState('');
  const near: [string, string][] = [
    ['Today', today],
    ['Tomorrow', addDays(today, 1)],
    ['Next Monday', addDays(startOfWeek(today, 1), 7)],
    ['In 30 days', addDays(today, 30)],
  ];
  return (
    <form
      className="bulk-menu"
      onSubmit={(e) => {
        e.preventDefault();
        if (isDateKey(day)) onPick(day);
      }}
    >
      {near.map(([label, date]) => (
        <button key={label} type="button" className="menu-item" onClick={() => onPick(date)}>
          <span className="grow">{label}</span>
          <span className="muted small">{formatDate(date, true)}</span>
        </button>
      ))}
      {clearable && (
        <button type="button" className="menu-item" onClick={() => onPick(null)}>
          No due date
        </button>
      )}
      {/* With a button of its own: some phones fill in a day as soon as the calendar opens. */}
      <div className="field pad">
        <span aria-hidden="true">Another day</span>
        <span className="review-day">
          <input className="input sm grow" type="date" aria-label="Another day" value={day} onChange={(e) => setDay(e.target.value)} />
          <button type="submit" className="btn sm" disabled={!isDateKey(day)}>
            Set
          </button>
        </span>
      </div>
    </form>
  );
}
