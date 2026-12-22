// A copy of your data in this browser (IndexedDB), so the app opens at once and also offline.
// Signing out erases it.

import type { RawCollections, SessionInfo, StorageInfo } from '../types';

export interface Copy {
  version: string | null;
  collections: RawCollections;
  storage: StorageInfo | null;
  session: SessionInfo;
}

const STORE = 'copies';
/** Whose copy to show while the server is asked who is signed in. */
const LAST_USER = 'daily.user';

let opening: Promise<IDBDatabase> | null = null;

function open(): Promise<IDBDatabase> {
  opening ??= new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open('daily', 1);
    request.onupgradeneeded = () => request.result.createObjectStore(STORE);
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  }).catch((err) => {
    opening = null;
    throw err;
  });
  return opening;
}

async function run<T>(mode: IDBTransactionMode, work: (store: IDBObjectStore) => IDBRequest<T>): Promise<T | null> {
  try {
    const db = await open();
    return await new Promise<T>((resolve, reject) => {
      const tx = db.transaction(STORE, mode);
      const request = work(tx.objectStore(STORE));
      tx.oncomplete = () => resolve(request.result);
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error);
    });
  } catch {
    // Private windows may not allow it; the app then simply loads from the server each time.
    return null;
  }
}

function lastUser(): string | null {
  try {
    return localStorage.getItem(LAST_USER);
  } catch {
    return null;
  }
}

/** The copy of whoever used the app here last. */
export async function load(): Promise<Copy | null> {
  const userId = lastUser();
  if (!userId) return null;
  const copy = await run('readonly', (store) => store.get(userId) as IDBRequest<Copy | undefined>);
  return copy?.session?.user?.id === userId ? copy : null;
}

export async function save(copy: Copy) {
  const userId = copy.session.user!.id;
  await run('readwrite', (store) => store.put(copy, userId));
  try {
    localStorage.setItem(LAST_USER, userId);
  } catch {
    // Without it the copy just isn't used.
  }
}

export async function clear(userId: string) {
  try {
    if (lastUser() === userId) localStorage.removeItem(LAST_USER);
  } catch {
    // Then there is nothing to remove.
  }
  await run('readwrite', (store) => store.delete(userId));
}
