// Messages, questions and dialogs.

import {
  activityDialogAtom,
  automationsAtom,
  confirmAtom,
  openPartAtom,
  projectDialogAtom,
  quickAddAtom,
  selectingAtom,
  selectionAtom,
  toastsAtom,
  type ConfirmRequest,
  type Toast,
} from '../state';
import { showTask } from '../router';
import type { Activity, Task } from '../types';

export function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

const MAX_TOASTS = 3;
let toastSeq = 0;

/** Shows a message for a few seconds. Returns its id, for taking it away earlier. */
export function toast(message: string, kind: Toast['kind'] = 'info', action?: Toast['action']): number {
  const id = ++toastSeq;
  toastsAtom.set([...toastsAtom.get(), { id, message, kind, action }].slice(-MAX_TOASTS));
  setTimeout(() => dismissToast(id), action ? 9000 : kind === 'error' ? 6000 : 3200);
  return id;
}

export function dismissToast(id: number) {
  toastsAtom.set(toastsAtom.get().filter((t) => t.id !== id));
}

export function confirmDialog(request: Omit<ConfirmRequest, 'resolve'>): Promise<boolean> {
  return new Promise((resolve) => {
    confirmAtom.get()?.resolve(false);
    confirmAtom.set({
      ...request,
      resolve: (ok) => {
        confirmAtom.set(null);
        resolve(ok);
      },
    });
  });
}

/** `partId` is the subtask or update to show. A notification about an update has the same id. */
export function openTask(id: string | null, partId: string | null = null) {
  openPartAtom.set(partId);
  showTask(id);
}
export const openQuickAdd = (defaults: Partial<Task> = {}) => quickAddAtom.set(defaults);
export const openAutomations = (projectId: string | null) => automationsAtom.set(projectId ?? 'all');
export const select = (ids: Iterable<string> = []) => selectionAtom.set(new Set(ids));
export function stopSelecting() {
  select();
  selectingAtom.set(false);
}
export const openNewProject = () => projectDialogAtom.set({ mode: 'create' });
export const openEditProject = (id: string) => projectDialogAtom.set({ mode: 'edit', id });
export const openActivityDialog = (state: { activityId?: string; defaults?: Partial<Activity> } = {}) =>
  activityDialogAtom.set(state);
