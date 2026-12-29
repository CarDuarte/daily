// Keeps the screen, this browser and the server in step.
//
// save() shows a change at once and puts it in the outbox; sync() delivers the outbox in order
// and retries until the server has it. Every write gives the server's data a new version. When a
// write turns out to be based on a version this tab hasn't seen, someone else or another device
// saved something, and sync() fetches it, keeping the edits that are still waiting on top.

import { errorMessage, openTask, toast } from '../actions/feedback';
import { onlyCounts } from '../lib/automations';
import { todayKey } from '../lib/dates';
import { buildSeed } from '../lib/logic';
import { applyChanges, applyStored, everything, fromServer, toCollections } from '../lib/wire';
import { dbAtom, openTaskAtom, sessionAtom, storageAtom, syncAtom, uploadsAtom } from '../state';
import type { Changes, DB, Notice, RawCollections, SaveResult, SessionInfo } from '../types';
import { api, ApiError, byteLength, setUser } from './api';
import * as copy from './cache';
import { eraseDrafts } from './drafts';
import * as outbox from './outbox';

const MAX_REQUEST_BYTES = 2_000_000;
const MAX_RETRY_SECONDS = 60;
/** With other people around, changes are looked for this often, as long as someone is using the page. */
const POLL_MS = 45_000;
const IDLE_AFTER_MS = 5 * 60_000;

let userId = '';
/** The version of the server's data that this tab shows, not counting changes still waiting. */
let version: string | null = null;
let behind = false;
let lastChecked = 0;
let lastActive = 0;
let failures = 0;
let retryTimer: ReturnType<typeof setTimeout> | undefined;

/** Ends a sync that was still going when someone else signed in, or you signed out. */
class SomeoneElse extends Error {}

/** Waits for the server's answer, which only counts if this tab still shows the same person's data. */
async function answer<T>(request: Promise<T>): Promise<T> {
  const who = userId;
  const result = await request.then(
    (value) => () => value,
    (err: unknown) => () => {
      throw err;
    },
  );
  if (who !== userId) throw new SomeoneElse();
  return result();
}

// ---------- saving

/** Applies a change to the screen and queues it for the server. */
export function save(changes: Changes) {
  const db = dbAtom.get();
  if (!db) return;
  dbAtom.set(applyChanges(db, changes));
  outbox.add(changes);
  tell({ type: 'changes', changes });
  keepCopySoon();
  void sync();
}

async function deliver() {
  let oneByOne = false;
  for (;;) {
    const waiting = outbox.list();
    if (!waiting.length) return;
    showStatus('saving');
    const entries = oneByOne ? waiting.slice(0, 1) : waiting;
    const changes = outbox.merge(entries);
    try {
      const refused = [];
      for (const part of inParts(changes)) refused.push(...accept(await answer(api.batch(part))));
      outbox.remove(entries);
      if (refused.length) await startOver(explain(changes, refused));
    } catch (err) {
      if (!(err instanceof ApiError && err.refused)) {
        outbox.compact(waiting);
        throw err;
      }
      if (entries.length > 1) {
        oneByOne = true; // Find the one it objects to and keep the others.
        continue;
      }
      outbox.remove(entries);
      await startOver(`A change couldn’t be saved: ${err.message}`);
    }
  }
}

type Refused = NonNullable<SaveResult['refused']>;

/** Nothing was saved in between that this tab doesn't show. Without a base, everything has to be loaded again. */
const follows = (base: string | null) => base !== null && base === version;

function accept({ base, version: next, refused = [] }: SaveResult): Refused {
  if (follows(base)) version = next;
  else behind = true;
  tell({ type: 'saved', base, version: next });
  return refused;
}

/** Names what was deleted, or isn't shared any more, before a change to it arrived. */
function explain({ put }: Changes, refused: Refused): string | null {
  const db = dbAtom.get();
  const late = put.filter((p) => !onlyCounts(p) && refused.some((r) => r.c === p.c && r.id === p.d.id));
  // Someone's words only count when they are lost by themselves: with their task it is enough to name that.
  const records = late.filter((p) => ['projects', 'groups', 'tasks', 'automations'].includes(p.c));
  const lost = records.length ? records : late.filter((p) => p.c === 'updates' && 'text' in p.d);
  if (!lost.length) return null;
  const [{ c, d }] = lost;
  const name = c === 'tasks' ? db?.tasks.find((t) => t.id === d.id)?.title : c === 'projects' ? db?.projects.find((p) => p.id === d.id)?.name : undefined;
  return lost.length === 1 && name
    ? `“${name}” was deleted or is no longer shared with you, so your change to it wasn’t saved.`
    : 'Some changes weren’t saved, because what they were about was deleted or is no longer shared with you.';
}

/** Loads everything again, in all tabs, because they show something the server doesn't have. */
async function startOver(message: string | null) {
  if (message) toast(message, 'error');
  await forgetCopy();
  tell({ type: 'replaced' });
}

/** Splits a large change so each request stays under the server's size limit. */
export function inParts(changes: Changes, maxBytes = MAX_REQUEST_BYTES): Changes[] {
  const parts: Changes[] = [{ put: [], del: changes.del }];
  let size = changes.del.length ? byteLength(JSON.stringify(changes.del)) : 0;
  const makeRoom = (value: object) => {
    const length = byteLength(JSON.stringify(value));
    if (size && size + length > maxBytes) {
      parts.push({ put: [], del: [] });
      size = 0;
    }
    size += length;
    return parts[parts.length - 1];
  };
  for (const put of changes.put) makeRoom(put).put.push(put);
  // Last, so a notification never arrives before the thing it is about.
  if (changes.notify?.length) makeRoom(changes.notify).notify = changes.notify;
  return parts;
}

// ---------- loading

const withWaiting = (db: DB) => outbox.list().reduce((next, entry) => applyChanges(next, entry.changes), db);

async function pull(): Promise<void> {
  const db = dbAtom.get();
  const state = await answer(api.state(db ? version : null));
  behind = false;
  lastChecked = Date.now();
  if (state.unchanged) {
    version = state.version; // Newer when something changed that you can't see.
    return;
  }
  if (state.changes) {
    if (!db) return;
    dbAtom.set(withWaiting(applyStored(db, state.changes)));
    announce(db, state.changes);
  } else {
    storageAtom.set(state.storage);
    const fresh = fromServer(state.collections);
    if (!fresh) {
      if (db) return;
      // First run: store the welcome data. Fixed ids keep a second tab from duplicating it.
      // Loading it afterwards keeps any records that were stored before the settings existed.
      const session = sessionAtom.get();
      await answer(api.batch(everything(buildSeed(todayKey(), session?.accounts ? session.user : null))));
      return pull();
    }
    dbAtom.set(withWaiting(fresh));
  }
  version = state.version;
  keepCopySoon();
}

/** Mentions notifications that arrive while the app is open. */
function announce(before: DB, changes: Changes) {
  const known = new Set(before.inbox.map((n) => n.id));
  const fresh = changes.put.filter((p) => p.c === 'inbox' && !known.has(p.d.id) && !(p.d as Notice).read).map((p) => p.d as Notice);
  if (fresh.length > 2) toast(`${fresh.length} new notifications`);
  else {
    for (const { id, text, taskId } of fresh) {
      toast(text, 'info', taskId ? { label: 'Open', run: () => openTask(taskId, id) } : undefined);
    }
  }
}

/** Uses the data of the person this session belongs to. */
export function openFor(session: SessionInfo) {
  const id = session.user!.id;
  if (id !== userId) {
    dbAtom.set(null);
    version = null;
    behind = false;
    userId = id;
    setUser(id);
    outbox.open(id);
    openChannel();
  }
  sessionAtom.set(session);
}

/** Shows the copy in this browser while the server is asked. False when there is none. */
export async function showCopy(): Promise<boolean> {
  const saved = await copy.load();
  const db = saved && fromServer(saved.collections);
  if (!saved || !db || dbAtom.get()) return Boolean(dbAtom.get());
  openFor(saved.session);
  // An earlier version of Daily leaves out what it doesn't know. Its copy will do until everything is loaded again.
  const complete = Object.keys(toCollections(db)).every((c) => c in saved.collections);
  version = complete ? saved.version : null;
  storageAtom.set(saved.storage);
  dbAtom.set(withWaiting(db));
  return true;
}

/** Loads everything after signing in, or on a first visit; throws when that fails. */
export async function loadAll() {
  await exclusively(async () => {
    await deliver();
    await pull();
  });
  succeeded();
}

let copyTimer: ReturnType<typeof setTimeout> | undefined;

function keepCopySoon() {
  copyTimer ??= setTimeout(keepCopy, 1500);
}

function keepCopy() {
  clearTimeout(copyTimer);
  copyTimer = undefined;
  const db = dbAtom.get();
  const session = sessionAtom.get();
  // Changes that only exist in this tab must not end up in a copy that looks complete.
  if (!db || !version || !session?.user || outbox.hasUnstored()) return;
  void copy.save({ version, collections: toCollections(db) as RawCollections, storage: storageAtom.get(), session });
}

async function forgetCopy() {
  version = null;
  behind = true;
  clearTimeout(copyTimer);
  copyTimer = undefined;
  await copy.clear(userId);
}

// ---------- running

type Goal = 'deliver' | 'refresh';
let running: Promise<void> | null = null;
let next: Goal | null = null;

/** Delivers waiting changes; 'refresh' also looks for changes made elsewhere. */
export function sync(goal: Goal = 'deliver'): Promise<void> {
  if (next !== 'refresh') next = goal;
  running ??= (async () => {
    while (next) {
      const current: Goal = next;
      next = null;
      try {
        await exclusively(async () => {
          await deliver();
          if (current === 'refresh' || behind) await pull();
        });
        succeeded();
      } catch (err) {
        if (!(err instanceof SomeoneElse)) failed(err);
      }
    }
  })().finally(() => {
    running = null;
  });
  return running;
}

export function refreshIfStale(maxAgeMs = 30_000) {
  if (dbAtom.get() && (behind || outbox.size() || Date.now() - lastChecked > maxAgeMs)) void sync('refresh');
}

/** One tab at a time, so changes arrive in order and a refresh never misses one on its way. */
async function exclusively<T>(work: () => Promise<T>): Promise<T> {
  const who = userId;
  const begin = async () => {
    if (who !== userId) throw new SomeoneElse();
    return work();
  };
  return typeof navigator !== 'undefined' && navigator.locks ? (navigator.locks.request(`daily-sync-${who}`, begin) as Promise<T>) : begin();
}

function succeeded() {
  failures = 0;
  clearTimeout(retryTimer);
  showStatus('saved');
}

function failed(err: unknown) {
  if (err instanceof ApiError && err.status === 401) return signedOut();
  // Someone else signed in on this browser: show their data instead of mixing the two.
  if (err instanceof ApiError && err.status === 409) return window.location.reload();
  if (!(err instanceof ApiError)) console.error(err);
  failures += 1;
  showStatus('waiting', errorMessage(err));
  clearTimeout(retryTimer);
  retryTimer = setTimeout(() => void sync('refresh'), Math.min(MAX_RETRY_SECONDS, 2 ** failures) * 1000);
}

function showStatus(state: 'saved' | 'saving' | 'waiting', problem: string | null = null) {
  const waiting = outbox.size();
  const current = syncAtom.get();
  if (current.state !== state || current.waiting !== waiting || current.problem !== problem) syncAtom.set({ state, waiting, problem });
}

/** After going back to a backup: everything on the server is different now. */
export async function replacedOnServer() {
  await forgetCopy();
  tell({ type: 'replaced' });
  await sync('refresh');
}

/** The server no longer knows this browser. Waiting changes stay, for after the next sign-in. */
export function signedOut() {
  clearTimeout(retryTimer);
  void forgetCopy();
  userId = '';
  setUser(null);
  openTaskAtom.set(null);
  uploadsAtom.set([]);
  dbAtom.set(null);
  sessionAtom.set({ accounts: true, setup: null, configError: null, maxFileBytes: null, user: null });
}

/** Erases everything this browser keeps, when you sign out yourself. */
export function eraseLocal() {
  outbox.clear();
  eraseDrafts();
  tell({ type: 'signed-out' });
  signedOut();
}

export const waitingCount = () => outbox.size();

/** When this tab last heard from the server what is there. */
export const lastRefresh = () => lastChecked;

// ---------- other tabs, other people and coming back online

type Message =
  | { type: 'changes'; changes: Changes }
  | ({ type: 'saved' } & SaveResult)
  | { type: 'replaced' }
  | { type: 'signed-out' };

let channel: BroadcastChannel | null = null;
const tell = (message: Message) => channel?.postMessage(message);

function openChannel() {
  if (typeof BroadcastChannel !== 'function') return;
  channel?.close();
  channel = new BroadcastChannel(`daily-${userId}`);
  channel.onmessage = (event: MessageEvent<Message>) => {
    const message = event.data;
    const db = dbAtom.get();
    if (!db) return;
    if (message.type === 'changes') dbAtom.set(applyChanges(db, message.changes));
    else if (message.type === 'saved') {
      if (follows(message.base)) version = message.version;
      else behind = true;
      if (syncAtom.get().state !== 'saved') void sync();
    } else if (message.type === 'replaced') {
      void forgetCopy().then(() => sync('refresh'));
    } else signedOut();
  };
}

/** Starts looking for changes made elsewhere. Call once. */
export function listen() {
  // Closing the tab is fine, unless the browser had no room to keep what is still waiting.
  window.addEventListener('beforeunload', (event) => {
    if (outbox.hasUnstored()) event.preventDefault();
  });
  window.addEventListener('online', () => void sync('refresh'));
  window.addEventListener('focus', () => refreshIfStale());
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') refreshIfStale();
    else if (copyTimer) keepCopy();
  });
  for (const event of ['pointerdown', 'keydown', 'wheel', 'touchstart']) {
    window.addEventListener(event, () => (lastActive = Date.now()), { passive: true, capture: true });
  }
  setInterval(() => {
    // Not while the page is left open unattended: that would keep the database awake for nothing.
    const watching = document.visibilityState === 'visible' && Date.now() - lastActive < IDLE_AFTER_MS;
    if (watching && sessionAtom.get()?.accounts) refreshIfStale(POLL_MS - 5000);
  }, POLL_MS);
}
