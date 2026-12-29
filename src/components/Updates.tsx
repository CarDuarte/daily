// Updates on a task: a field to write one, and below it what was written so far, newest first.

import { type ReactNode, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { AtSign, Ellipsis, Pencil, Trash2 } from 'lucide-react';
import { addUpdate, deleteUpdate, editUpdate } from '../actions';
import { formatMoment } from '../lib/dates';
import { plain } from '../lib/filter';
import { listed } from '../lib/logic';
import { piecesOf, whoHears } from '../lib/mentions';
import { canSee, nameOf, personOf } from '../lib/people';
import { updatesOn } from '../lib/updates';
import { accountsAtom, openPartAtom, sessionAtom, useAtom, useDb, useMe } from '../state';
import { keepDraft, readDraft } from '../sync/drafts';
import type { Task, Update } from '../types';
import { useWanted } from './Subtasks';
import { Avatar, Menu, useAnchor } from './ui';

/** There is more below, so a long history stays folded until someone wants to see it. */
const SHOWN = 5;
const MAX_OFFERED = 6;

/**
 * Text being written stays in this browser, so closing the task in the middle of it loses nothing.
 * `id` is the task or the update it is for, and `was` the text before an edit. The last value tells
 * whether something was left from an earlier time.
 */
function useDraft(id: string, was = ''): [string, (text: string) => void, boolean] {
  const key = `${useMe().id}.${id}`;
  const [left] = useState(() => readDraft(key));
  const [draft, setDraft] = useState(left || was);
  const change = (text: string) => {
    setDraft(text);
    keepDraft(key, text === was ? '' : text);
  };
  return [draft, change, left !== ''];
}

export function UpdatesSection({ task }: { task: Task }) {
  const { updates } = useDb();
  const written = useMemo(() => updatesOn(updates)(task), [updates, task.id, task.projectId]);
  const wanted = useAtom(openPartAtom);
  const [all, setAll] = useState(false);
  const [draft, setDraft] = useDraft(task.id);
  const add = () => {
    addUpdate(task.id, draft);
    setDraft('');
  };
  const folded = !all && !written.slice(SHOWN).some((u) => u.id === wanted);
  const earlier = folded ? Math.max(0, written.length - SHOWN) : 0;

  return (
    <section className="drawer-section">
      <h3>Updates {written.length > 0 && <span className="count">{written.length}</span>}</h3>
      <UpdateForm task={task} text={draft} onChange={setDraft} onSubmit={add} label="Write an update">
        <button type="button" className="btn primary sm" disabled={!draft.trim()} onClick={add} title="Ctrl+Enter">
          Add update
        </button>
      </UpdateForm>
      {written.length > 0 && (
        <ul className={`updates${earlier ? ' more' : ''}`}>
          {(earlier ? written.slice(0, SHOWN) : written).map((u) => (
            <UpdateRow key={u.id} task={task} update={u} />
          ))}
        </ul>
      )}
      {earlier > 0 && (
        <button type="button" className="btn ghost sm earlier" onClick={() => setAll(true)}>
          Show {earlier} earlier {earlier === 1 ? 'update' : 'updates'}
        </button>
      )}
    </section>
  );
}

function UpdateRow({ task, update }: { task: Task; update: Update }) {
  const { settings } = useDb();
  const accounts = useAtom(accountsAtom);
  const withAccounts = useAtom(sessionAtom)?.accounts;
  const me = useMe();
  const menu = useAnchor();
  const { by, text, createdAt, updatedAt } = update;
  const [draft, setDraft, begun] = useDraft(update.id, text);
  const [editing, setEditing] = useState<'now' | 'before' | null>(begun ? 'before' : null);
  const { ref, wanted } = useWanted<HTMLLIElement>(update.id);
  // The names of the accounts arrive a moment after the data, and not at all without a connection.
  const name = withAccounts && by ? nameOf(settings, accounts, by) ?? (accounts.length ? 'Someone who left' : 'Someone') : null;
  const edit = () => {
    setDraft(text);
    setEditing('now');
  };
  const stop = () => {
    setDraft(text);
    setEditing(null);
  };
  const save = () => {
    if (!draft.trim()) return;
    editUpdate(update.id, draft);
    stop();
  };

  return (
    <li ref={ref} className={`update${wanted ? ' wanted' : ''}`}>
      {name ? <Avatar name={name} color={personOf(settings, by!)?.color ?? 'gray'} /> : <span className="update-stop" aria-hidden="true" />}
      <div className="min0">
        <p className="update-head">
          {name && <strong>{name}</strong>}
          <time dateTime={createdAt}>{formatMoment(createdAt)}</time>
          {updatedAt > createdAt && <span title={`Edited ${formatMoment(updatedAt)}`}>· edited</span>}
        </p>
        {!editing ? (
          <p className="update-text">
            <UpdateText text={text} />
          </p>
        ) : (
          <UpdateForm task={task} text={draft} onChange={setDraft} onSubmit={save} onCancel={stop} focus={editing === 'now'} before={text} label="Edit your update">
            <button type="button" className="btn ghost sm" onClick={stop}>
              Cancel
            </button>
            <button type="button" className="btn primary sm" disabled={!draft.trim()} onClick={save} title="Ctrl+Enter">
              Save
            </button>
          </UpdateForm>
        )}
      </div>
      {!editing && (
        <button type="button" className="icon-btn sm reveal" onClick={menu.toggle} aria-label={`Actions for the update of ${formatMoment(createdAt)}`} aria-expanded={Boolean(menu.anchor)}>
          <Ellipsis size={16} />
        </button>
      )}
      <Menu
        anchor={menu.anchor}
        onClose={menu.close}
        items={[
          // Everyone who sees a task can change it, but not what someone else said.
          ...(!withAccounts || by === me.id ? [{ label: 'Edit', icon: <Pencil size={15} />, onSelect: edit }] : []),
          { label: 'Delete', icon: <Trash2 size={15} />, danger: true, onSelect: () => deleteUpdate(update.id) },
        ]}
      />
    </li>
  );
}

function UpdateText({ text }: { text: string }) {
  const { people } = useDb().settings;
  return piecesOf(text, people).map((piece, i) => {
    if (piece.as === 'mention') return <b key={i}>{piece.text}</b>;
    if (piece.as !== 'link') return piece.text;
    return (
      <a key={i} href={piece.text} target="_blank" rel="noreferrer">
        {piece.text}
      </a>
    );
  });
}

/** The "@" someone is typing a name behind, right before the cursor. */
const TYPING_NAME = /(?<![\p{L}\p{N}._%+-])@([\p{L}\p{M}\p{N}'’.-]*)$/u;

/** A field that grows with its text. It helps with names after "@", and says who will hear of the update. */
function UpdateForm({
  task,
  text,
  onChange,
  onSubmit,
  onCancel,
  focus = false,
  before = null,
  label,
  children,
}: {
  task: Task;
  text: string;
  onChange: (text: string) => void;
  onSubmit: () => void;
  onCancel?: () => void;
  /** Begin with the cursor at the end of the text. */
  focus?: boolean;
  /** The text before an edit. */
  before?: string | null;
  label: string;
  children: ReactNode;
}) {
  const db = useDb();
  const me = useMe();
  const withAccounts = useAtom(sessionAtom)?.accounts;
  const ref = useRef<HTMLTextAreaElement>(null);
  const [selected, setCursor] = useState(text.length);
  /** Adding an update empties the field without moving the cursor there. */
  const cursor = Math.min(selected, text.length);
  /** Once open it stays that way: folding up under the pointer would make a click further down miss. */
  const [open, setOpen] = useState(text !== '');
  /** Where the cursor goes next, for example behind a name that was filled in. */
  const goTo = useRef(focus ? text.length : null);

  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${el.scrollHeight}px`;
    if (goTo.current === null) return;
    el.focus();
    el.setSelectionRange(goTo.current, goTo.current);
    setCursor(goTo.current);
    goTo.current = null;
  }, [text]);

  // Whoever can hear of it: people with an account who see the project.
  const people = withAccounts ? db.settings.people.filter((p) => p.account && p.account !== me.id && canSee(db, task.projectId, p.account)) : [];
  const typing = people.length ? TYPING_NAME.exec(text.slice(0, cursor)) : null;
  const wanted = plain(typing?.[1] ?? '');
  const offered = typing ? people.filter((p) => plain(p.name) !== wanted && p.name.split(/\s+/).some((part) => plain(part).startsWith(wanted))).slice(0, MAX_OFFERED) : [];
  const { told, cannot } = withAccounts && text.trim() ? whoHears(db, task, text, me.id, before) : { told: [], cannot: [] };

  const fillIn = (from: number, inserted: string) => {
    goTo.current = from + inserted.length;
    onChange(text.slice(0, from) + inserted + text.slice(cursor));
  };
  const complete = (name: string) => fillIn(cursor - typing![1].length - 1, `@${name}${/^\s/.test(text.slice(cursor)) ? '' : ' '}`);
  const beginName = () => fillIn(cursor, `${/\S$/.test(text.slice(0, cursor)) ? ' ' : ''}@`);

  return (
    <div className={`update-form${open ? ' open' : ''}`}>
      <textarea
        ref={ref}
        rows={1}
        value={text}
        placeholder={people.length ? 'What’s new? Use @ to notify someone' : 'What’s new?'}
        aria-label={label}
        onFocus={() => setOpen(true)}
        onChange={(e) => {
          setCursor(e.target.selectionStart);
          onChange(e.target.value);
        }}
        onSelect={(e) => setCursor(e.currentTarget.selectionStart)}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
            e.preventDefault();
            onSubmit();
          } else if (e.key === 'Escape' && onCancel) {
            e.stopPropagation();
            onCancel();
          }
        }}
      />
      {offered.length > 0 && (
        <div className="update-names" role="group" aria-label="People to notify">
          {offered.map((p) => (
            // The field keeps the focus, so on a phone the keyboard stays.
            <button key={p.id} type="button" className="btn sm" onMouseDown={(e) => e.preventDefault()} onClick={() => complete(p.name)}>
              <Avatar name={p.name} color={p.color} /> {p.name}
            </button>
          ))}
        </div>
      )}
      <div className="update-foot">
        {people.length > 0 && (
          <button type="button" className="icon-btn sm" onMouseDown={(e) => e.preventDefault()} onClick={beginName} aria-label="Mention someone" title="Mention someone">
            <AtSign size={16} />
          </button>
        )}
        <p className="grow muted small" aria-live="polite">
          {[
            told.length > 0 && `${listed(told.map((r) => r.person.name))} will be notified.`,
            cannot.length > 0 && `${listed(cannot.map((p) => p.name))} can’t see this project and won’t be notified.`,
          ]
            .filter(Boolean)
            .join(' ')}
        </p>
        {children}
      </div>
    </div>
  );
}
