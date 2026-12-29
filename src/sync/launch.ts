// How the app is opened: as an installed app, from a notification, or by sharing something to it.

import { markRead, openQuickAdd, openTask } from '../actions';
import { clip } from '../lib/logic';
import { navigate } from '../router';
import { dbAtom } from '../state';
import { renewPush } from './push';
import { sync } from './sync';

export function registerServiceWorker() {
  if (!('serviceWorker' in navigator)) return;
  if (import.meta.env.PROD) void navigator.serviceWorker.register('/sw.js').catch(() => undefined);
  // One left over from the built app would serve old files during development.
  else void navigator.serviceWorker.getRegistrations().then((all) => all.forEach((r) => void r.unregister()));
}

async function openNotice(id: string) {
  let notice = dbAtom.get()?.inbox.find((n) => n.id === id);
  if (!notice) {
    await sync('refresh');
    notice = dbAtom.get()?.inbox.find((n) => n.id === id);
  }
  if (!notice) return;
  markRead([id]);
  if (notice.taskId) openTask(notice.taskId, notice.id);
  else if (notice.projectId) navigate({ page: 'project', id: notice.projectId });
  else navigate(notice.kind === 'due' ? { page: 'today', date: null } : { page: 'work' });
}

let launched = false;

/** Does what the app was opened for. Call once the data is there, each time someone signs in. */
export function handleLaunch() {
  void renewPush();
  if (launched) return;
  launched = true;
  navigator.serviceWorker?.addEventListener('message', (event: MessageEvent<{ type?: string; id?: string }>) => {
    if (event.data?.type === 'open-notice' && event.data.id) void openNotice(event.data.id);
  });

  const params = new URLSearchParams(window.location.search);
  if (![...params].length) return;
  window.history.replaceState(null, '', `/${window.location.hash}`);
  const notice = params.get('notice');
  if (notice) return void openNotice(notice);
  // Shared from another app, or the "New task" shortcut of the installed app.
  const shared = ['title', 'text', 'url'].map((name) => params.get(name)?.trim()).filter(Boolean) as string[];
  if (!shared.length && !params.has('text')) return;
  const [title = '', ...rest] = [...new Set(shared)];
  const name = clip(title.split('\n')[0], 200);
  openQuickAdd({ title: name, notes: [title === name ? '' : title, ...rest].filter(Boolean).join('\n') });
}
