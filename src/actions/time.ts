// Logged time and the timer.

import { timeOf, toKey } from '../lib/dates';
import { newId } from '../lib/ids';
import { activityDefaults } from '../lib/logic';
import type { Activity, Timer } from '../types';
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

/** Stops the timer and logs the elapsed time as an activity on the day it started. */
export function stopTimer(): Activity | null {
  const timer = db().timer;
  if (!timer) return null;
  const started = new Date(timer.startedAt);
  const stamp = now();
  const activity: Activity = {
    ...activityDefaults(),
    id: newId(),
    date: toKey(started),
    startTime: timeOf(timer.startedAt),
    minutes: Math.max(1, Math.round((Date.now() - started.getTime()) / 60_000)),
    title: timer.title.trim() || 'Untitled activity',
    projectId: timer.projectId,
    taskId: timer.taskId,
    createdAt: stamp,
    updatedAt: stamp,
  };
  commit({ put: [put('activities', activity), put('meta', { id: 'timer', timer: null })], del: [] }, 'stop timer');
  return activity;
}

export function discardTimer() {
  toastUndo('Timer discarded.', commit({ put: [put('meta', { id: 'timer', timer: null })], del: [] }, 'discard timer'));
}
