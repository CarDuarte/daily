import { useEffect, useState, type CSSProperties } from 'react';
import { createPortal } from 'react-dom';
import { Copy, Ellipsis, ExternalLink, Play, Plus, Sun, Trash2, X } from 'lucide-react';
import {
  deleteTasks,
  duplicateTask,
  moveTask,
  moveTaskToProject,
  openActivityDialog,
  openTask,
  setTaskDone,
  startTimer,
  toast,
  updateTask,
} from '../actions';
import { fillOf, toneOf } from '../lib/colors';
import { formatDate, formatMinutes, formatTimestamp, todayKey } from '../lib/dates';
import { newId } from '../lib/ids';
import { linksIn } from '../lib/insights';
import { byOrder, effectiveProgress, isDone, ownerOf, priorityOf, priorityRank, statusOf } from '../lib/logic';
import { describeRepeat, repeatFrom } from '../lib/repeat';
import { hrefOf } from '../router';
import { openTaskAtom, sessionAtom, useAtom, useDb } from '../state';
import type { Repeat, Subtask, Task } from '../types';
import { FilesSection, useFileDrop } from './Files';
import { TagSuggestions } from './Selection';
import { dueTone } from './TaskCells';
import {
  AutoSaveText,
  Avatar,
  CheckCircle,
  DateButton,
  InlineText,
  LabelPicker,
  LevelBars,
  Menu,
  ProgressSlider,
  ToneDot,
  useAnchor,
  useEscape,
} from './ui';

export function TaskDrawer() {
  const id = useAtom(openTaskAtom);
  return id ? <TaskPanel key={id} id={id} /> : null;
}

function TaskPanel({ id }: { id: string }) {
  const db = useDb();
  const task = db.tasks.find((t) => t.id === id);
  const close = () => openTask(null);
  useEscape(close);
  useEffect(() => {
    if (!task) openTask(null);
  }, [task]);
  if (!task) return null;
  return createPortal(
    <div
      className="drawer-layer"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) close();
      }}
    >
      <TaskDetails task={task} onClose={close} />
    </div>,
    document.body,
  );
}

function TaskDetails({ task, onClose }: { task: Task; onClose: () => void }) {
  const db = useDb();
  const session = useAtom(sessionAtom);
  const { settings } = db;
  const today = todayKey();
  const done = isDone(settings, task);
  const status = statusOf(settings, task.statusId);
  const priority = priorityOf(settings, task.priorityId);
  const owner = ownerOf(settings, task.ownerId);
  const project = db.projects.find((p) => p.id === task.projectId);
  const groups = db.groups.filter((g) => g.projectId === task.projectId).sort(byOrder);
  const group = groups.find((g) => g.id === task.groupId);
  const projects = db.projects.filter((p) => p.status !== 'archived' || p.id === task.projectId).sort(byOrder);
  const logged = db.activities
    .filter((a) => a.taskId === task.id)
    .sort((a, b) => b.date.localeCompare(a.date) || (b.startTime ?? '').localeCompare(a.startTime ?? ''));
  const loggedMinutes = logged.reduce((sum, a) => sum + a.minutes, 0);
  const subDone = task.subtasks.filter((s) => s.done).length;
  const statusPicker = useAnchor();
  const priorityPicker = useAnchor();
  const ownerPicker = useAnchor();
  const menu = useAnchor();
  const { dropping, target } = useFileDrop(task.id);

  return (
    <aside
      className={`drawer${dropping ? ' dropping' : ''}`}
      {...target}
      role="dialog"
      aria-modal="true"
      aria-label={`Task details: ${task.title}`}
      style={group ? ({ '--line': fillOf(group.color) } as CSSProperties) : undefined}
    >
      <header className="drawer-head">
        <div className="crumbs">
          {project && (
            <a className="crumb" href={hrefOf({ page: 'project', id: project.id })} onClick={onClose}>
              <span aria-hidden="true">{project.icon}</span>
              {project.name}
            </a>
          )}
          <span className="crumb-sep" aria-hidden="true">
            /
          </span>
          <select
            className="crumb-select"
            value={task.groupId}
            onChange={(e) => moveTask(task.id, e.target.value, null)}
            aria-label="Group"
          >
            {groups.map((g) => (
              <option key={g.id} value={g.id}>
                {g.name}
              </option>
            ))}
          </select>
        </div>
        <div className="drawer-tools">
          <button type="button" className="icon-btn" onClick={menu.toggle} aria-label="More task actions">
            <Ellipsis size={18} />
          </button>
          <button type="button" className="icon-btn" onClick={onClose} aria-label="Close task details">
            <X size={18} />
          </button>
        </div>
        <Menu
          anchor={menu.anchor}
          onClose={menu.close}
          items={[
            {
              label: task.plannedFor === today ? 'Remove from today' : 'Plan for today',
              icon: <Sun size={15} />,
              onSelect: () => updateTask(task.id, { plannedFor: task.plannedFor === today ? null : today }),
            },
            {
              label: 'Duplicate',
              icon: <Copy size={15} />,
              onSelect: () => {
                const copy = duplicateTask(task.id);
                if (copy) {
                  openTask(copy.id);
                  toast('Task duplicated.');
                }
              },
            },
            'separator',
            { label: 'Delete task', icon: <Trash2 size={15} />, danger: true, onSelect: () => deleteTasks([task.id]) },
          ]}
        />
      </header>

      <div className="drawer-body">
        <div className="drawer-title">
          <CheckCircle
            checked={done}
            onChange={(v) => setTaskDone(task.id, v)}
            label={done ? 'Mark as not done' : 'Mark as done'}
          />
          <InlineText
            value={task.title}
            onSave={(title) => updateTask(task.id, { title })}
            multiline
            className={`title-text${done ? ' is-done' : ''}`}
            label="task name"
          />
        </div>

        <div className="fields key-fields">
          <span className="field-label">Status</span>
          <div>
            <button
              type="button"
              className="pill-btn"
              style={toneOf(status.color)}
              onClick={statusPicker.toggle}
              aria-label={`Status: ${status.name}. Change status`}
            >
              <ToneDot kind={status.kind ?? 'todo'} />
              <span className="truncate">{status.name}</span>
            </button>
            <LabelPicker
              anchor={statusPicker.anchor}
              onClose={statusPicker.close}
              labels={settings.statuses}
              value={task.statusId}
              onPick={(id) => id && updateTask(task.id, { statusId: id })}
            />
          </div>

          <span className="field-label">Priority</span>
          <div>
            <button
              type="button"
              className={`pill-btn plain${priority ? '' : ' empty'}`}
              style={priority ? toneOf(priority.color) : undefined}
              onClick={priorityPicker.toggle}
              aria-label={`Priority: ${priority?.name ?? 'none'}. Change priority`}
            >
              {priority && <LevelBars rank={priorityRank(settings, priority.id)} total={settings.priorities.length} />}
              <span className="truncate">{priority?.name ?? 'Set priority'}</span>
            </button>
            <LabelPicker
              anchor={priorityPicker.anchor}
              onClose={priorityPicker.close}
              labels={settings.priorities}
              value={task.priorityId}
              noneLabel="No priority"
              onPick={(id) => updateTask(task.id, { priorityId: id })}
            />
          </div>

          <span className="field-label">Owner</span>
          <div>
            <button
              type="button"
              className={`pill-btn plain${owner ? '' : ' empty'}`}
              onClick={ownerPicker.toggle}
              aria-label={`Owner: ${owner?.name ?? 'none'}. Change owner`}
            >
              {owner && <Avatar name={owner.name} color={owner.color} />}
              <span className="truncate">{owner?.name ?? 'Set owner'}</span>
            </button>
            <LabelPicker
              anchor={ownerPicker.anchor}
              onClose={ownerPicker.close}
              labels={settings.people}
              value={task.ownerId}
              noneLabel="No owner"
              onPick={(id) => updateTask(task.id, { ownerId: id })}
            />
          </div>

          <span className="field-label">Due</span>
          <div>
            <DateButton
              value={task.dueDate}
              onChange={(v) => updateTask(task.id, { dueDate: v })}
              tone={dueTone(task, done)}
              label="Due date"
            />
          </div>
        </div>

        <div className="fields">
          <span className="field-label">Progress</span>
          <div>
            <ProgressSlider value={effectiveProgress(settings, task)} onCommit={(progress) => updateTask(task.id, { progress })} />
          </div>

          <span className="field-label">Tags</span>
          <div>
            <TagEditor tags={task.tags} onChange={(tags) => updateTask(task.id, { tags })} />
          </div>
        </div>

        <section className="drawer-section notes-section">
          <h3>Notes</h3>
          <AutoSaveText
            value={task.notes}
            onSave={(notes) => updateTask(task.id, { notes })}
            placeholder="Add details, links, decisions…"
            label="Notes"
            rows={8}
          />
          {linksIn(task.notes).map((url) => (
            <a key={url} className="note-link truncate" href={url} target="_blank" rel="noreferrer">
              <ExternalLink size={13} aria-hidden="true" /> {url.replace(/^https?:\/\//, '')}
            </a>
          ))}
        </section>

        <FilesSection task={task} project={project} />

        <section className="drawer-section">
          <h3>
            Subtasks{' '}
            {task.subtasks.length > 0 && (
              <span className="count">
                {subDone}/{task.subtasks.length}
              </span>
            )}
          </h3>
          <Subtasks task={task} />
        </section>

        <section className="drawer-section">
          <h3>Planning</h3>
          <div className="fields plan-fields">
            <span className="field-label">Start</span>
            <div>
              <DateButton value={task.startDate} onChange={(v) => updateTask(task.id, { startDate: v })} label="Start date" />
            </div>

            <span className="field-label">Repeats</span>
            <div>
              <RepeatSelect task={task} />
            </div>

            <span className="field-label">Planned for</span>
            <div className="row-gap">
              <DateButton
                value={task.plannedFor}
                onChange={(v) => updateTask(task.id, { plannedFor: v })}
                label="Planned for"
                placeholder="Not planned"
              />
              {task.plannedFor !== today && (
                <button type="button" className="btn ghost sm" onClick={() => updateTask(task.id, { plannedFor: today })}>
                  <Sun size={14} /> Today
                </button>
              )}
            </div>

            <span className="field-label">Estimate</span>
            <div>
              <EstimateInput value={task.estimateHours} onChange={(estimateHours) => updateTask(task.id, { estimateHours })} />
            </div>

            <span className="field-label">Project</span>
            <div>
              <select
                className="select"
                value={task.projectId}
                onChange={(e) => void moveTaskToProject(task.id, e.target.value)}
                aria-label="Project"
              >
                {projects.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.icon} {p.name}
                  </option>
                ))}
              </select>
            </div>
          </div>
        </section>

        <section className="drawer-section">
          <div className="section-head">
            <h3>
              {session?.accounts ? 'Your time' : 'Time logged'} <span className="count">{formatMinutes(loggedMinutes)}</span>
            </h3>
            <div className="row-gap">
              <button
                type="button"
                className="btn sm"
                disabled={Boolean(db.timer)}
                title={db.timer ? 'A timer is already running' : undefined}
                onClick={() => startTimer({ title: task.title, projectId: task.projectId, taskId: task.id })}
              >
                <Play size={14} /> Start timer
              </button>
              <button
                type="button"
                className="btn sm"
                onClick={() => openActivityDialog({ defaults: { title: task.title, projectId: task.projectId, taskId: task.id } })}
              >
                <Plus size={14} /> Log time
              </button>
            </div>
          </div>
          {logged.length === 0 ? (
            <p className="muted small">No time logged on this task yet.</p>
          ) : (
            <ul className="mini-list">
              {logged.slice(0, 10).map((a) => (
                <li key={a.id}>
                  <button type="button" className="link-btn" onClick={() => openActivityDialog({ activityId: a.id })}>
                    {formatDate(a.date)}
                    {a.startTime ? ` · ${a.startTime}` : ''}
                  </button>
                  <span className="grow">{a.title}</span>
                  <span className="num">{formatMinutes(a.minutes)}</span>
                </li>
              ))}
            </ul>
          )}
        </section>

        <footer className="drawer-meta">
          Created {formatTimestamp(task.createdAt)} · Updated {formatTimestamp(task.updatedAt)}
          {done && task.completedAt ? ` · Completed ${formatTimestamp(task.completedAt)}` : ''}
        </footer>
      </div>
    </aside>
  );
}

const REPEATS: Repeat[] = [
  { every: 1, unit: 'day' },
  { every: 1, unit: 'week' },
  { every: 2, unit: 'week' },
  { every: 1, unit: 'month' },
  { every: 3, unit: 'month' },
  { every: 6, unit: 'month' },
  { every: 1, unit: 'year' },
];

/** When a repeating task is finished, the next one is created with its new due date. */
function RepeatSelect({ task }: { task: Task }) {
  const keyOf = (r: Repeat) => `${r.every} ${r.unit}`;
  const current = task.repeat ? keyOf(task.repeat) : '';
  const options = task.repeat && !REPEATS.some((r) => keyOf(r) === current) ? [...REPEATS, task.repeat] : REPEATS;
  return (
    <select
      className="select sm"
      value={current}
      aria-label="Repeats"
      onChange={(e) => {
        const repeat = options.find((r) => keyOf(r) === e.target.value);
        updateTask(task.id, { repeat: repeat ? repeatFrom(repeat, task.dueDate) : null });
      }}
    >
      <option value="">Doesn’t repeat</option>
      {options.map((r) => (
        <option key={keyOf(r)} value={keyOf(r)}>
          {describeRepeat(r)}
        </option>
      ))}
    </select>
  );
}

function Subtasks({ task }: { task: Task }) {
  const [draft, setDraft] = useState('');
  // Checking subtasks drives the progress bar; adding, renaming and removing them doesn't.
  const save = (subtasks: Subtask[], recompute: boolean) => {
    if (recompute && subtasks.length) {
      const progress = Math.round((subtasks.filter((s) => s.done).length / subtasks.length) * 100);
      updateTask(task.id, { subtasks, progress });
    } else {
      updateTask(task.id, { subtasks });
    }
  };
  const add = () => {
    const title = draft.trim();
    if (!title) return;
    save([...task.subtasks, { id: newId(), title, done: false }], false);
    setDraft('');
  };
  return (
    <div className="subtasks">
      {task.subtasks.map((s) => (
        <div key={s.id} className={`subtask${s.done ? ' is-done' : ''}`}>
          <CheckCircle
            size="sm"
            checked={s.done}
            onChange={(done) => save(task.subtasks.map((x) => (x.id === s.id ? { ...x, done } : x)), true)}
            label={s.done ? `Uncheck ${s.title}` : `Check ${s.title}`}
          />
          <InlineText
            value={s.title}
            onSave={(title) => save(task.subtasks.map((x) => (x.id === s.id ? { ...x, title } : x)), false)}
            className="subtask-title"
            label="subtask"
          />
          <button
            type="button"
            className="icon-btn sm reveal"
            onClick={() => save(task.subtasks.filter((x) => x.id !== s.id), false)}
            aria-label={`Delete subtask ${s.title}`}
          >
            <X size={14} />
          </button>
        </div>
      ))}
      <label className="subtask-add">
        <Plus size={14} aria-hidden="true" />
        <input
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              e.preventDefault();
              add();
            }
          }}
          onBlur={add}
          placeholder="Add a subtask"
          aria-label="Add a subtask"
        />
      </label>
    </div>
  );
}

function EstimateInput({ value, onChange }: { value: number | null; onChange: (value: number | null) => void }) {
  const shown = value === null ? '' : String(value);
  const [draft, setDraft] = useState(shown);
  useEffect(() => setDraft(shown), [shown]);
  const commit = () => {
    const text = draft.trim().replace(',', '.');
    if (!text) {
      if (value !== null) onChange(null);
      return;
    }
    const hours = Number(text);
    if (Number.isFinite(hours) && hours >= 0) {
      const rounded = Math.round(hours * 100) / 100;
      if (rounded !== value) onChange(rounded);
    } else {
      setDraft(shown);
    }
  };
  return (
    <span className="estimate">
      <input
        className="input sm"
        inputMode="decimal"
        value={draft}
        onChange={(e) => setDraft(e.target.value)}
        onBlur={commit}
        onKeyDown={(e) => {
          if (e.key === 'Enter') e.currentTarget.blur();
        }}
        placeholder="—"
        aria-label="Estimate in hours"
      />
      <span className="muted">hours</span>
    </span>
  );
}

function TagEditor({ tags, onChange }: { tags: string[]; onChange: (tags: string[]) => void }) {
  const db = useDb();
  const [draft, setDraft] = useState('');
  const add = () => {
    const tag = draft.trim().replace(/^#/, '');
    if (tag && !tags.includes(tag)) onChange([...tags, tag]);
    setDraft('');
  };
  return (
    <div className="tag-editor">
      {tags.map((t) => (
        <span key={t} className="tag">
          #{t}
          <button type="button" aria-label={`Remove tag ${t}`} onClick={() => onChange(tags.filter((x) => x !== t))}>
            <X size={11} />
          </button>
        </span>
      ))}
      <input
        value={draft}
        onChange={(e) => setDraft(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter' || e.key === ',') {
            e.preventDefault();
            add();
          } else if (e.key === 'Backspace' && !draft && tags.length) {
            onChange(tags.slice(0, -1));
          }
        }}
        onBlur={add}
        placeholder="Add a tag"
        aria-label="Add a tag"
        list="all-tags"
      />
      <TagSuggestions tasks={db.tasks} />
    </div>
  );
}
