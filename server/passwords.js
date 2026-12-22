import crypto from 'node:crypto';
import { promisify } from 'node:util';

const scrypt = promisify(crypto.scrypt);

/** About a quarter of a second and 64 MB per try, as OWASP recommends for scrypt. */
export const DEFAULT_COST = { N: 2 ** 16, r: 8, p: 2 };

const derive = (password, salt, { N, r, p }) => scrypt(password.normalize('NFKC'), salt, 32, { N, r, p, maxmem: 256 * N * r });

export async function hashPassword(password, cost = DEFAULT_COST) {
  const salt = crypto.randomBytes(16);
  const hash = await derive(password, salt, cost);
  return ['scrypt', cost.N, cost.r, cost.p, salt.toString('base64url'), hash.toString('base64url')].join('$');
}

export async function checkPassword(password, stored) {
  const [kind, N, r, p, salt, hash] = String(stored).split('$');
  if (kind !== 'scrypt' || !hash) return false;
  const expected = Buffer.from(hash, 'base64url');
  const given = await derive(password, Buffer.from(salt, 'base64url'), { N: Number(N), r: Number(r), p: Number(p) });
  return expected.length === given.length && crypto.timingSafeEqual(expected, given);
}

/** A random secret for a cookie or a link. Only its hash is stored. */
export const newToken = () => crypto.randomBytes(32).toString('base64url');
export const hashToken = (token) => crypto.createHash('sha256').update(String(token)).digest('base64url');

/** Compares two texts without revealing through timing how much of them matches. */
export function sameText(a, b) {
  const digest = (text) => crypto.createHash('sha256').update(String(text)).digest();
  return crypto.timingSafeEqual(digest(a), digest(b));
}
