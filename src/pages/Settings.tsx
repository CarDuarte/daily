import { useEffect, useRef, useState } from 'react';
import { ArrowDown, ArrowUp, Download, History, LogOut, Monitor, Moon, Plus, Repeat, Sun, Tags, Trash2, Upload, Zap } from 'lucide-react';
import { confirmDialog, exportCsv, exportData, importData, logout, openAutomations, updateSettings } from '../actions';
import { AccountSection, PeopleSection } from '../components/Accounts';
import { BackupsDialog, TagsDialog } from '../components/DataTools';
import { RoutinesDialog } from '../components/Dialogs';
import { ColorSwatches, Pill, Popover, Segmented, useAnchor } from '../components/ui';
import { CATEGORICAL, colorName, fillOf, LABEL_COLORS } from '../lib/colors';
import { todayKey } from '../lib/dates';
import { newId } from '../lib/ids';
import { ownerOf, priorityOf, statusOf } from '../lib/logic';
import { countWork } from '../lib/subtasks';
import { getThemePref, setThemePref, type ThemePref } from '../lib/theme';
import { sessionAtom, storageAtom, useAtom, useDb, useMe } from '../state';
import type { DB, Label, Settings, StatusKind } from '../types';

function validate(s: Settings): string[] {
  const errors: string[] = [];
  if (!s.statuses.length) errors.push('Keep at least one status.');
  if ([...s.statuses, ...s.priorities].some((l) => !l.name.trim())) errors.push('Every label needs a name.');
  if (s.people.some((l) => !l.name.trim())) errors.push('Every person needs a name.');
  if (!s.statuses.some((l) => l.kind === 'done')) errors.push('Keep at least one status of type “Done”.');
  if (!s.statuses.some((l) => l.kind !== 'done')) errors.push('Keep at least one status that is not “Done”.');
  if (!(s.dailyGoalMinutes >= 0 && s.dailyGoalMinutes <= 24 * 60)) errors.push('The daily goal must be between 0 and 24 hours.');
  return errors;
}

export function SettingsPage() {
  const db = useDb();
  const storage = useAtom(storageAtom);
  const session = useAtom(sessionAtom);
  const [theme, setTheme] = useState<ThemePref>(getThemePref);
  const [draft, setDraft] = useState<Settings>(db.settings);
  const [dialog, setDialog] = useState<'routines' | 'tags' | 'backups' | null>(null);
  const admin = useMe().role === 'admin';
  const tagCount = new Set(db.tasks.flatMap((t) => t.tags)).size;
  const rules = db.automations.filter((a) => a.enabled).length;
  const saved = useRef(db.settings);
  const fileInput = useRef<HTMLInputElement>(null);

  // Pick up changes from elsewhere (another tab or device) unless there are unsaved edits.
  useEffect(() => {
    setDraft((current) => (JSON.stringify(current) === JSON.stringify(saved.current) ? db.settings : current));
    saved.current = db.settings;
  }, [db.settings]);

  const dirty = JSON.stringify(draft) !== JSON.stringify(db.settings);
  const errors = validate(draft);

  const save = async () => {
    const statusIds = new Set(draft.statuses.map((s) => s.id));
    const priorityIds = new Set(draft.priorities.map((p) => p.id));
    const personIds = new Set(draft.people.map((p) => p.id));
    const tasks = db.tasks.filter(
      (t) =>
        !statusIds.has(t.statusId) ||
        (t.priorityId !== null && !priorityIds.has(t.priorityId)) ||
        (t.ownerId !== null && !personIds.has(t.ownerId)),
    ).length;
    const subtasks = db.tasks.flatMap((t) => t.subtasks).filter((s) => !s.done && s.statusId !== null && !statusIds.has(s.statusId)).length;
    if (tasks + subtasks) {
      const ok = await confirmDialog({
        title: 'Remove labels in use?',
        message: `${countWork(tasks, subtasks)} ${tasks + subtasks === 1 ? 'uses' : 'use'} a status, priority or person you removed. They will move to the first “To do” status, or lose their priority or owner.`,
        confirmLabel: 'Save changes',
      });
      if (!ok) return;
    }
    updateSettings({
      ...draft,
      statuses: draft.statuses.map(trimName),
      priorities: draft.priorities.map(trimName),
      people: draft.people.map(trimName),
    });
  };

  return (
    <div className="page settings-page">
      <header className="page-head">
        <div>
          <h1>Settings</h1>
          <p className="page-sub">{session?.accounts ? 'Your account, people, labels and data' : 'Labels, preferences and your data'}</p>
        </div>
      </header>

      {session?.accounts && <AccountSection />}
      {session?.accounts && admin && <PeopleSection />}

      <section className="card settings-section">
        <h2>Appearance</h2>
        <div className="setting-row">
          <div>
            <strong>Theme</strong>
            <p className="muted small">Follow your system setting, or pick one. Saved on this device.</p>
          </div>
          <Segmented
            value={theme}
            label="Theme"
            onChange={(t) => {
              setTheme(t);
              setThemePref(t);
            }}
            options={[
              { value: 'system', label: 'System', icon: <Monitor size={14} aria-hidden="true" /> },
              { value: 'light', label: 'Light', icon: <Sun size={14} aria-hidden="true" /> },
              { value: 'dark', label: 'Dark', icon: <Moon size={14} aria-hidden="true" /> },
            ]}
          />
        </div>
      </section>

      <section className="card settings-section">
        {session?.accounts && <p className="hint">Statuses, priorities and people are the same for everyone. The settings under “Your day” are only yours.</p>}
        <h2>Statuses</h2>
        <p className="muted small">
          The options for the status of tasks and subtasks. “Done” statuses count as 100% and complete the task; moving a task’s progress off 0%
          switches a “To do” status to the first “In progress” one.
        </p>
        <LabelEditor labels={draft.statuses} noun="status" onChange={(statuses) => setDraft({ ...draft, statuses })} />

        <h2>Priorities</h2>
        <p className="muted small">Listed from highest to lowest; lists sort by this order.</p>
        <LabelEditor labels={draft.priorities} noun="priority" onChange={(priorities) => setDraft({ ...draft, priorities })} />

        <h2>People</h2>
        <p className="muted small">Who a task can belong to; pick one in a task’s Owner column. Removing a person leaves their tasks without an owner.</p>
        <LabelEditor labels={draft.people} noun="person" onChange={(people) => setDraft({ ...draft, people })} />

        <h2>Your day</h2>
        <div className="setting-row">
          <div>
            <strong>Week starts on</strong>
            <p className="muted small">Used for “this week” on the dashboard and in My work.</p>
          </div>
          <Segmented
            value={String(draft.weekStartsOn) as '0' | '1'}
            label="Week starts on"
            onChange={(v) => setDraft({ ...draft, weekStartsOn: v === '0' ? 0 : 1 })}
            options={[
              { value: '1', label: 'Monday' },
              { value: '0', label: 'Sunday' },
            ]}
          />
        </div>
        <div className="setting-row">
          <div>
            <strong>Daily time goal</strong>
            <p className="muted small">How much time you aim to log each day; set 0 to hide the meter.</p>
          </div>
          <span className="row-gap">
            <input
              type="number"
              className="input sm goal-input"
              min={0}
              max={24}
              step={0.5}
              value={draft.dailyGoalMinutes / 60}
              onChange={(e) => setDraft({ ...draft, dailyGoalMinutes: Math.round(Number(e.target.value) * 60) })}
              aria-label="Daily time goal in hours"
            />
            <span className="muted">hours</span>
          </span>
        </div>

        {errors.length > 0 && (
          <ul className="form-error">
            {errors.map((e) => (
              <li key={e}>{e}</li>
            ))}
          </ul>
        )}
        <div className="settings-actions">
          <button type="button" className="btn" disabled={!dirty} onClick={() => setDraft(db.settings)}>
            Discard changes
          </button>
          <button type="button" className="btn primary" disabled={!dirty || errors.length > 0} onClick={() => void save()}>
            Save changes
          </button>
        </div>
      </section>

      <section className="card settings-section">
        <h2>Tidy and automate</h2>
        <div className="setting-row">
          <div>
            <strong>Automations</strong>
            <p className="muted small">{rules === 1 ? '1 rule does' : `${rules} rules do`} things for you when something changes or a day comes.</p>
          </div>
          <button type="button" className="btn" onClick={() => openAutomations(null)}>
            <Zap size={15} aria-hidden="true" /> Automations
          </button>
        </div>
        <div className="setting-row">
          <div>
            <strong>Tags</strong>
            <p className="muted small">{tagCount === 1 ? '1 tag' : `${tagCount} tags`} in use. Rename them, join two into one, or remove them from all tasks.</p>
          </div>
          <button type="button" className="btn" onClick={() => setDialog('tags')}>
            <Tags size={15} aria-hidden="true" /> Manage tags
          </button>
        </div>
        <div className="setting-row">
          <div>
            <strong>Routines</strong>
            <p className="muted small">{db.routines.length} recurring activities you check off on the Today page.</p>
          </div>
          <button type="button" className="btn" onClick={() => setDialog('routines')}>
            <Repeat size={15} aria-hidden="true" /> Manage routines
          </button>
        </div>
      </section>

      <section className="card settings-section">
        <h2>Your data</h2>
        <div className="setting-row">
          <div>
            <strong>Stored in</strong>
            <p className="muted small">
              {storage?.kind === 'postgres' ? 'The Postgres database on the server, with a copy on each device you sign in from.' : storage?.location ?? 'Unknown'}
            </p>
          </div>
        </div>
        <div className="setting-row">
          <div>
            <strong>Backups</strong>
            <p className="muted small">Go back to how things were on an earlier day.</p>
          </div>
          <button type="button" className="btn" onClick={() => setDialog('backups')}>
            <History size={15} aria-hidden="true" /> Backups
          </button>
        </div>
        <div className="setting-row">
          <div>
            <strong>Export</strong>
            <p className="muted small">Download everything but the files on tasks as one JSON file, as a backup or to move to another install.</p>
          </div>
          <span className="row-gap">
            <button type="button" className="btn ghost" onClick={() => exportCsv(`daily-tasks-${todayKey()}.csv`, taskRows(db))} title="All tasks, to open in Excel">
              Tasks as CSV
            </button>
            <button type="button" className="btn" onClick={exportData}>
              <Download size={15} aria-hidden="true" /> Export
            </button>
          </span>
        </div>
        {admin && (
          <div className="setting-row">
            <div>
              <strong>Import</strong>
              <p className="muted small">Add what is in an export file. Nothing that is here now changes.</p>
            </div>
            <button type="button" className="btn" onClick={() => fileInput.current?.click()}>
              <Upload size={15} aria-hidden="true" /> Import…
            </button>
            <input
              ref={fileInput}
              type="file"
              accept="application/json,.json"
              hidden
              onChange={(e) => {
                const file = e.target.files?.[0];
                e.target.value = '';
                if (file) void importData(file);
              }}
            />
          </div>
        )}
        {session?.accounts && (
          <div className="setting-row">
            <div>
              <strong>Sign out</strong>
              <p className="muted small">Signs this browser out. Your data stays as it is.</p>
            </div>
            <button type="button" className="btn" onClick={() => void logout()}>
              <LogOut size={15} aria-hidden="true" /> Sign out
            </button>
          </div>
        )}
      </section>

      {dialog === 'routines' && <RoutinesDialog onClose={() => setDialog(null)} />}
      {dialog === 'tags' && <TagsDialog onClose={() => setDialog(null)} />}
      {dialog === 'backups' && <BackupsDialog onClose={() => setDialog(null)} />}
    </div>
  );
}

function taskRows(db: DB): (string | number | null)[][] {
  const { settings } = db;
  const projects = new Map(db.projects.map((p) => [p.id, p.name]));
  const groups = new Map(db.groups.map((g) => [g.id, g.name]));
  return [
    ['Project', 'Group', 'Task', 'Status', 'Priority', 'Owner', 'Progress %', 'Start', 'Due', 'Completed', 'Estimate (h)', 'Tags', 'Notes'],
    ...db.tasks.map((t) => [
      projects.get(t.projectId) ?? '',
      groups.get(t.groupId) ?? '',
      t.title,
      statusOf(settings, t.statusId).name,
      priorityOf(settings, t.priorityId)?.name ?? '',
      ownerOf(settings, t.ownerId)?.name ?? '',
      t.progress,
      t.startDate,
      t.dueDate,
      t.completedAt?.slice(0, 10) ?? null,
      t.estimateHours,
      t.tags.join(', '),
      t.notes,
    ]),
  ];
}

const trimName = (l: Label): Label => ({ ...l, name: l.name.trim() });

type LabelNoun = 'status' | 'priority' | 'person';

function newLabel(noun: LabelNoun, labels: Label[]): Label {
  if (noun === 'status') return { id: newId(), name: 'New status', color: 'serious', kind: 'active' };
  if (noun === 'priority') return { id: newId(), name: 'New priority', color: 'p2' };
  const used = new Set(labels.map((l) => l.color));
  const color = CATEGORICAL.find((c) => !used.has(c)) ?? CATEGORICAL[labels.length % CATEGORICAL.length];
  return { id: newId(), name: 'New person', color };
}

function LabelEditor({ labels, onChange, noun }: { labels: Label[]; onChange: (labels: Label[]) => void; noun: LabelNoun }) {
  const withKind = noun === 'status';
  const update = (i: number, patch: Partial<Label>) => onChange(labels.map((l, j) => (j === i ? { ...l, ...patch } : l)));
  const move = (i: number, by: -1 | 1) => {
    const next = [...labels];
    const [item] = next.splice(i, 1);
    next.splice(i + by, 0, item);
    onChange(next);
  };
  const add = () => onChange([...labels, newLabel(noun, labels)]);
  return (
    <div className="label-editor">
      {labels.map((l, i) => (
        <div key={l.id} className="label-edit-row">
          <ColorButton color={l.color} onChange={(color) => update(i, { color })} />
          <input className="input" value={l.name} onChange={(e) => update(i, { name: e.target.value })} aria-label={noun === 'person' ? 'Name' : 'Label name'} maxLength={40} />
          <span className="label-preview" aria-hidden="true">
            <Pill color={l.color}>{l.name || '…'}</Pill>
          </span>
          {withKind && (
            <select
              className="select sm"
              value={l.kind ?? 'todo'}
              onChange={(e) => update(i, { kind: e.target.value as StatusKind })}
              aria-label={`Type of ${l.name || 'status'}`}
            >
              <option value="todo">To do</option>
              <option value="active">In progress</option>
              <option value="done">Done</option>
            </select>
          )}
          <span className="row-gap tight">
            <button type="button" className="icon-btn sm" disabled={i === 0} onClick={() => move(i, -1)} aria-label={`Move ${l.name} up`}>
              <ArrowUp size={15} />
            </button>
            <button type="button" className="icon-btn sm" disabled={i === labels.length - 1} onClick={() => move(i, 1)} aria-label={`Move ${l.name} down`}>
              <ArrowDown size={15} />
            </button>
            <button type="button" className="icon-btn sm" onClick={() => onChange(labels.filter((_, j) => j !== i))} aria-label={`Remove ${l.name}`}>
              <Trash2 size={15} />
            </button>
          </span>
        </div>
      ))}
      <button type="button" className="btn ghost sm" onClick={add}>
        <Plus size={14} aria-hidden="true" /> Add {noun}
      </button>
    </div>
  );
}

function ColorButton({ color, onChange }: { color: string; onChange: (color: string) => void }) {
  const pop = useAnchor();
  return (
    <>
      <button
        type="button"
        className="swatch"
        style={{ background: fillOf(color) }}
        onClick={pop.toggle}
        aria-label={`Color: ${colorName(color)}. Change color`}
      />
      <Popover anchor={pop.anchor} onClose={pop.close} label="Pick a color">
        <div className="pad">
          <ColorSwatches
            value={color}
            colors={LABEL_COLORS}
            onChange={(c) => {
              onChange(c);
              pop.close();
            }}
          />
        </div>
      </Popover>
    </>
  );
}
