// Going through open tasks one at a time (lib/review.ts says which).

import { todayKey } from '../lib/dates';
import { clip } from '../lib/logic';
import type { Task } from '../types';
import { dismissToast } from './feedback';
import { commit, put, type Step, toastUndo } from './store';

/** Leaves a task as it is, and out of your review for a while. Only you know: the task itself doesn't change. */
export const keepTask = (id: string) => commit({ put: [put('kept', { id, keptOn: todayKey() })], del: [] }, 'keep task');

const MAX_TITLE = 40;
let lastMessage = 0;

/**
 * Says what a step in the review did, with a button to take it back. The next task is on the screen
 * by then, so this names the one it is about. Only the last of these messages stays.
 */
export function sayReviewed({ title }: Task, what: string, step: Step | null) {
  if (!step) return;
  dismissToast(lastMessage);
  const name = clip(title, MAX_TITLE);
  lastMessage = toastUndo(`“${name === title ? title : `${name.trimEnd()}…`}” ${what}`, step);
}
