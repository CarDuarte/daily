import type { CSSProperties, ReactNode } from 'react';
import { CalendarClock, ListChecks, Maximize2, Paperclip, Repeat, StickyNote, Sun } from 'lucide-react';
import { openTask, setTaskDone, updateTask } from '../actions';
import { fillOf, toneOf } from '../lib/colors';
import { formatRelative, formatRelativeInline, todayKey } from '../lib/dates';
import { describeRepeat } from '../lib/repeat';
import { effectiveProgress, isDone, ownerOf, priorityOf, priorityRank, statusOf } from '../lib/logic';
import { hrefOf } from '../router';
import { useDb } from '../state';
import type { Project, Task } from '../types';
import { SelectBox } from './Selection';
import {
  Avatar,
  CheckCircle,
  DateButton,
  Dot,
  InlineText,
  LabelPicker,
  LevelBars,
  Pill,
  ProgressBar,
  ProgressSlider,
  ToneDot,
  useAnchor,
} from './ui';

export function dueTone({ dueDate }: { dueDate: string | null }, done: boolean, today = todayKey()): 'overdue' | 'today' | null {
  if (!dueDate || done) return null;
  if (dueDate < today) return 'overdue';
  return dueDate === today ? 'today' : null;
}

export function StatusCell({ task }: { task: Task }) {
  const { settings } = useDb();
  const { anchor, toggle, close } = useAnchor();
  const status = statusOf(settings, task.statusId);
  return (
    <div className="cell cell-label cell-status">
      <button
        type="button"
        className="label-cell"
        style={toneOf(status.color)}
        onClick={toggle}
        aria-haspopup="listbox"
        aria-expanded={Boolean(anchor)}
        aria-label={`Status: ${status.name}. Change status`}
      >
        <ToneDot kind={status.kind ?? 'todo'} />
        <span className="truncate">{status.name}</span>
      </button>
      <LabelPicker
        anchor={anchor}
        onClose={close}
        labels={settings.statuses}
        value={task.statusId}
        onPick={(id) => id && updateTask(task.id, { statusId: id })}
      />
    </div>
  );
}

export function PriorityCell({ task }: { task: Task }) {
  const { settings } = useDb();
  const { anchor, toggle, close } = useAnchor();
  const priority = priorityOf(settings, task.priorityId);
  return (
    <div className={`cell cell-label cell-priority${priority ? '' : ' is-empty'}`}>
      <button
        type="button"
        className={`label-cell plain${priority ? '' : ' empty'}`}
        style={priority ? toneOf(priority.color) : undefined}
        onClick={toggle}
        aria-haspopup="listbox"
        aria-expanded={Boolean(anchor)}
        aria-label={`Priority: ${priority?.name ?? 'none'}. Change priority`}
      >
        {priority && (
          <>
            <LevelBars rank={priorityRank(settings, priority.id)} total={settings.priorities.length} />
            <span className="truncate">{priority.name}</span>
          </>
        )}
      </button>
      <LabelPicker
        anchor={anchor}
        onClose={close}
        labels={settings.priorities}
        value={task.priorityId}
        noneLabel="No priority"
        onPick={(id) => updateTask(task.id, { priorityId: id })}
      />
    </div>
  );
}

export function OwnerCell({ task }: { task: Task }) {
  const { settings } = useDb();
  const { anchor, toggle, close } = useAnchor();
  const owner = ownerOf(settings, task.ownerId);
  return (
    <div className={`cell cell-label cell-owner${owner ? '' : ' is-empty'}`}>
      <button
        type="button"
        className={`label-cell plain${owner ? '' : ' empty'}`}
        onClick={toggle}
        aria-haspopup="listbox"
        aria-expanded={Boolean(anchor)}
        aria-label={`Owner: ${owner?.name ?? 'none'}. Change owner`}
      >
        {owner && (
          <>
            <Avatar name={owner.name} color={owner.color} />
            <span className="truncate">{owner.name}</span>
          </>
        )}
      </button>
      <LabelPicker
        anchor={anchor}
        onClose={close}
        labels={settings.people}
        value={task.ownerId}
        noneLabel="No owner"
        onPick={(id) => updateTask(task.id, { ownerId: id })}
      />
    </div>
  );
}

export function ProgressCell({ task }: { task: Task }) {
  const { settings } = useDb();
  return (
    <div className="cell cell-progress">
      <ProgressSlider
        value={effectiveProgress(settings, task)}
        label={`Progress of ${task.title}`}
        onCommit={(progress) => updateTask(task.id, { progress })}
      />
    </div>
  );
}

export function DateCell({ task, field }: { task: Task; field: 'startDate' | 'dueDate' }) {
  const { settings } = useDb();
  const tone = field === 'dueDate' ? dueTone(task, isDone(settings, task)) : null;
  return (
    <div className={`cell cell-date ${field === 'dueDate' ? 'cell-due' : 'cell-start'}${task[field] ? '' : ' is-empty'}`}>
      <DateButton
        value={task[field]}
        onChange={(v) => updateTask(task.id, field === 'dueDate' ? { dueDate: v } : { startDate: v })}
        tone={tone}
        placeholder=""
        label={field === 'dueDate' ? 'Due date' : 'Start date'}
      />
    </div>
  );
}

export function TaskBadges({ task }: { task: Task }) {
  const { settings } = useDb();
  return (
    <span className="badges">
      {task.subtasks.length > 0 && <SubtasksBadge task={task} done={isDone(settings, task)} />}
      {task.notes.trim() && (
        <span className="badge badge-notes" title="Has notes">
          <StickyNote size={13} aria-label="Has notes" />
        </span>
      )}
      {task.files.length > 0 && (
        <span className="badge" title={task.files.map((f) => f.name).join('\n')}>
          <Paperclip size={13} aria-label="Files" />
          {task.files.length}
        </span>
      )}
      {task.repeat && (
        <span className="badge" title={describeRepeat(task.repeat)}>
          <Repeat size={13} aria-label={describeRepeat(task.repeat)} />
        </span>
      )}
      {task.plannedFor === todayKey() && (
        <span className="badge" title="Planned for today">
          <Sun size={13} aria-label="Planned for today" />
        </span>
      )}
    </span>
  );
}

/** How many subtasks are done. Their dates only show here once one of them is due. */
function SubtasksBadge({ task: { subtasks }, done }: { task: Task; done: boolean }) {
  const finished = subtasks.filter((s) => s.done).length;
  const next = done ? undefined : subtasks.flatMap((s) => (s.dueDate && !s.done ? [s.dueDate] : [])).sort()[0];
  const tone = dueTone({ dueDate: next ?? null }, done);
  const summary = `${finished} of ${subtasks.length} subtasks done${next ? `, next one due ${formatRelativeInline(next)}` : ''}`;
  return (
    <span className={`badge${tone ? ` tone-${tone}` : ''}`} title={summary}>
      {tone ? <CalendarClock size={13} aria-label={tone === 'overdue' ? 'Subtask overdue' : 'Subtask due today'} /> : <ListChecks size={13} aria-hidden="true" />}
      {finished}/{subtasks.length}
    </span>
  );
}

/** `section` is where this row is, in a list that can have the same task in several. */
export function TaskTitleCell({ task, section }: { task: Task; section?: string }) {
  const { settings } = useDb();
  const done = isDone(settings, task);
  return (
    <div className="cell cell-title">
      <SelectBox task={task} section={section} />
      <CheckCircle
        checked={done}
        onChange={(v) => setTaskDone(task.id, v)}
        label={done ? `Mark ${task.title} as not done` : `Mark ${task.title} as done`}
      />
      <InlineText
        value={task.title}
        onSave={(title) => updateTask(task.id, { title })}
        className={`task-title${done ? ' is-done' : ''}`}
        label="task name"
      />
      <TaskBadges task={task} />
      {task.tags.length > 0 && (
        <span className="row-tags">
          {task.tags.map((t) => (
            <span key={t}>#{t}</span>
          ))}
        </span>
      )}
      <button type="button" className="open-btn" onClick={() => openTask(task.id)} aria-label={`Open ${task.title}`}>
        <Maximize2 size={13} aria-hidden="true" />
        <span>Open</span>
      </button>
    </div>
  );
}

export function ProjectChip({ project }: { project: Project }) {
  return (
    <a className="project-chip" href={hrefOf({ page: 'project', id: project.id })} onClick={(e) => e.stopPropagation()}>
      <Dot color={project.color} size={8} />
      <span>{project.name}</span>
    </a>
  );
}

/** A compact one-line task, for lists on the Home and Today pages. */
export function TaskLine({
  task,
  showProject = true,
  showDue = true,
  actions,
}: {
  task: Task;
  showProject?: boolean;
  showDue?: boolean;
  actions?: ReactNode;
}) {
  const db = useDb();
  const { settings } = db;
  const done = isDone(settings, task);
  const project = db.projects.find((p) => p.id === task.projectId);
  const status = statusOf(settings, task.statusId);
  const progress = effectiveProgress(settings, task);
  const tone = dueTone(task, done);
  return (
    <div className={`task-line${done ? ' is-done' : ''}`} style={project ? ({ '--stop': fillOf(project.color) } as CSSProperties) : undefined}>
      <CheckCircle
        checked={done}
        onChange={(v) => setTaskDone(task.id, v)}
        label={done ? `Mark ${task.title} as not done` : `Mark ${task.title} as done`}
      />
      <button type="button" className="task-line-title" onClick={() => openTask(task.id)}>
        {task.title}
      </button>
      <span className="task-line-meta">
        {showProject && project && <ProjectChip project={project} />}
        <Pill color={status.color} className={`sm ${status.kind ?? 'todo'}`}>
          {status.name}
        </Pill>
        <span className={`task-line-progress${progress > 0 && !done ? '' : ' rest'}`}>
          <ProgressBar value={progress} size="sm" label={`Progress of ${task.title}`} />
          <span className="num">{progress}%</span>
        </span>
        {showDue && task.dueDate && <span className={`due${tone ? ` tone-${tone}` : ''}`}>{formatRelative(task.dueDate)}</span>}
        {actions}
      </span>
    </div>
  );
}
