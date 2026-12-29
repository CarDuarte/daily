// Starting up, signing in and out.

import { parseRoute } from '../router';
import { accountsAtom, bootErrorAtom, dbAtom, sessionAtom } from '../state';
import { api, ApiError } from '../sync/api';
import { forgetPush, pushEndpoint } from '../sync/push';
import { eraseLocal, listen, loadAll, openFor, showCopy, signedOut, sync, waitingCount } from '../sync/sync';
import { confirmDialog, errorMessage, toast } from './feedback';
import { forgetHistory, startDay, watchDays } from './store';

let started = false;
let booting: Promise<void> | null = null;

/** Once at a time: in development React starts the app twice, and one would cancel the other's requests. */
export const boot = () => (booting ??= start().finally(() => (booting = null)));

async function start() {
  if (!started) {
    started = true;
    listen();
    watchDays();
  }
  bootErrorAtom.set(null);
  // An invite link is for someone new, even when somebody else is signed in on this browser.
  const invited = parseRoute(window.location.hash).page === 'welcome';
  const shown = !invited && (await showCopy());
  try {
    const session = await api.session();
    if (invited) return sessionAtom.set({ ...session, user: null, setup: null });
    if (!session.user) {
      if (shown) signedOut();
      return sessionAtom.set(session);
    }
    openFor(session);
    if (dbAtom.get()) await sync('refresh');
    else await loadAll();
    startDay();
    void loadAccounts();
  } catch (err) {
    if (err instanceof ApiError && err.status === 401) return signedOut();
    // With a copy in this browser you can go on; changes are delivered once the server answers.
    if (shown) void sync('refresh');
    else bootErrorAtom.set(errorMessage(err));
  }
}

export async function loadAccounts() {
  if (!sessionAtom.get()?.accounts) return;
  try {
    accountsAtom.set((await api.accounts()).accounts);
  } catch {
    // Only needed for names; the next start tries again.
  }
}

/** Runs a sign-in request and then loads the app; returns what went wrong, or null. */
async function enter(request: () => Promise<unknown>): Promise<string | null> {
  try {
    await request();
    if (parseRoute(window.location.hash).page === 'welcome') window.location.hash = '#/';
    const session = await api.session();
    if (!session.user) return 'Your browser didn’t keep the sign-in. Check that it allows cookies for this site.';
    openFor(session);
    await loadAll();
    startDay();
    void loadAccounts();
    return null;
  } catch (err) {
    return errorMessage(err);
  }
}

export const login = (name: string, password: string) => enter(() => api.login(name, password));
export const createFirstAccount = (account: Parameters<typeof api.setup>[0]) => enter(() => api.setup(account));
/** A new password for the first account, whom nobody else can send a link. */
export const recoverFirstAccount = (code: string, password: string) => enter(() => api.recover(code, password));
export const acceptInvite = (token: string, password: string) => enter(() => api.acceptInvite(token, password));

export async function logout() {
  const waiting = waitingCount();
  if (waiting) {
    const ok = await confirmDialog({
      title: 'Sign out without saving?',
      message: `${waiting === 1 ? 'One change hasn’t' : `${waiting} changes haven’t`} reached the server yet and will be lost.`,
      confirmLabel: 'Sign out anyway',
      danger: true,
    });
    if (!ok) return;
  }
  try {
    await api.logout(await pushEndpoint());
  } catch (err) {
    return toast(`Couldn’t sign out. ${errorMessage(err)}`, 'error');
  }
  void forgetPush();
  forgetHistory();
  eraseLocal();
}
