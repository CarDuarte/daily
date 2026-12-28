// The copy in the browser is a convenience: when its storage fails, Daily goes on without it.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Copy } from './cache';

const copy: Copy = { version: '1', collections: {}, storage: null, session: { accounts: true, user: { id: 'me', name: 'Me', login: 'me@example.com', role: 'admin' }, setup: null, configError: null, maxFileBytes: null } };
let cache: typeof import('./cache');
let kept: Map<string, string>;

beforeEach(async () => {
  vi.resetModules();
  vi.useFakeTimers();
  kept = new Map();
  vi.stubGlobal('localStorage', { getItem: (k: string) => kept.get(k) ?? null, setItem: (k: string, v: string) => kept.set(k, v), removeItem: (k: string) => kept.delete(k) });
  cache = await import('./cache');
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

/** A small stand-in for IndexedDB with one store; \`answers\` decides whether opening it ever ends. */
function fakeDatabase(answers: boolean) {
  const data = new Map<string, unknown>();
  let finish = () => {};
  const later = (work: () => void) => queueMicrotask(work);
  const store = {
    get: (id: string) => ({ result: data.get(id) }),
    put: (value: unknown, id: string) => (data.set(id, value), { result: id }),
    delete: (id: string) => (data.delete(id), { result: undefined }),
  };
  const db = {
    transaction: () => {
      const tx = { objectStore: () => store, oncomplete: () => {} };
      later(() => tx.oncomplete());
      return tx;
    },
  };
  vi.stubGlobal('indexedDB', {
    open: () => {
      const request = { result: db, onsuccess: () => {} };
      finish = () => request.onsuccess();
      if (answers) later(finish);
      return request;
    },
  });
  return { data, answerNow: () => finish() };
}

describe('the copy in this browser', () => {
  it('is there the next time, until you sign out', async () => {
    fakeDatabase(true);
    await cache.save(copy);
    expect(await cache.load()).toEqual(copy);
    await cache.clear('me');
    expect(await cache.load()).toBeNull();
  });

  it('doesn’t hold anything up when the browser never answers', async () => {
    const { data } = fakeDatabase(false);
    kept.set('daily.user', 'me');
    const all = Promise.all([cache.load(), cache.clear('me')]);
    await vi.advanceTimersByTimeAsync(5000);
    expect(await all).toEqual([null, undefined]);
    const saving = cache.save(copy);
    await vi.advanceTimersByTimeAsync(5000);
    await saving;
    expect(kept.has('daily.user')).toBe(false); // So the next start doesn't wait for it either.
    expect(data.size).toBe(0);
  });

  it('is still erased when the browser answers late', async () => {
    const { data, answerNow } = fakeDatabase(false);
    data.set('me', copy);
    const clearing = cache.clear('me');
    await vi.advanceTimersByTimeAsync(5000);
    await clearing;
    expect(data.has('me')).toBe(true);
    answerNow();
    await vi.advanceTimersByTimeAsync(0);
    expect(data.has('me')).toBe(false);
  });
});
