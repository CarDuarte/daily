// Export, import and backups.

import { additions, describeAdded, describeAdding, describeLeftOut } from '../lib/additions';
import { formatTimestamp, todayKey } from '../lib/dates';
import { updatesOn } from '../lib/updates';
import { fromServer, toCollections } from '../lib/wire';
import { accountsAtom, openTaskAtom, sessionAtom, syncAtom, toastsAtom } from '../state';
import { api } from '../sync/api';
import { replacedOnServer, sync, waitingCount } from '../sync/sync';
import type { BackupInfo, DB, RawCollections } from '../types';
import { confirmDialog, errorMessage, toast } from './feedback';
import { commitQuietly, db, forgetHistory, now, toastUndo } from './store';

export function download(name: string, content: string, type: string) {
  const url = URL.createObjectURL(new Blob([content], { type }));
  const link = document.createElement('a');
  link.href = url;
  link.download = name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

const downloadCollections = (name: string, collections: object) =>
  download(name, JSON.stringify({ app: 'daily', version: 2, exportedAt: now(), collections }, null, 2), 'application/json');

export function exportData() {
  const current = db();
  // The files themselves can't come along, so their names don't either.
  const tasks = current.tasks.map((t) => ({ ...t, files: [] }));
  // Neither does what is left of deleted tasks.
  const updates = tasks.flatMap(updatesOn(current.updates));
  downloadCollections(`daily-export-${todayKey()}.json`, toCollections({ ...current, tasks, updates }));
}

/** Opens a CSV in Excel with the right characters, and keeps cells from being run as formulas. */
export function exportCsv(name: string, rows: (string | number | null)[][]) {
  const cell = (value: string | number | null) => {
    const text = typeof value === 'string' && /^[=+\-@\t\r]/.test(value) ? `'${value}` : String(value ?? '');
    return /[",\n\r]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
  };
  download(name, `\uFEFF${rows.map((row) => row.map(cell).join(',')).join('\r\n')}`, 'text/csv;charset=utf-8');
}

/** Adds what is in an export file. Nothing that is here changes, whoever it belongs to. */
export async function importData(file: File): Promise<boolean> {
  let imported: DB | null = null;
  try {
    const { collections } = JSON.parse(await file.text()) as { collections?: RawCollections };
    if (collections && typeof collections === 'object') imported = fromServer(collections);
  } catch {
    toast('That file is not valid JSON.', 'error');
    return false;
  }
  if (!imported) {
    toast('That file is not a Daily export.', 'error');
    return false;
  }
  // What is here already only shows with the latest data, also from your other devices.
  await sync('refresh');
  const session = sessionAtom.get();
  if (syncAtom.get().state !== 'saved' || !session?.user) {
    toast('The server doesn’t answer right now, so nothing was added. Try again in a moment.', 'error');
    return false;
  }
  const { user, accounts } = session;
  const plan = () => additions(db(), imported, { user, accounts: accounts ? accountsAtom.get() : null, today: todayKey() });
  const planned = plan();
  if (!planned.changes.put.length) {
    const leftOut = describeLeftOut(planned);
    toast(leftOut ? `There is nothing to add. ${leftOut}` : 'Everything in that file is here already.');
    return false;
  }
  if (!(await confirmDialog({ title: 'Add this file?', message: describeAdding(planned, accounts), confirmLabel: 'Add' }))) return false;
  const adding = plan(); // Something may have changed since the question.
  toastUndo(`${describeAdded(adding) || 'The file'} added.`, commitQuietly(adding.changes, 'import'));
  return true;
}

export async function restoreBackup(backup: BackupInfo): Promise<boolean> {
  const forOthers = sessionAtom.get()?.accounts ? ' That includes projects that other people made or work in, for them too. Projects that are private now stay private.' : '';
  const ok = await confirmDialog({
    title: 'Go back to this backup?',
    message: `The projects you can see, and your own time log, routines and notes, will be as they were on ${formatTimestamp(backup.savedAt)}.${forOthers} What you have now is backed up first.`,
    confirmLabel: 'Restore',
    danger: true,
  });
  return ok && replaceWith(() => api.restore(backup.id), 'Backup restored.');
}

async function replaceWith(request: () => Promise<unknown>, done: string): Promise<boolean> {
  try {
    await sync(); // Edits still on their way belong to the old data.
    if (waitingCount()) throw new Error('Some of your changes haven’t reached the server yet. Try again once they are saved.');
    await request();
    openTaskAtom.set(null);
    toastsAtom.set([]); // Their "Undo" was about the old data.
    forgetHistory();
    await replacedOnServer();
    toast(done);
    return true;
  } catch (err) {
    toast(errorMessage(err), 'error');
    return false;
  }
}

export async function downloadBackup({ id, savedAt }: BackupInfo) {
  try {
    downloadCollections(`daily-backup-${savedAt.slice(0, 10)}.json`, (await api.readBackup(id)).collections);
  } catch (err) {
    toast(errorMessage(err), 'error');
  }
}
