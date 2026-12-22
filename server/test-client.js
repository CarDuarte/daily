import { once } from 'node:events';

/** Starts an app on a free port. client() gives a browser-like client that keeps its own cookie. */
export async function serve(app) {
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const base = `http://127.0.0.1:${server.address().port}/api`;
  return {
    close: () => new Promise((resolve) => server.close(resolve)),
    client() {
      const me = {
        cookie: '',
        async call(method, url, body, headers = {}) {
          const res = await fetch(base + url, {
            method,
            headers: {
              ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
              ...(me.cookie ? { Cookie: me.cookie } : {}),
              ...headers,
            },
            body: body === undefined ? undefined : typeof body === 'string' || Buffer.isBuffer(body) ? body : JSON.stringify(body),
          });
          const setCookie = res.headers.get('set-cookie');
          if (setCookie) me.cookie = setCookie.split(';')[0];
          return { status: res.status, body: await res.json().catch(() => null), setCookie, headers: res.headers };
        },
        /** The answer as it is, for something other than JSON. */
        open: (url) => fetch(base + url, { headers: { Cookie: me.cookie } }),
        get: (url, headers) => me.call('GET', url, undefined, headers),
        post: (url, body = {}, headers) => me.call('POST', url, body, headers),
      };
      return me;
    },
  };
}
