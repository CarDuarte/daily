import { useSyncExternalStore } from 'react';
import type { Account, Activity, DB, SessionInfo, StorageInfo, Task, User } from './types';

export interface Atom<T> {
  get(): T;
  set(value: T): void;
  subscribe(listener: () => void): () => void;
}

/** A tiny observable value; components read it with useAtom. */
export function atom<T>(initial: T): Atom<T> {
  let value = initial;
  const listeners = new Set<() => void>();
  return {
    get: () => value,
    set: (next) => {
      if (Object.is(next, value)) return;
      value = next;
      listeners.forEach((listener) => listener());
    },
    subscribe: (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}

export function useAtom<T>(a: Atom<T>): T {
  return useSyncExternalStore(a.subscribe, a.get, a.get);
}

export interface Toast {
  id: number;
  message: string;
  kind: 'info' | 'error';
  action?: { label: string; run: () => void };
}

export interface ConfirmRequest {
  title: string;
  message?: string;
  confirmLabel?: string;
  danger?: boolean;
  resolve: (ok: boolean) => void;
}

export type ProjectDialogState = { mode: 'create' } | { mode: 'edit'; id: string } | null;
/** `forgotten` is for how many minutes the timer ran that the entry is about, when that was too long to be true. */
export type ActivityDialogState = { activityId?: string; defaults?: Partial<Activity>; forgotten?: number } | null;

export interface SyncStatus {
  state: 'saved' | 'saving' | 'waiting';
  /** How many edits the server hasn't confirmed. */
  waiting: number;
  /** Why they are still waiting, in words. */
  problem: string | null;
}

/** A file on its way to a task. */
export interface Upload {
  id: string;
  taskId: string;
  name: string;
  size: number;
  /** Bytes the server has. */
  sent: number;
  /** Why it stopped, in words. */
  problem: string | null;
}

export const dbAtom = atom<DB | null>(null);
export const uploadsAtom = atom<Upload[]>([]);
export const syncAtom = atom<SyncStatus>({ state: 'saved', waiting: 0, problem: null });
export const sessionAtom = atom<SessionInfo | null>(null);
export const storageAtom = atom<StorageInfo | null>(null);
/** Everyone who can sign in; empty on your own computer. */
export const accountsAtom = atom<Account[]>([]);
export const bootErrorAtom = atom<string | null>(null);
export const openTaskAtom = atom<string | null>(null);
/** The subtask or update to show when the task opens, if it was opened because of one. */
export const openPartAtom = atom<string | null>(null);
export const toastsAtom = atom<Toast[]>([]);
export const confirmAtom = atom<ConfirmRequest | null>(null);
export const projectDialogAtom = atom<ProjectDialogState>(null);
export const activityDialogAtom = atom<ActivityDialogState>(null);
export const quickAddAtom = atom<Partial<Task> | null>(null);
export const shortcutsAtom = atom(false);
/** The project whose automations are open; 'all' for the rules of every project. */
export const automationsAtom = atom<string | null>(null);
/** Tasks ticked in a list, for changing them together. */
export const selectionAtom = atom<ReadonlySet<string>>(new Set());
/** On a phone, whether tapping a task selects it instead of opening it. */
export const selectingAtom = atom(false);

/** Who is signed in. On your own computer that is always the same, nameless owner. */
export function useMe(): User {
  const user = useAtom(sessionAtom)?.user;
  if (!user) throw new Error('Nobody is signed in');
  return user;
}

/** The loaded data. Only used below the point where App has finished loading. */
export function useDb(): DB {
  const db = useAtom(dbAtom);
  if (!db) throw new Error('Data is not loaded yet');
  return db;
}
