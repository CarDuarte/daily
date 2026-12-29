import type {
  Account,
  BackupInfo,
  Changes,
  RawCollections,
  SaveResult,
  ServerState,
  SessionInfo,
  User,
} from '../types';

const TIMEOUT_MS = 30_000;
const LONG_TIMEOUT_MS = 120_000;
/** Larger requests are sent compressed; Vercel accepts up to 4.5 MB as sent. */
const COMPRESS_ABOVE_BYTES = 200_000;
/** Browsers finish requests this small even when the tab is closed meanwhile. */
const KEEPALIVE_BELOW_BYTES = 60_000;

const encoder = new TextEncoder();
/** The size of a text as sent, where one character can take up to four bytes. */
export const byteLength = (text: string) => encoder.encode(text).length;

let userId: string | null = null;
const underway = new Set<AbortController>();

/**
 * Every request says whose data this tab shows, so the server can refuse when someone else signed
 * in meanwhile. Requests made for the person before are dropped.
 */
export function setUser(id: string | null) {
  if (id !== userId) for (const request of underway) request.abort();
  userId = id;
}

export class ApiError extends Error {
  /** HTTP status, or 0 when there was no answer. */
  status: number;
  /** The server understood the request and said no, so sending it again won't help. */
  refused: boolean;

  constructor(message: string, status: number, refused = false) {
    super(message);
    this.status = status;
    this.refused = refused;
  }
}

/** `body` is sent as JSON, or as it is when it is part of a file. */
async function request<T>(method: 'GET' | 'POST', path: string, body?: unknown, timeout = TIMEOUT_MS): Promise<T> {
  const headers: Record<string, string> = userId ? { 'X-Daily-User': userId } : {};
  let payload: BodyInit | undefined;
  let keepalive = false;
  if (body instanceof Blob) {
    headers['Content-Type'] = 'application/octet-stream';
    payload = body;
  } else if (body !== undefined) {
    const json = JSON.stringify(body);
    headers['Content-Type'] = 'application/json';
    const bytes = byteLength(json);
    keepalive = bytes < KEEPALIVE_BELOW_BYTES;
    payload = json;
    if (bytes > COMPRESS_ABOVE_BYTES && typeof CompressionStream === 'function') {
      headers['Content-Encoding'] = 'gzip';
      payload = await new Response(new Blob([json]).stream().pipeThrough(new CompressionStream('gzip'))).blob();
    }
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeout);
  underway.add(controller);
  let res: Response;
  let data: { error?: unknown } | null;
  try {
    res = await fetch(`/api${path}`, {
      method,
      credentials: 'same-origin',
      headers,
      body: payload,
      keepalive,
      signal: controller.signal,
    });
    data = (await res.json().catch(() => null)) as { error?: unknown } | null;
  } catch {
    throw new ApiError('Could not reach the server. Check your connection, or that the server is running.', 0);
  } finally {
    clearTimeout(timer);
    underway.delete(controller);
  }
  if (!res.ok) {
    const explained = typeof data?.error === 'string';
    throw new ApiError(
      explained ? (data!.error as string) : `Request failed (${res.status})`,
      res.status,
      explained && [400, 403, 404, 413, 415, 422].includes(res.status),
    );
  }
  if (data === null) throw new ApiError('The server sent something other than data.', 0);
  return data as T;
}

export const api = {
  session: () => request<SessionInfo>('GET', '/session'),
  login: (login: string, password: string) => request<{ ok: true }>('POST', '/login', { login, password }),
  /** `endpoint` is where notifications for this browser go: here they end with signing out, below only this one goes on. */
  logout: (endpoint?: string) => request<{ ok: true }>('POST', '/logout', { endpoint }),
  setup: (account: { code: string; name: string; login: string; password: string }) => request<{ ok: true }>('POST', '/setup', account),
  recover: (code: string, password: string) => request<{ ok: true }>('POST', '/setup/password', { code, password }),
  checkInvite: (token: string) => request<{ name: string; login: string }>('POST', '/welcome/check', { token }),
  acceptInvite: (token: string, password: string) => request<{ ok: true }>('POST', '/welcome', { token, password }),
  /** Another login takes the current password. */
  updateSelf: (self: { name: string; login: string; current?: string }) => request<{ user: User }>('POST', '/account', self),
  changePassword: (current: string, next: string, endpoint?: string) => request<{ ok: true }>('POST', '/account/password', { current, next, endpoint: endpoint ?? null }),
  signOutOthers: (endpoint?: string) => request<{ ok: true }>('POST', '/account/sign-out-others', { endpoint: endpoint ?? null }),
  accounts: () => request<{ accounts: Account[] }>('GET', '/accounts'),
  invite: (person: { name: string; login: string; role: User['role'] }) => request<{ account: Account; token: string }>('POST', '/accounts', person),
  updateAccount: (id: string, patch: { role?: User['role']; disabled?: boolean }) => request<{ ok: true }>('POST', `/accounts/${encodeURIComponent(id)}`, patch),
  newLink: (id: string) => request<{ token: string }>('POST', `/accounts/${encodeURIComponent(id)}/link`, {}),
  deleteAccount: (id: string) => request<{ ok: true }>('POST', `/accounts/${encodeURIComponent(id)}/delete`, {}),
  pushKey: () => request<{ key: string }>('GET', '/push'),
  addPush: (endpoint: string) => request<{ ok: true }>('POST', '/push', { endpoint }),
  removePush: (endpoint: string) => request<{ ok: true }>('POST', '/push/remove', { endpoint }),
  /** Everything, only what changed after `since`, or "unchanged". */
  state: (since: string | null) => request<ServerState>('GET', since ? `/state?since=${encodeURIComponent(since)}` : '/state'),
  batch: (changes: Changes) => request<SaveResult>('POST', '/batch', changes),
  startFile: (taskId: string, name: string, size: number) => request<{ id: string; partBytes: number }>('POST', '/files', { taskId, name, size }),
  sendPart: (id: string, index: number, part: Blob) => request<{ ok: true }>('POST', `/files/${encodeURIComponent(id)}/parts/${index}`, part, LONG_TIMEOUT_MS),
  finishFile: (id: string) => request<SaveResult>('POST', `/files/${encodeURIComponent(id)}/finish`, {}),
  removeFile: (id: string) => request<SaveResult>('POST', `/files/${encodeURIComponent(id)}/remove`, {}),
  restoreFile: (id: string) => request<SaveResult>('POST', `/files/${encodeURIComponent(id)}/restore`, {}),
  backups: () => request<{ backups: BackupInfo[] }>('GET', '/backups'),
  createBackup: () => request<{ id: string | null }>('POST', '/backups', {}, LONG_TIMEOUT_MS),
  readBackup: (id: string) => request<{ collections: RawCollections }>('GET', `/backups/${encodeURIComponent(id)}`, undefined, LONG_TIMEOUT_MS),
  restore: (id: string) => request<SaveResult>('POST', `/backups/${encodeURIComponent(id)}/restore`, {}, LONG_TIMEOUT_MS),
};
