// Logged time and the timer.

import { diffDays, formatDate, formatMinutes, formatRelativeInline, timeOf, todayKey, toKey } from '../lib/dates';
import { newId } from '../lib/ids';
import { activityDefaults } from '../lib/logic';
import type { Activity, Timer } from '../types';
import { openActivityDialog, toast } from './feedback';
import { commit, db, del, now, put, toastUndo } from './store';

export function createActivity(data: Partial<Activity> & { date: string }): Activity {
  const stamp = now();
  const activity: Activity = { ...activityDefaults(), ...data, id: newId(), createdAt: stamp, updatedAt: stamp };
  commit({ put: [put('activities', activity)], del: [] }, 'log time');
  return activity;
}

export function updateActivity(id: string, patch: Partial<Activity>) {
  const activity = db().activities.find((a) => a.id === id);
  if (activity) commit({ put: [put('activities', { ...activity, ...patch, updatedAt: now() })], del: [] }, 'edit logged time');
}

export function deleteActivity(id: string) {
  toastUndo('Entry deleted.', commit({ put: [], del: [del('activities', id)] }, 'delete logged time'));
}

export function startTimer(timer: Omit<Timer, 'startedAt'>) {
  commit({ put: [put('meta', { id: 'timer', timer: { ...timer, startedAt: now() } })], del: [] }, 'start timer');
}

/** Nobody works this long without a break: a timer that ran longer was forgotten. */
const FORGOTTEN_MINUTES = 12 * 60;

/**
 * Stops the timer and logs the elapsed time as an activity on the day it started. When it was
 * forgotten, it goes on until someone says in a dialog how long they really worked, which comes back
 * here as `known`. Returns what was logged, if anything was.
 */
export function stopTimer(known?: Partial<Activity>): Activity | null {
  const timer = db().timer;
  if (!timer) return null;
  const started = new Date(timer.startedAt);
  const minutes = Math.max(1, Math.round((Date.now() - started.getTime()) / 60_000));
  const ran = {
    date: toKey(started),
    startTime: timeOf(timer.startedAt),
    title: timer.title.trim() || 'Untitled activity',
    projectId: timer.projectId,
    taskId: timer.taskId,
  };
  if (!known && minutes > FORGOTTEN_MINUTES) {
    openActivityDialog({ defaults: ran, forgotten: minutes });
    return null;
  }
  const stamp = now();
  const activity: Activity = { ...activityDefaults(), ...ran, minutes, ...known, id: newId(), createdAt: stamp, updatedAt: stamp };
  commit({ put: [put('activities', activity), put('meta', { id: 'timer', timer: null })], del: [] }, 'stop timer');
  return activity;
}

/** Says what a timer logged, with the date unless that is near. */
export function sayLogged(activity: Activity | null) {
  if (!activity) return;
  const near = Math.abs(diffDays(activity.date, todayKey())) <= 1;
  toast(`Logged ${formatMinutes(activity.minutes)} ${near ? formatRelativeInline(activity.date) : `on ${formatDate(activity.date)}`}.`);
}

export function discardTimer() {
  toastUndo('Timer discarded.', commit({ put: [put('meta', { id: 'timer', timer: null })], del: [] }, 'discard timer'));
}
