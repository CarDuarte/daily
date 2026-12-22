// Keeps the screen, this browser and the server in step.
//
// save() shows a change at once and puts it in the outbox; sync() delivers the outbox in order
// and retries until the server has it. Every write gives the server's data a new version. When a
// write turns out to be based on a version this tab hasn't seen, someone else or another device
// saved something, and sync() fetches it, keeping the edits that are still waiting on top.

import { errorMessage, toast } from '../actions/feedback';
import { todayKey } from '../lib/dates';
import { buildSeed } from '../lib/logic';
import { applyChanges, everything, fromServer, toCollections } from '../lib/wire';
import { dbAtom, openTaskAtom, sessionAtom, storageAtom, syncAtom } from '../state';
import type { Changes, DB, Notice, RawCollections, SaveResult, SessionInfo } from '../types';
import { api, ApiError, setUser } from './api';
import * as copy from './cache';
import * as outbox from './outbox';

const MAX_REQUEST_CHARS = 2_000_000;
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
    try {
      for (const part of inParts(outbox.merge(entries))) accept(await api.batch(part));
      outbox.remove(entries);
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
      await forgetCopy();
      toast(`A change couldn’t be saved: ${err.message}`, 'error');
    }
  }
}

function accept({ base, version: next }: SaveResult) {
  if (base === version) version = next;
  else behind = true;
  tell({ type: 'saved', base, version: next });
}

/** Splits a large change so each request stays under the server's size limit. */
export function inParts(changes: Changes, maxChars = MAX_REQUEST_CHARS): Changes[] {
  const parts: Changes[] = [{ put: [], del: changes.del }];
  let size = 0;
  for (const put of changes.put) {
    const length = JSON.stringify(put).length;
    if (size && size + length > maxChars) {
      parts.push({ put: [], del: [] });
      size = 0;
    }
    parts[parts.length - 1].put.push(put);
    size += length;
  }
  // Last, so a notification never arrives before the thing it is about.
  if (changes.notify?.length) parts[parts.length - 1].notify = changes.notify;
  return parts;
}

// ---------- loading

const withWaiting = (db: DB) => outbox.list().reduce((next, entry) => applyChanges(next, entry.changes), db);

async function pull(): Promise<void> {
  const db = dbAtom.get();
  const state = await api.state(db ? version : null);
  behind = false;
  lastChecked = Date.now();
  if (state.unchanged) return;
  if (state.changes) {
    if (!db) return;
    dbAtom.set(withWaiting(applyChanges(db, state.changes)));
    announce(db, state.changes);
  } else {
    storageAtom.set(state.storage);
    const fresh = fromServer(state.collections);
    if (!fresh) {
      if (db) return;
      // First run: store the welcome data. Fixed ids keep a second tab from duplicating it.
      // Loading it afterwards keeps any records that were stored before the settings existed.
      await api.batch(everything(buildSeed(todayKey(), sessionAtom.get()?.user)));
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
    for (const { text, taskId } of fresh) {
      toast(text, 'info', taskId ? { label: 'Open', run: () => openTaskAtom.set(taskId) } : undefined);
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
  version = saved.version;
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
        failed(err);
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
function exclusively<T>(work: () => Promise<T>): Promise<T> {
  return typeof navigator !== 'undefined' && navigator.locks
    ? (navigator.locks.request(`daily-sync-${userId}`, work) as Promise<T>)
    : work();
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

/** After an import or a restore: everything on the server is different now. */
export async function replacedOnServer() {
  await forgetCopy();
  tell({ type: 'replaced' });
  await sync('refresh');
}

/** The server no longer knows this browser. Waiting changes stay, for after the next sign-in. */
export function signedOut() {
  clearTimeout(retryTimer);
  void forgetCopy();
  openTaskAtom.set(null);
  dbAtom.set(null);
  sessionAtom.set({ accounts: true, setup: null, configError: null, user: null });
}

/** Erases everything this browser keeps, when you sign out yourself. */
export function eraseLocal() {
  outbox.clear();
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
      if (message.base === version) version = message.version;
      else behind = true;
      if (syncAtom.get().state !== 'saved') void sync();
    } else if (message.type === 'replaced') {
      void forgetCopy().then(() => sync('refresh'));
    } else signedOut();
  };
}

/** Starts looking for changes made elsewhere. Call once. */
export function listen() {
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
