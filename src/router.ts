import { useCallback, useMemo, useSyncExternalStore } from 'react';
import { isDateKey } from './lib/dates';
import { openPartAtom, openTaskAtom } from './state';

// Hash routes (#/today, #/projects/<id>, ...) need no server-side routing, locally or on Vercel.
// Filters follow a "?" (#/work?owner=ana), so a filtered page can be linked and saved as a view.
export type Route =
  | { page: 'home' }
  | { page: 'today'; date: string | null }
  | { page: 'work' }
  | { page: 'review' }
  | { page: 'projects' }
  | { page: 'project'; id: string }
  | { page: 'report' }
  | { page: 'settings' }
  /** An invite link. Its secret stays in the browser: what follows "#" is never sent to the server. */
  | { page: 'welcome'; token: string };

const splitHash = (hash: string) => {
  const [path, query = ''] = hash.replace(/^#\/?/, '').split('?');
  return { path, query };
};

/** A part of an address as it was meant, or as it is when it got broken, like "%" by itself. */
function decode(part: string): string {
  try {
    return decodeURIComponent(part);
  } catch {
    return part;
  }
}

export function parseRoute(hash: string): Route {
  const parts = splitHash(hash)
    .path.split('/')
    .filter(Boolean)
    .map(decode);
  switch (parts[0]) {
    case 'today':
      return { page: 'today', date: parts[1] && isDateKey(parts[1]) ? parts[1] : null };
    case 'work':
      return { page: 'work' };
    case 'review':
      return { page: 'review' };
    case 'projects':
      return parts[1] ? { page: 'project', id: parts[1] } : { page: 'projects' };
    case 'report':
      return { page: 'report' };
    case 'settings':
      return { page: 'settings' };
    case 'welcome':
      return { page: 'welcome', token: parts[1] ?? '' };
    default:
      return { page: 'home' };
  }
}

export function hrefOf(route: Route, query = ''): string {
  const path = {
    home: '',
    today: route.page === 'today' && route.date ? `today/${route.date}` : 'today',
    work: 'work',
    review: 'review',
    projects: 'projects',
    project: route.page === 'project' ? `projects/${encodeURIComponent(route.id)}` : '',
    report: 'report',
    settings: 'settings',
    welcome: route.page === 'welcome' ? `welcome/${route.token}` : '',
  }[route.page];
  return `#/${path}${query && `?${query}`}`;
}

export function navigate(route: Route, query = '') {
  const href = hrefOf(route, query);
  // Going to another page leaves an open task behind. Being there already, only the task has to go.
  if (goingBack) next = href;
  else if (href === window.location.hash) showTask(null);
  else window.location.hash = href;
}

// ---------- the open task

// An open task is a step of its own in the browser's history, at the address of the page it lies
// over. So Back closes it, which on a phone is the nearest way out. After following a link from a
// task, Back opens it again.

const taskHere = (): string | null => (window.history.state as { task?: string } | null)?.task ?? null;

/** Between asking the browser to go back and it having done so, a moment later. */
let goingBack = false;
/** Where to go once it has. */
let next: string | null = null;

/** Opens a task, or with null closes the one that is open. */
export function showTask(id: string | null) {
  if (id === openTaskAtom.get()) return;
  openTaskAtom.set(id);
  if (goingBack) return;
  if (id && taskHere()) window.history.replaceState({ task: id }, '');
  else if (id) window.history.pushState({ task: id }, '');
  else if (taskHere()) goBack();
}

function goBack() {
  goingBack = true;
  const arrived = () => {
    goingBack = false;
    const id = openTaskAtom.get();
    if (id) window.history.pushState({ task: id }, ''); // Another one was opened in the meantime.
    if (next) window.location.hash = next;
    next = null;
  };
  window.addEventListener('popstate', arrived, { once: true });
  window.history.back();
}

/**
 * Opens and closes tasks as someone goes back and forth. After a reload, the one that was open is open
 * again. `leaving` is called while a task is still open that is about to close or change this way.
 */
export function followHistory(leaving: () => void) {
  const follow = () => {
    const id = taskHere();
    if (goingBack || id === openTaskAtom.get()) return;
    if (openTaskAtom.get()) leaving();
    openPartAtom.set(null);
    openTaskAtom.set(id);
  };
  follow();
  window.addEventListener('popstate', follow);
  window.addEventListener('hashchange', follow);
  return () => {
    window.removeEventListener('popstate', follow);
    window.removeEventListener('hashchange', follow);
  };
}

// ---------- the address

function subscribe(onChange: () => void) {
  window.addEventListener('hashchange', onChange);
  return () => window.removeEventListener('hashchange', onChange);
}

const useHash = () => useSyncExternalStore(subscribe, () => window.location.hash);

export function useRoute(): Route {
  const { path } = splitHash(useHash());
  return useMemo(() => parseRoute(path), [path]);
}

/** The part of the address after "?". Setting it replaces the address, so Back leaves the page. */
export function useQuery(): [string, (query: string) => void] {
  const { query } = splitHash(useHash());
  const set = useCallback((next: string) => {
    const { path } = splitHash(window.location.hash);
    window.history.replaceState(window.history.state, '', `#/${path}${next && `?${next}`}`);
    window.dispatchEvent(new HashChangeEvent('hashchange'));
  }, []);
  return [query, set];
}
