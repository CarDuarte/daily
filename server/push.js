// Push notifications for browsers that asked for them. The push itself carries no content: it
// only wakes the service worker, which then asks this server what is new. So nothing about your
// tasks passes through Google's, Apple's or Mozilla's servers.

import crypto from 'node:crypto';

// Browsers choose the address, so only their makers' push services are called, never any other host.
const SERVICES = [/^fcm\.googleapis\.com$/, /(^|\.)push\.services\.mozilla\.com$/, /(^|\.)notify\.windows\.com$/, /(^|\.)push\.apple\.com$/];
const TIMEOUT_MS = 4000;

export function isPushEndpoint(value) {
  if (typeof value !== 'string' || value.length > 1000 || !URL.canParse(value)) return false;
  const url = new URL(value);
  return url.protocol === 'https:' && !url.port && !url.username && SERVICES.some((service) => service.test(url.hostname));
}

/** `contact` is an address push services can use to reach whoever runs this server. */
export function createPush(storage, { contact, fetch = globalThis.fetch, now = Date.now }) {
  // The key pair identifies this server to push services; it is made once and kept in the database.
  const keys = () => storage.config('push-keys', () => crypto.generateKeyPairSync('ec', { namedCurve: 'P-256' }).privateKey.export({ format: 'jwk' }));

  const publicKey = ({ x, y }) => Buffer.concat([Buffer.from([4]), Buffer.from(x, 'base64url'), Buffer.from(y, 'base64url')]).toString('base64url');

  function authorization(jwk, endpoint) {
    const encode = (value) => Buffer.from(JSON.stringify(value)).toString('base64url');
    const claims = { aud: new URL(endpoint).origin, exp: Math.floor(now() / 1000) + 12 * 60 * 60, sub: contact };
    const unsigned = `${encode({ typ: 'JWT', alg: 'ES256' })}.${encode(claims)}`;
    const key = crypto.createPrivateKey({ key: jwk, format: 'jwk' });
    const signature = crypto.sign('sha256', Buffer.from(unsigned), { key, dsaEncoding: 'ieee-p1363' }).toString('base64url');
    return `vapid t=${unsigned}.${signature}, k=${publicKey(jwk)}`;
  }

  return {
    publicKey: async () => publicKey(await keys()),

    /** Wakes the browsers of these people. Never fails: the notifications are in the app anyway. */
    async wake(userIds) {
      try {
        const endpoints = userIds.length ? await storage.push.of(userIds) : [];
        if (!endpoints.length) return;
        const jwk = await keys();
        const gone = [];
        await Promise.all(
          endpoints.map(async (endpoint) => {
            try {
              const res = await fetch(endpoint, {
                method: 'POST',
                headers: { Authorization: authorization(jwk, endpoint), TTL: '86400', Topic: 'daily', Urgency: 'normal' },
                redirect: 'manual', // They have no reason to send us elsewhere.
                signal: AbortSignal.timeout(TIMEOUT_MS),
              });
              if (res.status === 404 || res.status === 410) gone.push(endpoint);
              else if (!res.ok) console.warn(`Push service ${new URL(endpoint).hostname} answered ${res.status}`);
            } catch (err) {
              console.warn(`Push service ${new URL(endpoint).hostname} could not be reached: ${err.message}`);
            }
          }),
        );
        if (gone.length) await storage.push.remove(gone);
      } catch (err) {
        console.error('Push notifications failed:', err);
      }
    },
  };
}
