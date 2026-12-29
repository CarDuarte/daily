import { useEffect, useState } from 'react';
import { CircleCheck, Plus, Trash2, TriangleAlert, X } from 'lucide-react';
import {
  confirmDeleteProject,
  createActivity,
  createProject,
  createRoutine,
  deleteActivity,
  deleteRoutine,
  discardTimer,
  dismissToast,
  mayReach,
  PROJECT_TEMPLATES,
  sayLogged,
  startingMembers,
  stopTimer,
  updateActivity,
  updateProject,
  updateRoutine,
  type ProjectTemplate,
} from '../actions';
import { categoricalAt } from '../lib/colors';
import { formatDate, formatMinutes, isDateKey, parseDuration, todayKey, WEEKDAY_LETTERS, WEEKDAY_NAMES } from '../lib/dates';
import { byOrder, isDone, PROJECT_STATUSES } from '../lib/logic';
import { onlyChanged } from '../lib/wire';
import { navigate } from '../router';
import { activityDialogAtom, confirmAtom, projectDialogAtom, sessionAtom, toastsAtom, useAtom, useDb } from '../state';
import type { Activity, ProjectStatus } from '../types';
import { AccessField } from './Accounts';
import { ColorSwatches, Dot, InlineText, Modal, ProgressSlider, Segmented } from './ui';

// ---------- Project

const ICONS = ['📁', '🚀', '💼', '🏠', '📚', '💡', '🛠️', '🎯', '📈', '🖥️', '🎓', '❤️', '✈️', '🧪', '📝', '🌱'];

export function ProjectDialogHost() {
  const state = useAtom(projectDialogAtom);
  if (!state) return null;
  const id = state.mode === 'edit' ? state.id : null;
  return <ProjectDialog key={id ?? 'new'} projectId={id} onClose={() => projectDialogAtom.set(null)} />;
}

function ProjectDialog({ projectId, onClose }: { projectId: string | null; onClose: () => void }) {
  const db = useDb();
  const existing = projectId ? db.projects.find((p) => p.id === projectId) ?? null : null;
  const [opened] = useState(existing);
  const [name, setName] = useState(existing?.name ?? '');
  const [icon, setIcon] = useState(existing?.icon ?? '📁');
  const [color, setColor] = useState(existing?.color ?? categoricalAt(db.projects.length));
  const [description, setDescription] = useState(existing?.description ?? '');
  const [status, setStatus] = useState<ProjectStatus>(existing?.status ?? 'active');
  const [startDate, setStartDate] = useState(existing?.startDate ?? '');
  const [dueDate, setDueDate] = useState(existing?.dueDate ?? '');
  const [progressMode, setProgressMode] = useState(existing?.progressMode ?? 'auto');
  const [manualProgress, setManualProgress] = useState(existing?.manualProgress ?? 0);
  const [template, setTemplate] = useState<ProjectTemplate>('simple');
  const [members, setMembers] = useState(existing ? existing.members : startingMembers());
  const accounts = useAtom(sessionAtom)?.accounts;

  useEffect(() => {
    if (projectId && !existing) onClose();
  }, [projectId, existing, onClose]);

  const datesOk = !startDate || !dueDate || startDate <= dueDate;
  const valid = name.trim() !== '' && datesOk;

  const save = async () => {
    if (!valid) return;
    if (opened && !(await mayReach(db.tasks.filter((t) => t.projectId === opened.id), members))) return;
    const data = {
      name: name.trim(),
      icon: icon.trim() || '📁',
      color,
      description: description.trim(),
      status,
      startDate: startDate || null,
      dueDate: dueDate || null,
      progressMode,
      manualProgress,
      members,
    };
    onClose();
    if (opened) {
      // Someone else may have edited the project while this was open, or made it private.
      updateProject(opened.id, onlyChanged(opened, data));
    } else {
      const project = createProject(data, template);
      navigate({ page: 'project', id: project.id });
    }
  };

  const remove = async () => {
    if (existing && (await confirmDeleteProject(existing))) onClose();
  };

  return (
    <Modal
      title={existing ? 'Edit project' : 'New project'}
      onClose={onClose}
      width={580}
      footer={
        <>
          {existing && (
            <button type="button" className="btn danger-ghost" onClick={remove}>
              <Trash2 size={15} /> Delete
            </button>
          )}
          <span className="spacer" />
          <button type="button" className="btn" onClick={onClose}>
            Cancel
          </button>
          <button type="button" className="btn primary" onClick={() => void save()} disabled={!valid}>
            {existing ? 'Save changes' : 'Create project'}
          </button>
        </>
      }
    >
      <form
        className="form"
        onSubmit={(e) => {
          e.preventDefault();
          void save();
        }}
      >
        <div className="field-row">
          <label className="field narrow">
            <span>Icon</span>
            <input className="input icon-input" value={icon} onChange={(e) => setIcon(e.target.value)} maxLength={4} />
          </label>
          <label className="field grow">
            <span>Name</span>
            <input
              className="input"
              autoFocus
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="e.g. Website refresh"
            />
          </label>
        </div>
        <div className="icon-picks" role="group" aria-label="Quick icons">
          {ICONS.map((i) => (
            <button
              key={i}
              type="button"
              className={`icon-pick${i === icon ? ' selected' : ''}`}
              aria-pressed={i === icon}
              aria-label={`Use ${i} as the icon`}
              onClick={() => setIcon(i)}
            >
              {i}
            </button>
          ))}
        </div>
        <div className="field">
          <span>Color</span>
          <ColorSwatches value={color} onChange={setColor} label="Project color" />
        </div>
        <label className="field">
          <span>Description</span>
          <textarea
            className="input"
            rows={3}
            value={description}
            onChange={(e) => setDescription(e.target.value)}
            placeholder="What is this project about?"
          />
        </label>
        <div className="field-row">
          <label className="field">
            <span>Status</span>
            <select className="select" value={status} onChange={(e) => setStatus(e.target.value as ProjectStatus)}>
              {PROJECT_STATUSES.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name}
                </option>
              ))}
            </select>
          </label>
          <label className="field">
            <span>Start</span>
            <input className="input" type="date" value={startDate} onChange={(e) => setStartDate(e.target.value)} />
          </label>
          <label className="field">
            <span>Due</span>
            <input
              className="input"
              type="date"
              value={dueDate}
              onChange={(e) => setDueDate(e.target.value)}
              aria-invalid={!datesOk}
            />
          </label>
        </div>
        {!datesOk && <p className="form-error">The due date is before the start date.</p>}
        <div className="field">
          <span>Progress</span>
          <Segmented
            value={progressMode}
            onChange={setProgressMode}
            label="How progress is set"
            options={[
              { value: 'auto', label: 'From tasks' },
              { value: 'manual', label: 'Set by hand' },
            ]}
          />
          {progressMode === 'manual' ? (
            <ProgressSlider value={manualProgress} onCommit={setManualProgress} label="Project progress" />
          ) : (
            <p className="hint">The average progress of the project’s tasks; done tasks count as 100%.</p>
          )}
        </div>
        {accounts && <AccessField members={members} onChange={setMembers} />}
        {!existing && (
          <label className="field">
            <span>Start with these groups</span>
            <select className="select" value={template} onChange={(e) => setTemplate(e.target.value as ProjectTemplate)}>
              {PROJECT_TEMPLATES.map((t) => (
                <option key={t.id} value={t.id}>
                  {t.name}
                </option>
              ))}
            </select>
          </label>
        )}
        <button type="submit" hidden />
      </form>
    </Modal>
  );
}

// ---------- Logged time

export function ActivityDialogHost() {
  const state = useAtom(activityDialogAtom);
  if (!state) return null;
  return (
    <ActivityDialog
      key={state.activityId ?? 'new'}
      activityId={state.activityId ?? null}
      defaults={state.defaults ?? {}}
      forgotten={state.forgotten ?? null}
      onClose={() => activityDialogAtom.set(null)}
    />
  );
}

function ActivityDialog({
  activityId,
  defaults,
  forgotten,
  onClose,
}: {
  activityId: string | null;
  defaults: Partial<Activity>;
  /** For how many minutes the timer ran that this is about. It goes on until this is saved. */
  forgotten: number | null;
  onClose: () => void;
}) {
  const db = useDb();
  const existing = activityId ? db.activities.find((a) => a.id === activityId) ?? null : null;
  const [opened] = useState(existing);
  const init: Partial<Activity> = existing ?? defaults;
  const [title, setTitle] = useState(init.title ?? '');
  const [date, setDate] = useState(init.date ?? todayKey());
  const [startTime, setStartTime] = useState(init.startTime ?? '');
  const [duration, setDuration] = useState(init.minutes ? formatMinutes(init.minutes) : forgotten ? '' : '30m');
  const [projectId, setProjectId] = useState(init.projectId ?? '');
  const [taskId, setTaskId] = useState(init.taskId ?? '');
  const [notes, setNotes] = useState(init.notes ?? '');

  useEffect(() => {
    if (activityId && !existing) onClose();
  }, [activityId, existing, onClose]);

  // Stopped or discarded in another tab meanwhile.
  useEffect(() => {
    if (forgotten && !db.timer) onClose();
  }, [forgotten, db.timer, onClose]);

  const minutes = parseDuration(duration);
  const durationOk = minutes !== null && minutes > 0 && minutes <= 24 * 60;
  const valid = title.trim() !== '' && durationOk && isDateKey(date);
  const projects = db.projects.filter((p) => p.status !== 'archived' || p.id === projectId).sort(byOrder);
  const tasks = projectId
    ? db.tasks.filter((t) => t.projectId === projectId && (!isDone(db.settings, t) || t.id === taskId)).sort(byOrder)
    : [];

  const save = () => {
    if (!valid || minutes === null) return;
    const data = {
      title: title.trim(),
      date,
      startTime: startTime || null,
      minutes,
      projectId: projectId || null,
      taskId: taskId || null,
      notes: notes.trim(),
    };
    if (forgotten) sayLogged(stopTimer(data));
    else if (opened) updateActivity(opened.id, onlyChanged(opened, data));
    else createActivity(data);
    onClose();
  };

  const remove = () => {
    if (existing) deleteActivity(existing.id);
    onClose();
  };

  return (
    <Modal
      title={forgotten ? 'How long did you work?' : existing ? 'Edit logged time' : 'Log time'}
      onClose={onClose}
      width={560}
      footer={
        <>
          {existing && (
            <button type="button" className="btn danger-ghost" onClick={remove}>
              <Trash2 size={15} /> Delete
            </button>
          )}
          {forgotten && (
            <button type="button" className="btn danger-ghost" onClick={discardTimer}>
              <Trash2 size={15} /> Discard timer
            </button>
          )}
          <span className="spacer" />
          <button type="button" className="btn" onClick={onClose}>
            {forgotten ? 'Keep it running' : 'Cancel'}
          </button>
          <button type="button" className="btn primary" onClick={save} disabled={!valid}>
            {forgotten ? 'Log time' : 'Save'}
          </button>
        </>
      }
    >
      <form
        className="form"
        onSubmit={(e) => {
          e.preventDefault();
          save();
        }}
      >
        {forgotten && (
          <p className="hint">
            This timer has been running for {formatMinutes(forgotten)}, since {formatDate(init.date!)} at {init.startTime}. It looks forgotten, so enter how long you really worked.
          </p>
        )}
        <label className="field">
          <span>What did you work on?</span>
          <input className="input" autoFocus={!forgotten} value={title} onChange={(e) => setTitle(e.target.value)} placeholder="e.g. Reviewed server logs" />
        </label>
        <div className="field-row">
          <label className="field">
            <span>Date</span>
            <input className="input" type="date" value={date} onChange={(e) => setDate(e.target.value)} />
          </label>
          <label className="field">
            <span>Start time</span>
            <input className="input" type="time" value={startTime} onChange={(e) => setStartTime(e.target.value)} />
          </label>
          <label className="field">
            <span>Duration</span>
            <input
              className="input"
              autoFocus={forgotten !== null}
              value={duration}
              onChange={(e) => setDuration(e.target.value)}
              placeholder="45m, 1h30, 1:15"
              aria-invalid={!durationOk && duration !== ''}
            />
          </label>
        </div>
        {!durationOk && !(forgotten && duration === '') && <p className="form-error">Enter a duration like 45m, 1h30 or 1:15 (up to 24 hours).</p>}
        <div className="field-row">
          <label className="field">
            <span>Project</span>
            <select
              className="select"
              value={projectId}
              onChange={(e) => {
                setProjectId(e.target.value);
                setTaskId('');
              }}
            >
              <option value="">No project</option>
              {projects.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.icon} {p.name}
                </option>
              ))}
            </select>
          </label>
          <label className="field">
            <span>Task</span>
            <select
              className="select"
              value={taskId}
              disabled={!projectId}
              onChange={(e) => {
                setTaskId(e.target.value);
                const task = db.tasks.find((t) => t.id === e.target.value);
                if (task && !title.trim()) setTitle(task.title);
              }}
            >
              <option value="">No task</option>
              {tasks.map((t) => (
                <option key={t.id} value={t.id}>
                  {t.title}
                </option>
              ))}
            </select>
          </label>
        </div>
        <label className="field">
          <span>Notes</span>
          <textarea className="input" rows={3} value={notes} onChange={(e) => setNotes(e.target.value)} />
        </label>
        <button type="submit" hidden />
      </form>
    </Modal>
  );
}

// ---------- Routines

export function RoutinesDialog({ onClose }: { onClose: () => void }) {
  const db = useDb();
  const routines = db.routines.filter((r) => !r.archived).sort(byOrder);
  const dayOrder = db.settings.weekStartsOn === 1 ? [1, 2, 3, 4, 5, 6, 0] : [0, 1, 2, 3, 4, 5, 6];
  const [draft, setDraft] = useState('');

  const add = () => {
    const name = draft.trim();
    if (!name) return;
    createRoutine(name);
    setDraft('');
  };

  return (
    <Modal
      title="Routines"
      onClose={onClose}
      width={620}
      footer={
        <>
          <span className="spacer" />
          <button type="button" className="btn primary" onClick={onClose}>
            Done
          </button>
        </>
      }
    >
      <p className="hint">Things you do regularly. Choose the days each one applies to, then check them off on the Today page.</p>
      {routines.length > 0 && (
        <ul className="routine-edit-list">
          {routines.map((r) => (
            <li key={r.id} className="routine-edit">
              <Dot color={r.color} />
              <InlineText value={r.name} onSave={(name) => updateRoutine(r.id, { name })} label="routine name" className="grow" />
              <div className="day-toggles" role="group" aria-label={`Days for ${r.name}`}>
                {dayOrder.map((day) => {
                  const on = r.days.includes(day);
                  return (
                    <button
                      key={day}
                      type="button"
                      className={`day-toggle${on ? ' on' : ''}`}
                      aria-pressed={on}
                      aria-label={WEEKDAY_NAMES[day]}
                      title={WEEKDAY_NAMES[day]}
                      onClick={() =>
                        updateRoutine(r.id, {
                          days: on ? r.days.filter((d) => d !== day) : [...r.days, day].sort((a, b) => a - b),
                        })
                      }
                    >
                      {WEEKDAY_LETTERS[day]}
                    </button>
                  );
                })}
              </div>
              <button
                type="button"
                className="icon-btn sm"
                aria-label={`Delete ${r.name}`}
                onClick={() => deleteRoutine(r.id)}
              >
                <Trash2 size={15} />
              </button>
            </li>
          ))}
        </ul>
      )}
      <form
        className="add-row"
        onSubmit={(e) => {
          e.preventDefault();
          add();
        }}
      >
        <input
          className="input"
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          placeholder="New routine, e.g. Check the backups"
          aria-label="New routine"
          autoFocus={routines.length === 0}
        />
        <button type="submit" className="btn primary" disabled={!draft.trim()}>
          <Plus size={15} /> Add
        </button>
      </form>
    </Modal>
  );
}

// ---------- Confirm & toasts

export function ConfirmHost() {
  const request = useAtom(confirmAtom);
  if (!request) return null;
  return (
    <Modal
      title={request.title}
      onClose={() => request.resolve(false)}
      width={460}
      footer={
        <>
          <span className="spacer" />
          <button type="button" className="btn" onClick={() => request.resolve(false)}>
            Cancel
          </button>
          <button type="button" className={`btn ${request.danger ? 'danger' : 'primary'}`} autoFocus onClick={() => request.resolve(true)}>
            {request.confirmLabel ?? 'OK'}
          </button>
        </>
      }
    >
      {request.message && <p className="confirm-text">{request.message}</p>}
    </Modal>
  );
}

export function Toasts() {
  const toasts = useAtom(toastsAtom);
  return (
    <div className="toasts" role="status" aria-live="polite">
      {toasts.map((t) => (
        <div key={t.id} className={`toast ${t.kind}`}>
          {t.kind === 'error' ? <TriangleAlert size={16} aria-hidden="true" /> : <CircleCheck size={16} aria-hidden="true" />}
          <span>{t.message}</span>
          {t.action && (
            <button
              type="button"
              className="toast-action"
              onClick={() => {
                dismissToast(t.id);
                t.action!.run();
              }}
            >
              {t.action.label}
            </button>
          )}
          <button type="button" className="icon-btn sm" aria-label="Dismiss" onClick={() => dismissToast(t.id)}>
            <X size={14} />
          </button>
        </div>
      ))}
    </div>
  );
}
