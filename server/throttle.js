import { HttpError } from './storage/records.js';

const SLOT_MS = 15 * 60 * 1000;

/**
 * How many tries there are in a quarter of an hour: from one address, at one secret (such as one
 * person's password) and by everyone together. The first is checked first, so a single address
 * can't use up the tries that others share.
 */
const LIMITS = { address: 10, secret: 50, everyone: 1000 };

/**
 * Limits password guessing. Attempts are counted in storage, because on Vercel every request may
 * reach a different copy of the server. Once something is blocked that is remembered here too, so
 * someone hammering the form doesn't cost a database query each time.
 */
export function createLoginThrottle(store, { now = Date.now } = {}) {
  const blockedUntil = new Map();

  function reject(until) {
    const minutes = Math.max(1, Math.ceil((until - now()) / 60_000));
    throw new HttpError(429, `Too many sign-in attempts. Try again in ${minutes} minute${minutes === 1 ? '' : 's'}.`);
  }

  function block(key, until) {
    for (const [old, end] of blockedUntil) if (end <= now()) blockedUntil.delete(old);
    blockedUntil.set(key, until);
    reject(until);
  }

  return {
    /** Call before checking a secret, with the names to count it under: { address, secret, everyone }. */
    async attempt(names) {
      const slot = Math.floor(now() / SLOT_MS);
      const counted = Object.keys(LIMITS).filter((kind) => kind in names).map((kind) => [`${kind} ${names[kind]}`, LIMITS[kind]]);
      for (const [key] of counted) if ((blockedUntil.get(key) ?? 0) > now()) reject(blockedUntil.get(key));
      for (const [key, max] of counted) {
        if ((await store.countLogin(key, slot)) > max) block(key, (slot + 1) * SLOT_MS);
      }
    },

    /** Call when the secret was right, so earlier typos don't count any more. */
    async succeeded(names) {
      await store.clearLogins(['address', 'secret'].filter((kind) => kind in names).map((kind) => `${kind} ${names[kind]}`));
    },
  };
}
