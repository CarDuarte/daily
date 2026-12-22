// Notifications from the browser itself, also while Daily is closed. The service worker
// (public/sw.js) shows them; it only exists in the built app, not during development.

import { api } from './api';

export type PushState = 'unsupported' | 'install-first' | 'blocked' | 'off' | 'on';

const supported = () => 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;

const isApple = () => /iPhone|iPad/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);

/** Registered in the built app only; undefined when there is none. */
const registration = async () => (supported() ? navigator.serviceWorker.getRegistration() : undefined);

export async function pushState(): Promise<PushState> {
  // Apple only allows them for apps added to the home screen.
  if (!supported()) return isApple() ? 'install-first' : 'unsupported';
  if (!(await registration())) return 'unsupported';
  if (Notification.permission === 'denied') return 'blocked';
  return (await (await navigator.serviceWorker.ready).pushManager.getSubscription()) ? 'on' : 'off';
}

const keyBytes = (key: string) => {
  const text = atob(key.replaceAll('-', '+').replaceAll('_', '/'));
  return Uint8Array.from(text, (c) => c.charCodeAt(0));
};

export async function turnOnPush(): Promise<PushState> {
  if ((await Notification.requestPermission()) !== 'granted') return pushState();
  const { pushManager } = await navigator.serviceWorker.ready;
  const { key } = await api.pushKey();
  const subscription = await pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: keyBytes(key) });
  await api.addPush(subscription.endpoint);
  return 'on';
}

export async function turnOffPush(): Promise<PushState> {
  const subscription = await (await registration())?.pushManager.getSubscription();
  if (subscription) {
    await subscription.unsubscribe();
    await api.removePush(subscription.endpoint).catch(() => undefined);
  }
  return pushState();
}

/** Browsers may renew their address, so it is sent again on each start. */
export async function renewPush() {
  const subscription = await (await registration())?.pushManager.getSubscription();
  if (subscription) await api.addPush(subscription.endpoint).catch(() => undefined);
}
