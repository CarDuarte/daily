import { useCallback, useMemo, useSyncExternalStore } from 'react';
import { isDateKey } from './lib/dates';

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

export function parseRoute(hash: string): Route {
  const parts = splitHash(hash)
    .path.split('/')
    .filter(Boolean)
    .map((p) => decodeURIComponent(p));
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
  window.location.hash = hrefOf(route, query);
}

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
    window.history.replaceState(null, '', `#/${path}${next && `?${next}`}`);
    window.dispatchEvent(new HashChangeEvent('hashchange'));
  }, []);
  return [query, set];
}
