import { useMemo, useSyncExternalStore } from 'react';
import { isDateKey } from './lib/dates';

// Hash routes (#/today, #/projects/<id>, ...) need no server-side routing, locally or on Vercel.
export type Route =
  | { page: 'home' }
  | { page: 'today'; date: string | null }
  | { page: 'work' }
  | { page: 'projects' }
  | { page: 'project'; id: string }
  | { page: 'settings' };

export function parseRoute(hash: string): Route {
  const parts = hash
    .replace(/^#\/?/, '')
    .split('/')
    .filter(Boolean)
    .map((p) => decodeURIComponent(p));
  switch (parts[0]) {
    case 'today':
      return { page: 'today', date: parts[1] && isDateKey(parts[1]) ? parts[1] : null };
    case 'work':
      return { page: 'work' };
    case 'projects':
      return parts[1] ? { page: 'project', id: parts[1] } : { page: 'projects' };
    case 'settings':
      return { page: 'settings' };
    default:
      return { page: 'home' };
  }
}

export function hrefOf(route: Route): string {
  switch (route.page) {
    case 'home':
      return '#/';
    case 'today':
      return route.date ? `#/today/${route.date}` : '#/today';
    case 'work':
      return '#/work';
    case 'projects':
      return '#/projects';
    case 'project':
      return `#/projects/${encodeURIComponent(route.id)}`;
    case 'settings':
      return '#/settings';
  }
}

export function navigate(route: Route) {
  window.location.hash = hrefOf(route);
}

function subscribe(onChange: () => void) {
  window.addEventListener('hashchange', onChange);
  return () => window.removeEventListener('hashchange', onChange);
}

export function useRoute(): Route {
  const hash = useSyncExternalStore(subscribe, () => window.location.hash);
  return useMemo(() => parseRoute(hash), [hash]);
}
