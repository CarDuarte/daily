// Files on tasks. Unlike everything else these need a connection: they are too large to keep in the
// browser until there is one, and what is in them shouldn't stay on every device anyway.

import { newId } from '../lib/ids';
import { accountsAtom, dbAtom, sessionAtom, type Upload, uploadsAtom } from '../state';
import { api, ApiError } from '../sync/api';
import { sync, waitingCount } from '../sync/sync';
import type { Project, Task, TaskFile } from '../types';
import { confirmDialog, errorMessage, toast } from './feedback';

const RETRY_AFTER_MS = [1000, 4000];

export const megabytes = (bytes: number) => `${Math.floor(bytes / 1_000_000)} MB`;

/** Where the browser gets a file. The server decides each time whether you may. */
export const fileUrl = ({ id }: TaskFile, download = false) => `/api/files/${encodeURIComponent(id)}${download ? '?download' : ''}`;

const change = (id: string, patch: Partial<Upload>) => uploadsAtom.set(uploadsAtom.get().map((u) => (u.id === id ? { ...u, ...patch } : u)));
export const dropUpload = (id: string) => uploadsAtom.set(uploadsAtom.get().filter((u) => u.id !== id));
const isWanted = (id: string) => uploadsAtom.get().some((u) => u.id === id);

export async function addFiles(taskId: string, picked: Iterable<File>) {
  const max = sessionAtom.get()?.maxFileBytes;
  if (!max) return;
  const files = [...picked];
  const large = files.filter((f) => f.size > max);
  if (large.length) toast(`${large.length === 1 ? `“${large[0].name}” is` : `${large.length} files are`} too large. Files can be up to ${megabytes(max)}.`, 'error');
  const empty = files.filter((f) => !f.size);
  if (empty.length) toast(`“${empty[0].name}” is empty, so it wasn’t added.`, 'error');

  const queue = files.filter((f) => f.size && f.size <= max).map((file) => ({ file, id: newId() }));
  if (!queue.length) return;
  uploadsAtom.set([...uploadsAtom.get(), ...queue.map(({ file, id }) => ({ id, taskId, name: file.name, size: file.size, sent: 0, problem: null }))]);
  // A task made a moment ago has to be on the server before it can get files.
  await sync();
  if (waitingCount()) {
    for (const { id } of queue) change(id, { problem: 'There is no connection right now. Try again when you’re online.' });
    return;
  }
  for (const { file, id } of queue) await upload(id, taskId, file);
}

async function upload(id: string, taskId: string, file: File) {
  if (!isWanted(id)) return;
  try {
    const { id: fileId, partBytes } = await api.startFile(taskId, file.name, file.size);
    for (let index = 0; index * partBytes < file.size; index++) {
      const end = Math.min(file.size, (index + 1) * partBytes);
      await patiently(() => api.sendPart(fileId, index, file.slice(index * partBytes, end)));
      if (!isWanted(id)) return; // Cancelled. The server erases what never gets finished.
      change(id, { sent: end });
    }
    await patiently(() => api.finishFile(fileId));
    await sync('refresh');
    dropUpload(id);
  } catch (err) {
    change(id, { problem: errorMessage(err) });
  }
}

/** Tries again when the connection drops for a moment, which is likely with something large. */
async function patiently<T>(request: () => Promise<T>): Promise<T> {
  for (const wait of RETRY_AFTER_MS) {
    try {
      return await request();
    } catch (err) {
      if (!(err instanceof ApiError) || err.refused || (err.status > 0 && err.status < 500)) throw err;
      await new Promise((resolve) => setTimeout(resolve, wait));
    }
  }
  return request();
}

/**
 * Files may hold what only a few people should see. So before some reach more people, because their
 * task moves or its project is shared, this says who that is. False means it shouldn't happen.
 */
export async function mayReach(tasks: Task[], members: Project['members']): Promise<boolean> {
  const db = dbAtom.get();
  const session = sessionAtom.get();
  if (!db || !session?.accounts) return true;
  const seenBy = new Map(db.projects.map((p) => [p.id, p.members]));
  const added = new Set<string>();
  const files = tasks.flatMap((task) => {
    const now = seenBy.get(task.projectId) ?? null;
    if (now === null || !task.files.length) return []; // Everyone sees it already.
    const more = members?.filter((id) => !now.includes(id));
    more?.forEach((id) => added.add(id));
    return more?.length === 0 ? [] : task.files;
  });
  if (!files.length) return true;
  const names = [...added].map((id) => (id === session.user?.id ? 'You' : accountsAtom.get().find((a) => a.id === id)?.name ?? 'Someone'));
  const some = files.slice(0, 3).map((f) => `“${f.name}”`).join(', ');
  return confirmDialog({
    title: files.length === 1 ? 'Share this file too?' : `Share ${files.length} files too?`,
    message: `${members ? names.join(' and ') : 'Everyone who can sign in'} will be able to open ${some}${files.length > 3 ? ` and ${files.length - 3} more` : ''}.`,
    confirmLabel: 'Share',
  });
}

export async function removeFile(file: TaskFile) {
  try {
    await api.removeFile(file.id);
    await sync('refresh');
    toast(`“${file.name}” deleted. It is erased for good in a day or two.`, 'info', { label: 'Undo', run: () => void restoreFile(file) });
  } catch (err) {
    toast(`“${file.name}” wasn’t deleted. ${errorMessage(err)}`, 'error');
  }
}

async function restoreFile(file: TaskFile) {
  try {
    await api.restoreFile(file.id);
    await sync('refresh');
    toast(`“${file.name}” is back.`);
  } catch (err) {
    toast(errorMessage(err), 'error');
  }
}
