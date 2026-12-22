import { HttpError } from './storage/records.js';

const SLOT_MS = 15 * 60 * 1000;
const MAX_PER_SOURCE = 10;
const MAX_IN_TOTAL = 60;

/**
 * Limits password guessing. Attempts are counted in storage, because on Vercel every request may
 * reach a different copy of the server. Once a source is blocked that is remembered here too, so
 * someone hammering the form doesn't cost a database query each time.
 */
export function createLoginThrottle(store, { now = Date.now } = {}) {
  const blockedUntil = new Map();

  function reject(until) {
    const minutes = Math.max(1, Math.ceil((until - now()) / 60_000));
    throw new HttpError(429, `Too many sign-in attempts. Try again in ${minutes} minute${minutes === 1 ? '' : 's'}.`);
  }

  return {
    /** Call before checking a password; throws when there were too many attempts. */
    async attempt(source) {
      for (const name of [source, '*']) {
        const until = blockedUntil.get(name) ?? 0;
        if (until > now()) reject(until);
        blockedUntil.delete(name);
      }
      const slot = Math.floor(now() / SLOT_MS);
      const attempts = await store.countLogin(source, slot);
      const end = (slot + 1) * SLOT_MS;
      if (attempts.total > MAX_IN_TOTAL) blockedUntil.set('*', end);
      if (attempts.source > MAX_PER_SOURCE) blockedUntil.set(source, end);
      if (attempts.total > MAX_IN_TOTAL || attempts.source > MAX_PER_SOURCE) reject(end);
    },

    /** Call after a successful sign-in, so earlier typos don't count any more. */
    async succeeded(source) {
      await store.clearLogins(source);
    },
  };
}
