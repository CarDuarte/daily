// Every change goes through commit(): it adds what follows from the change (automations, the
// next occurrence of a repeating task, notifications), remembers how to undo all of it as one
// step, shows it at once and saves it.

import type { Context } from '../lib/automations';
import { describeAutomation } from '../lib/automations';
import { formatRelativeInline, todayKey } from '../lib/dates';
import { type Effects, withEffects } from '../lib/effects';
import { newId } from '../lib/ids';
import { newDay } from '../lib/morning';
import { recordOf, splitPersonal } from '../lib/wire';
import { atom, dbAtom, sessionAtom, syncAtom } from '../state';
import { lastRefresh, save } from '../sync/sync';
import type { Changes, DB, RawRecord, WireCollection, WireRecord } from '../types';
import { toast } from './feedback';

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
  const complete = splitPersonal(before, effects.changes);
  if (!complete.put.length && !complete.del.length) return null;
  const step: Step = { label, undo: inverse(before, complete), redo: { put: complete.put, del: complete.del }, merge, at: Date.now() };
  const remembered = remember(step);
  save(complete);
  mention(effects, remembered);
  return remembered;
}

function remember(step: Step): Step {
  const last = past.at(-1);
  future.length = 0;
  if (last && step.merge && last.merge === step.merge && step.at - last.at < MERGE_MS) {
    Object.assign(last, { redo: step.redo, at: step.at });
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

const keysOf = (changes: Changes) => new Map([...changes.del.map((x) => [`${x.c}/${x.id}`, x] as const), ...changes.put.map((p) => [`${p.c}/${p.d.id}`, { c: p.c, id: p.d.id }] as const)]);

/** The changes that put everything a change touches back to how it is in `before`. */
export function inverse(before: DB, changes: Changes): Changes {
  const out: Changes = { put: [], del: [] };
  for (const { c, id } of keysOf(changes).values()) {
    const record = recordOf(before, c, id);
    if (record) out.put.push({ c, d: record });
    else out.del.push({ c, id });
  }
  return out;
}

/** The same revision of a record. The database may order an object's keys differently. */
function same(a: RawRecord | undefined, b: RawRecord | undefined): boolean {
  if (!a || !b) return a === b;
  if (a.updatedAt && b.updatedAt) return a.updatedAt === b.updatedAt;
  return stable(a) === stable(b);
}

const stable = (value: unknown): string =>
  JSON.stringify(value, (_, v: unknown) =>
    v && typeof v === 'object' && !Array.isArray(v) ? Object.fromEntries(Object.entries(v).sort(([x], [y]) => (x < y ? -1 : 1))) : v,
  );

/** The part of `to` whose records are still as `from` left them. The rest was changed since, so it stays. */
export function stillApplies(current: DB, from: Changes, to: Changes): { changes: Changes; skipped: number } {
  const left = new Map(from.put.map((p) => [`${p.c}/${p.d.id}`, p.d as RawRecord]));
  const untouched = ({ c, id }: { c: WireCollection; id: string }) => same(recordOf(current, c, id), left.get(`${c}/${id}`));
  const changes: Changes = {
    put: to.put.filter((p) => untouched({ c: p.c, id: p.d.id })),
    del: to.del.filter(untouched),
  };
  return { changes, skipped: to.put.length + to.del.length - changes.put.length - changes.del.length };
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
export function toastUndo(message: string, step: Step | null) {
  toast(message, 'info', step ? { label: 'Undo', run: () => undoStep(step) } : undefined);
}

// ---------- a new day

let startedDay = '';

/** Once a day, when this tab is up to date: date-based automations and a reminder of what is due. */
export function startDay() {
  const today = todayKey();
  const current = dbAtom.get();
  if (!current || startedDay === today || syncAtom.get().state !== 'saved' || new Date(lastRefresh()).toDateString() !== new Date().toDateString()) return;
  startedDay = today;
  const changes = newDay(current, context());
  if (changes) save(splitPersonal(current, changes));
}

export function watchDays() {
  syncAtom.subscribe(startDay);
  setInterval(startDay, 60_000);
}
