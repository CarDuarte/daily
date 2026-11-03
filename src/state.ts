import { useSyncExternalStore } from 'react';
import type { Activity, DB, SessionInfo, StorageInfo } from './types';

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
}

export interface ConfirmRequest {
  title: string;
  message?: string;
  confirmLabel?: string;
  danger?: boolean;
  resolve: (ok: boolean) => void;
}

export type ProjectDialogState = { mode: 'create' } | { mode: 'edit'; id: string } | null;
export type ActivityDialogState = { activityId?: string; defaults?: Partial<Activity> } | null;

export const dbAtom = atom<DB | null>(null);
export const sessionAtom = atom<SessionInfo | null>(null);
export const storageAtom = atom<StorageInfo | null>(null);
export const bootErrorAtom = atom<string | null>(null);
export const openTaskAtom = atom<string | null>(null);
export const toastsAtom = atom<Toast[]>([]);
export const confirmAtom = atom<ConfirmRequest | null>(null);
export const projectDialogAtom = atom<ProjectDialogState>(null);
export const activityDialogAtom = atom<ActivityDialogState>(null);

/** The loaded data. Only used below the point where App has finished loading. */
export function useDb(): DB {
  const db = useAtom(dbAtom);
  if (!db) throw new Error('Data is not loaded yet');
  return db;
}
