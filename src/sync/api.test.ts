// How requests are sent, with the network replaced.
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { api, setUser } from './api';

type Sent = { url: string; options: RequestInit & { headers: Record<string, string> } };
let sent: Sent[];
let respond: (sent: Sent) => Promise<Response>;

beforeEach(() => {
  sent = [];
  respond = async () => Response.json({ ok: true });
  vi.stubGlobal('fetch', (url: string, options: Sent['options']) => {
    sent.push({ url, options });
    return respond({ url, options });
  });
  setUser('ana');
});
afterEach(() => vi.unstubAllGlobals());

const put = (notes: string) => ({ put: [{ c: 'tasks' as const, d: { id: 't', notes } as { id: string } }], del: [] });

it('says whose data a request is about, and lets small ones finish when the tab closes', async () => {
  await api.batch(put('short'));
  expect(sent[0].options).toMatchObject({ keepalive: true, headers: { 'X-Daily-User': 'ana' } });
  // Browsers count bytes here: 25,000 of these characters are 75,000.
  await api.batch(put('語'.repeat(25_000)));
  expect(sent[1].options.keepalive).toBe(false);
});

it('compresses large requests', async () => {
  await api.batch(put('the same words '.repeat(20_000)));
  const { headers, body } = sent[0].options;
  expect(headers['Content-Encoding']).toBe('gzip');
  expect((body as Blob).size).toBeLessThan(20_000);
});

it('drops what was asked for the person before when someone else signs in', async () => {
  respond = ({ options }) => new Promise((_, reject) => options.signal!.addEventListener('abort', () => reject(options.signal!.reason)));
  const request = api.state(null);
  setUser('ana'); // The same person: nothing changes.
  expect(sent[0].options.signal!.aborted).toBe(false);
  setUser('ben');
  await expect(request).rejects.toMatchObject({ status: 0 });
});

it('tells a refusal, which is final, from trouble that may pass', async () => {
  respond = async () => Response.json({ error: 'This contains something that can’t be stored.' }, { status: 422 });
  await expect(api.batch(put(''))).rejects.toMatchObject({ refused: true, message: 'This contains something that can’t be stored.' });
  respond = async () => new Response('<html>Bad gateway</html>', { status: 502 });
  await expect(api.batch(put(''))).rejects.toMatchObject({ refused: false, status: 502 });
});
