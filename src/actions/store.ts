// Every change goes through commit(): it adds what follows from the change (automations, the
// next occurrence of a repeating task, notifications), remembers how to undo all of it as one
// step, shows it at once and saves it.

import { type Context, describeAutomation, onlyCounts } from '../lib/automations';
import { formatRelativeInline, todayKey } from '../lib/dates';
import { type Effects, withEffects } from '../lib/effects';
import { newId } from '../lib/ids';
import { newDay } from '../lib/morning';
import { ownStart } from '../lib/start';
import { combine, recordOf, sameValue, toStore } from '../lib/wire';
import { accountsAtom, atom, dbAtom, sessionAtom, syncAtom } from '../state';
import { lastRefresh, save } from '../sync/sync';
import type { Changes, DB, RawRecord, WireCollection, WireRecord } from '../types';
import { dismissToast, toast } from './feedback';

const MAX_STEPS = 100;
/** Edits of the same text closer together than this are undone in one go. */
const MERGE_MS = 5000;

export interface Step {
  /** What was done, to complete "Undo …": "delete task". */
  label: string;
  undo: Changes;
  redo: Changes;
  merge?: string;
  at: number;
  /** The message that offers to undo it, which goes away when that happens some other way. */
  message?: number;
}

const past: Step[] = [];
const future: Step[] = [];

/** What undo and redo would do now, or null when there is nothing. */
export const historyAtom = atom<{ undo: string | null; redo: string | null }>({ undo: null, redo: null });

export function db(): DB {
  const current = dbAtom.get();
  if (!current) throw new Error('Data is not loaded yet');
  return current;
}

export const now = () => new Date().toISOString();
export const put = <T extends WireRecord>(c: WireCollection, d: T) => ({ c, d });
export const del = (c: WireCollection, id: string) => ({ c, id });

function context(): Context {
  const session = sessionAtom.get();
  const user = session?.user;
  return { me: user?.id ?? '', myName: user?.name || 'Someone', accounts: session?.accounts ?? false, today: todayKey(), now: now(), newId };
}

/** `merge` names a text being typed, so a burst of saves becomes one undo step. */
export function commit(changes: Changes, label: string, merge?: string): Step | null {
  const before = dbAtom.get();
  if (!before) return null;
  const effects = withEffects(before, changes, context());
  const step = keep(before, effects.changes, label, merge);
  if (step) mention(effects, step);
  return step;
}

/** For what happened elsewhere: no automation reacts to it, and nobody hears about it. */
export function commitQuietly(changes: Changes, label: string): Step | null {
  const before = dbAtom.get();
  return before && keep(before, changes, label);
}

function keep(before: DB, changes: Changes, label: string, merge?: string): Step | null {
  const complete = toStore(before, changes);
  if (!complete.put.length && !complete.del.length) return null;
  const step = remember({ label, undo: inverse(before, complete), redo: { put: complete.put, del: complete.del }, merge, at: Date.now() });
  save(complete);
  return step;
}

function remember(step: Step): Step {
  const last = past.at(-1);
  future.length = 0;
  if (last && step.merge && last.merge === step.merge && step.at - last.at < MERGE_MS) {
    Object.assign(last, { undo: combine([step.undo, last.undo]), redo: combine([last.redo, step.redo]), at: step.at });
    showHistory();
    return last;
  }
  past.push(step);
  if (past.length > MAX_STEPS) past.shift();
  showHistory();
  return step;
}

function mention({ ran, next }: Effects, step: Step) {
  const action = { label: 'Undo', run: () => undoStep(step) };
  if (ran.length === 1) toast(`Automation: ${describeAutomation(ran[0], db()).actions.join(' and ')}`, 'info', action);
  else if (ran.length) toast(`${ran.length} automations ran`, 'info', action);
  if (next.length === 1) toast(`The next one is due ${formatRelativeInline(next[0].dueDate!)}.`, 'info', action);
}

// ---------- undo

/** The changes that take back a change, going by how things are `before` it. */
export function inverse(before: DB, changes: Changes): Changes {
  const out: Changes = { put: [], del: [] };
  const restore = (c: WireCollection, id: string, fields?: string[]) => {
    const record = recordOf(before, c, id);
    if (!record) out.del.push({ c, id });
    else if (!fields) out.put.push({ c, d: record });
    else out.put.push({ c, d: Object.fromEntries(['id', ...fields].map((key) => [key, record[key]])) as RawRecord, patch: true });
  };
  for (const { c, id } of changes.del) if (recordOf(before, c, id)) restore(c, id);
  for (const { c, d, patch } of changes.put) restore(c, d.id, patch && Object.keys(d).filter((key) => key !== 'id'));
  return out;
}

/**
 * The part of `to` whose records are still as `from` left them. The rest was changed since, so it
 * stays. Only what `from` changed counts: someone else may have edited other fields meanwhile.
 */
export function stillApplies(current: DB, from: Changes, to: Changes): { changes: Changes; skipped: number } {
  const left = new Map(from.put.map((p) => [`${p.c}/${p.d.id}`, p.d as RawRecord]));
  const untouched = (c: WireCollection, id: string) => {
    const record = recordOf(current, c, id);
    const was = left.get(`${c}/${id}`);
    if (!was || !record) return !was && !record;
    // Where an update is only follows from where its task is.
    return Object.keys(was).every((key) => key === 'updatedAt' || (c === 'updates' && key === 'projectId') || sameValue(record[key], was[key]));
  };
  const put = to.put.filter((p) => untouched(p.c, p.d.id));
  const del = to.del.filter((x) => untouched(x.c, x.id));
  // That an automation ran again since isn't worth mentioning.
  const stays = to.put.filter((p) => !put.includes(p) && !onlyCounts(p)).length;
  return { changes: { put, del }, skipped: stays + to.del.length - del.length };
}

function apply(from: Changes, to: Changes, done: string) {
  const { changes, skipped } = stillApplies(db(), from, to);
  const count = changes.put.length + changes.del.length;
  if (count) save(changes);
  if (!count) toast('That was changed again since, so it can’t be undone.', 'error');
  else toast(skipped ? `${done} Some of it was changed again since and stays as it is.` : done);
}

const showHistory = () => historyAtom.set({ undo: past.at(-1)?.label ?? null, redo: future.at(-1)?.label ?? null });

export function undo() {
  const step = past.at(-1);
  if (step) undoStep(step);
  else toast('Nothing to undo.');
}

/** Undoes one step, also when others came after it. */
export function undoStep(step: Step) {
  const i = past.indexOf(step);
  if (i < 0) return;
  past.splice(i, 1);
  future.push(step);
  if (step.message) dismissToast(step.message);
  showHistory();
  apply(step.redo, step.undo, `Undone: ${step.label}.`);
}

export function redo() {
  const step = future.pop();
  if (!step) return toast('Nothing to redo.');
  past.push({ ...step, merge: undefined });
  showHistory();
  apply(step.undo, step.redo, `Done again: ${step.label}.`);
}

export function forgetHistory() {
  past.length = 0;
  future.length = 0;
  showHistory();
}

/** Says what happened, with a button to take it back. */
export function toastUndo(message: string, step: Step | null): number {
  const id = toast(message, 'info', step ? { label: 'Undo', run: () => undoStep(step) } : undefined);
  if (step) step.message = id;
  return id;
}

// ---------- starting out, and a new day

/** What is on screen is what the server has, as of today. */
const upToDate = () => syncAtom.get().state === 'saved' && new Date(lastRefresh()).toDateString() === new Date().toDateString();

/** Gives everyone an Inbox that only they can see. That happens once: one you delete doesn't come back. */
export function settleIn() {
  const current = dbAtom.get();
  const session = sessionAtom.get();
  const accounts = accountsAtom.get(); // Arrives a moment after the data.
  if (!current || current.settings.inboxProject || !session?.accounts || !session.user || !accounts.length || !upToDate()) return;
  const { id } = session.user;
  const alone = !accounts.some((a) => a.id !== id && !a.waiting);
  const changes = ownStart(current, session.user, alone, todayKey());
  save(toStore(current, changes));
  if (current.projects.some((p) => !p.members && changes.put.some((x) => x.c === 'projects' && x.d.id === p.id))) toast('Only you can see your Inbox now.');
}

let startedDay = '';

/** Once a day, when this tab is up to date: date-based automations and a reminder of what is due. */
export function startDay() {
  const today = todayKey();
  const current = dbAtom.get();
  if (!current || startedDay === today || !upToDate()) return;
  startedDay = today;
  const changes = newDay(current, context());
  if (changes) save(toStore(current, changes));
}

export function watchDays() {
  syncAtom.subscribe(settleIn);
  accountsAtom.subscribe(settleIn);
  syncAtom.subscribe(startDay);
  setInterval(startDay, 60_000);
}
