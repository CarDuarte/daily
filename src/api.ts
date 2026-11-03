import type { Changes, ServerState, SessionInfo, WireCollection, WireRecord } from './types';

export class ApiError extends Error {
  status: number;

  constructor(message: string, status: number) {
    super(message);
    this.status = status;
  }
}

async function request<T>(method: 'GET' | 'POST', path: string, body?: unknown): Promise<T> {
  let res: Response;
  try {
    res = await fetch(`/api${path}`, {
      method,
      credentials: 'same-origin',
      headers: body === undefined ? undefined : { 'Content-Type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  } catch {
    throw new ApiError('Could not reach the server. Check your connection, or that the server is running.', 0);
  }
  const data = (await res.json().catch(() => null)) as { error?: unknown } | null;
  if (!res.ok) {
    const message = typeof data?.error === 'string' ? data.error : `Request failed (${res.status})`;
    throw new ApiError(message, res.status);
  }
  return data as T;
}

export const api = {
  session: () => request<SessionInfo>('GET', '/session'),
  login: (password: string) => request<{ ok: true }>('POST', '/login', { password }),
  logout: () => request<{ ok: true }>('POST', '/logout', {}),
  state: () => request<ServerState>('GET', '/state'),
  batch: (changes: Changes) => request<{ ok: true }>('POST', '/batch', changes),
  replaceAll: (collections: Record<WireCollection, WireRecord[]>) =>
    request<{ ok: true }>('POST', '/import', { collections }),
};
