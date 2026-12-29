// Ticking several tasks in a list and changing them together.

import { createContext, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { CalendarDays, Check, ChevronDown, FolderInput, Sun, Tag, Trash2, X } from 'lucide-react';
import { deleteTasks, mayReach, moveTasks, select, stopSelecting, updateTasks } from '../actions';
import { addDays, startOfWeek, todayKey } from '../lib/dates';
import { byOrder } from '../lib/logic';
import { type Row, tasksBetween } from '../lib/selection';
import { selectingAtom, selectionAtom, useAtom, useDb } from '../state';
import type { Label, Task } from '../types';
import { LabelPicker, Popover, useAnchor, useEscape } from './ui';

/** The rows of a list in the order they are shown, so Shift+click can select everything in between. */
const RowsContext = createContext<Row[]>([]);
let lastPicked: Row | null = null;

export function Selectable({ rows, children }: { rows: Row[]; children: ReactNode }) {
  const selecting = useAtom(selectingAtom);
  // Leaving the page or filtering a task away also takes it out of the selection.
  const key = rows.map((r) => r.id).join();
  useEffect(() => {
    const visible = new Set(rows.map((r) => r.id));
    const kept = [...selectionAtom.get()].filter((id) => visible.has(id));
    if (kept.length !== selectionAtom.get().size) select(kept);
  }, [key]);
  useEffect(() => stopSelecting, []);
  return (
    <RowsContext.Provider value={rows}>
      <div className={selecting ? 'selecting' : undefined}>{children}</div>
    </RowsContext.Provider>
  );
}

/** `section` tells the rows of a task apart in a list that has it more than once. */
export function SelectBox({ task, section }: { task: Task; section?: string }) {
  const rows = useContext(RowsContext);
  const selection = useAtom(selectionAtom);
  const ref = useRef<HTMLButtonElement>(null);
  const selected = selection.has(task.id);
  // Marks the row from here, so the other cells don't have to be rendered again for it.
  useLayoutEffect(() => {
    ref.current?.closest('.trow, .wrow')?.toggleAttribute('data-selected', selected);
  }, [selected]);
  if (!rows.length) return null;
  return (
    <button
      ref={ref}
      type="button"
      role="checkbox"
      aria-checked={selected}
      aria-label={`Select ${task.title}`}
      title="Select. Hold Shift to select everything in between."
      className={`select-box${selection.size ? ' shown' : ''}`}
      onClick={(e) => {
        const next = new Set(selection);
        const row = { id: task.id, section };
        for (const id of e.shiftKey ? tasksBetween(rows, lastPicked, row) : [task.id]) {
          if (selected) next.delete(id);
          else next.add(id);
        }
        lastPicked = row;
        select(next);
      }}
    >
      {selected && <Check size={12} strokeWidth={3.4} aria-hidden="true" />}
    </button>
  );
}

/** Selects or clears a whole section of a list. Shows when you point at the section or have a selection. */
export function SelectAll({ ids, name }: { ids: string[]; name: string }) {
  const selection = useAtom(selectionAtom);
  const selecting = useAtom(selectingAtom);
  if (!ids.length) return null;
  const all = ids.every((id) => selection.has(id));
  return (
    <button
      type="button"
      className={`btn ghost sm select-all${selection.size || selecting ? ' shown' : ''}`}
      aria-label={`${all ? 'Deselect' : 'Select'} all in ${name}`}
      onClick={() => select(all ? [...selection].filter((id) => !ids.includes(id)) : [...selection, ...ids])}
    >
      {all ? 'Deselect all' : 'Select all'}
    </button>
  );
}

/** Phones have no room for checkboxes, so there this turns the tasks' own circles into them. */
export function SelectToggle() {
  const selecting = useAtom(selectingAtom);
  return (
    <button type="button" className="btn select-toggle" aria-pressed={selecting} onClick={() => (selecting ? stopSelecting() : selectingAtom.set(true))}>
      {selecting ? 'Done' : 'Select'}
    </button>
  );
}

export function BulkBar() {
  const db = useDb();
  const selection = useAtom(selectionAtom);
  useEscape(stopSelecting, selection.size > 0);
  const tasks = useMemo(() => db.tasks.filter((t) => selection.has(t.id)), [db.tasks, selection]);
  if (!tasks.length) return null;
  const { settings } = db;
  const ids = tasks.map((t) => t.id);
  const today = todayKey();
  /** The value all selected tasks share, if they do. */
  const shared = <T,>(read: (t: Task) => T): T | undefined => (tasks.every((t) => read(t) === read(tasks[0])) ? read(tasks[0]) : undefined);
  return (
    <div className="bulk-bar" role="toolbar" aria-label={`Change ${ids.length} selected tasks`}>
      <strong className="num">{ids.length} selected</strong>
      <BulkLabel name="Status" labels={settings.statuses} value={shared((t) => t.statusId)} onPick={(id) => id && updateTasks(ids, { statusId: id })} />
      <BulkLabel name="Priority" labels={settings.priorities} value={shared((t) => t.priorityId)} none="No priority" onPick={(id) => updateTasks(ids, { priorityId: id })} />
      <BulkLabel name="Owner" labels={settings.people} value={shared((t) => t.ownerId)} none="No owner" onPick={(id) => updateTasks(ids, { ownerId: id })} />
      <BulkDue ids={ids} />
      <BulkTags tasks={tasks} />
      <BulkMove ids={ids} />
      <button type="button" className="btn sm" onClick={() => updateTasks(ids, { plannedFor: today })}>
        <Sun size={14} aria-hidden="true" /> Plan today
      </button>
      <button type="button" className="btn sm danger-ghost" onClick={() => deleteTasks(ids)}>
        <Trash2 size={14} aria-hidden="true" /> Delete
      </button>
      <button type="button" className="icon-btn sm" onClick={stopSelecting} aria-label="Clear the selection">
        <X size={16} />
      </button>
    </div>
  );
}

function BulkLabel({ name, labels, value, none, onPick }: { name: string; labels: Label[]; value: string | null | undefined; none?: string; onPick: (id: string | null) => void }) {
  const { anchor, toggle, close } = useAnchor();
  return (
    <>
      <button type="button" className="btn sm" onClick={toggle} aria-haspopup="listbox" aria-expanded={Boolean(anchor)}>
        {name} <ChevronDown size={13} aria-hidden="true" />
      </button>
      <LabelPicker anchor={anchor} onClose={close} labels={labels} value={value === undefined ? '' : value} noneLabel={none} onPick={onPick} />
    </>
  );
}

function BulkDue({ ids }: { ids: string[] }) {
  const pop = useAnchor();
  const today = todayKey();
  const set = (dueDate: string | null) => {
    updateTasks(ids, { dueDate });
    pop.close();
  };
  return (
    <>
      <button type="button" className="btn sm" onClick={pop.toggle} aria-expanded={Boolean(pop.anchor)}>
        <CalendarDays size={14} aria-hidden="true" /> Due
      </button>
      <Popover anchor={pop.anchor} onClose={pop.close} label="Due date" className="menu">
        <div className="bulk-menu">
          {[
            ['Today', today],
            ['Tomorrow', addDays(today, 1)],
            ['Next Monday', addDays(startOfWeek(today, 1), 7)],
            ['No due date', null],
          ].map(([label, date]) => (
            <button key={label} type="button" className="menu-item" onClick={() => set(date)}>
              {label}
            </button>
          ))}
          <label className="field pad">
            <span>Another day</span>
            <input className="input sm" type="date" onChange={(e) => e.target.value.length === 10 && !e.target.value.startsWith('0') && set(e.target.value)} />
          </label>
        </div>
      </Popover>
    </>
  );
}

function BulkTags({ tasks }: { tasks: Task[] }) {
  const db = useDb();
  const pop = useAnchor();
  const [text, setText] = useState('');
  const ids = tasks.map((t) => t.id);
  const used = [...new Set(tasks.flatMap((t) => t.tags))].sort((a, b) => a.localeCompare(b));
  const add = () => {
    const tag = text.trim().replace(/^#/, '');
    if (tag) updateTasks(ids, (t) => ({ tags: t.tags.includes(tag) ? t.tags : [...t.tags, tag] }), 'add tag');
    setText('');
  };
  return (
    <>
      <button type="button" className="btn sm" onClick={pop.toggle} aria-expanded={Boolean(pop.anchor)}>
        <Tag size={14} aria-hidden="true" /> Tags
      </button>
      <Popover anchor={pop.anchor} onClose={pop.close} label="Tags" className="top-sheet">
        <form
          className="form compact"
          onSubmit={(e) => {
            e.preventDefault();
            add();
          }}
        >
          <label className="field">
            <span>Add a tag to all of them</span>
            <input className="input" list="all-tags" autoFocus value={text} onChange={(e) => setText(e.target.value)} placeholder="Tag, then Enter" />
          </label>
          <TagSuggestions tasks={db.tasks} />
          {used.length > 0 && (
            <div className="tag-cloud" role="group" aria-label="Remove a tag">
              {used.slice(0, 12).map((tag) => (
                <span key={tag} className="tag">
                  #{tag}
                  <button type="button" aria-label={`Remove tag ${tag}`} onClick={() => updateTasks(ids, (t) => ({ tags: t.tags.filter((x) => x !== tag) }), 'remove tag')}>
                    <X size={11} />
                  </button>
                </span>
              ))}
            </div>
          )}
        </form>
      </Popover>
    </>
  );
}

/** Tags that exist already, offered while typing one, so near-duplicates don't pile up. */
export function TagSuggestions({ tasks }: { tasks: Task[] }) {
  const tags = useMemo(() => [...new Set(tasks.flatMap((t) => t.tags))].sort((a, b) => a.localeCompare(b)), [tasks]);
  return (
    <datalist id="all-tags">
      {tags.map((tag) => (
        <option key={tag} value={tag} />
      ))}
    </datalist>
  );
}

function BulkMove({ ids }: { ids: string[] }) {
  const db = useDb();
  const pop = useAnchor();
  const projects = db.projects.filter((p) => p.status !== 'archived').sort(byOrder);
  return (
    <>
      <button type="button" className="btn sm" onClick={pop.toggle} aria-expanded={Boolean(pop.anchor)}>
        <FolderInput size={14} aria-hidden="true" /> Move
      </button>
      <Popover anchor={pop.anchor} onClose={pop.close} label="Move to a group" className="menu">
        <div className="bulk-menu">
          {projects.map((p) => (
            <div key={p.id} role="group" aria-label={p.name}>
              <h3 className="menu-head">
                <span aria-hidden="true">{p.icon}</span> {p.name}
              </h3>
              {db.groups
                .filter((g) => g.projectId === p.id)
                .sort(byOrder)
                .map((g) => (
                  <button
                    key={g.id}
                    type="button"
                    className="menu-item"
                    onClick={async () => {
                      pop.close();
                      if (await mayReach(db.tasks.filter((t) => ids.includes(t.id)), p.members)) moveTasks(ids, g.id);
                    }}
                  >
                    {g.name}
                  </button>
                ))}
            </div>
          ))}
        </div>
      </Popover>
    </>
  );
}
