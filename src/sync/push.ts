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

const subscriptionHere = async () => (await registration())?.pushManager.getSubscription();

/** Where notifications for this browser go, if it asked for them. */
export const pushEndpoint = async (): Promise<string | undefined> => (await subscriptionHere().catch(() => undefined))?.endpoint;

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
  const subscription = await subscriptionHere();
  if (subscription) {
    await subscription.unsubscribe();
    await api.removePush(subscription.endpoint).catch(() => undefined);
  }
  return pushState();
}

/** After signing out here. Whoever signs in next is asked anew. */
export async function forgetPush() {
  await (await subscriptionHere().catch(() => undefined))?.unsubscribe().catch(() => undefined);
}

/**
 * Browsers may renew their address, so it is sent again on each start. That also brings notifications
 * back after signing in again where you were signed out from another device.
 */
export async function renewPush() {
  const endpoint = await pushEndpoint();
  if (endpoint) await api.addPush(endpoint).catch(() => undefined);
}
