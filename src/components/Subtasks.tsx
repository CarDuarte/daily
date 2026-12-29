// Subtasks: the list in a task's details, and a line for one of them in the lists on Home and Today.

import { type CSSProperties, useEffect, useRef, useState } from 'react';
import { Plus, Trash2 } from 'lucide-react';
import { addSubtask, deleteSubtask, openTask, setSubtaskDone, updateSubtask } from '../actions';
import { fillOf, toneOf } from '../lib/colors';
import { formatRelative } from '../lib/dates';
import { isDone } from '../lib/logic';
import { subtaskStatus } from '../lib/subtasks';
import { openPartAtom, useAtom, useDb } from '../state';
import type { Subtask, Task } from '../types';
import { dueTone, ProjectChip } from './TaskCells';
import { CheckCircle, DateButton, InlineText, LabelPicker, Pill, ToneDot, useAnchor } from './ui';

export function SubtasksSection({ task }: { task: Task }) {
  const { subtasks } = task;
  return (
    <section className="drawer-section">
      <h3>
        Subtasks{' '}
        {subtasks.length > 0 && (
          <span className="count">
            {subtasks.filter((s) => s.done).length}/{subtasks.length}
          </span>
        )}
      </h3>
      <div className="subtasks">
        {subtasks.map((s) => (
          <SubtaskRow key={s.id} task={task} subtask={s} />
        ))}
        <AddSubtask taskId={task.id} />
      </div>
    </section>
  );
}

/** Opened from a list or a notification about this part: brings it into view, below whatever else the task has. */
export function useWanted<T extends HTMLElement>(id: string) {
  const ref = useRef<T>(null);
  const wanted = useAtom(openPartAtom) === id;
  useEffect(() => {
    const body = ref.current?.closest('.drawer-body');
    if (wanted && body) body.scrollTop += ref.current!.getBoundingClientRect().top - body.getBoundingClientRect().top - body.clientHeight / 2;
  }, [wanted]);
  return { ref, wanted };
}

function SubtaskRow({ task, subtask }: { task: Task; subtask: Subtask }) {
  const { settings } = useDb();
  const { anchor, toggle, close } = useAnchor();
  const { id, title, done } = subtask;
  const status = subtaskStatus(settings, subtask);
  const { ref, wanted } = useWanted<HTMLDivElement>(id);

  return (
    <div ref={ref} className={`subtask${done ? ' is-done' : ''}${wanted ? ' wanted' : ''}`}>
      <CheckCircle size="sm" checked={done} onChange={(v) => setSubtaskDone(task.id, id, v)} label={done ? `Uncheck ${title}` : `Check ${title}`} />
      <InlineText value={title} onSave={(text) => updateSubtask(task.id, id, { title: text }, 'rename subtask')} className="subtask-title" label="subtask" />
      <button
        type="button"
        className={`label-cell ${status.kind ?? 'todo'}`}
        style={toneOf(status.color)}
        onClick={toggle}
        aria-haspopup="listbox"
        aria-expanded={Boolean(anchor)}
        aria-label={`Status of ${title}: ${status.name}. Change status`}
      >
        <ToneDot kind={status.kind ?? 'todo'} />
        <span className="truncate">{status.name}</span>
      </button>
      <LabelPicker
        anchor={anchor}
        onClose={close}
        labels={settings.statuses}
        value={status.id}
        onPick={(statusId) => statusId && updateSubtask(task.id, id, { statusId }, 'change subtask status')}
      />
      <DateButton
        value={subtask.dueDate}
        onChange={(dueDate) => updateSubtask(task.id, id, { dueDate }, 'change subtask date')}
        tone={dueTone(subtask, done || isDone(settings, task))}
        label={`Due date of ${title}`}
      />
      <button type="button" className="icon-btn sm reveal" onClick={() => deleteSubtask(task.id, id)} aria-label={`Delete subtask ${title}`} title="Delete">
        <Trash2 size={14} />
      </button>
    </div>
  );
}

function AddSubtask({ taskId }: { taskId: string }) {
  const [draft, setDraft] = useState('');
  const add = () => {
    const title = draft.trim();
    if (!title) return;
    addSubtask(taskId, title);
    setDraft('');
  };
  return (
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
  );
}

/** A subtask between the tasks of a list, with the task it belongs to. */
export function SubtaskLine({ task, subtask }: { task: Task; subtask: Subtask }) {
  const { settings, projects } = useDb();
  const project = projects.find((p) => p.id === task.projectId);
  const status = subtaskStatus(settings, subtask);
  const tone = dueTone(subtask, subtask.done);
  return (
    <div className="task-line" style={project ? ({ '--stop': fillOf(project.color) } as CSSProperties) : undefined}>
      <CheckCircle size="sm" checked={subtask.done} onChange={(v) => setSubtaskDone(task.id, subtask.id, v)} label={`Mark ${subtask.title} as done`} />
      <button type="button" className="task-line-title" onClick={() => openTask(task.id, subtask.id)}>
        {subtask.title} <span className="task-line-of">in {task.title}</span>
      </button>
      <span className="task-line-meta">
        {project && <ProjectChip project={project} />}
        <Pill color={status.color} className={`sm ${status.kind ?? 'todo'}`}>
          {status.name}
        </Pill>
        {subtask.dueDate && <span className={`due${tone ? ` tone-${tone}` : ''}`}>{formatRelative(subtask.dueDate)}</span>}
      </span>
    </div>
  );
}
