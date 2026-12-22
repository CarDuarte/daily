// Export, import and backups.

import { formatTimestamp, todayKey } from '../lib/dates';
import { fromServer, toCollections } from '../lib/wire';
import { accountsAtom, openTaskAtom, sessionAtom, toastsAtom } from '../state';
import { api } from '../sync/api';
import { replacedOnServer, sync, waitingCount } from '../sync/sync';
import type { BackupInfo, DB, RawCollections } from '../types';
import { confirmDialog, errorMessage, toast } from './feedback';
import { startingMembers } from './projects';
import { likelyPerson } from './settings';
import { db, forgetHistory, now } from './store';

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
  downloadCollections(`daily-export-${todayKey()}.json`, toCollections({ ...current, tasks }));
}

/** Opens a CSV in Excel with the right characters, and keeps cells from being run as formulas. */
export function exportCsv(name: string, rows: (string | number | null)[][]) {
  const cell = (value: string | number | null) => {
    const text = typeof value === 'string' && /^[=+\-@\t\r]/.test(value) ? `'${value}` : String(value ?? '');
    return /[",\n\r]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
  };
  download(name, `\uFEFF${rows.map((row) => row.map(cell).join(',')).join('\r\n')}`, 'text/csv;charset=utf-8');
}

/** Whether a file comes from Daily without accounts, such as on your own computer. */
const isFromOnePerson = ({ projects, settings }: DB) => !projects.some((p) => p.members) && !settings.people.some((p) => p.account);

/**
 * Fits a file to the accounts here. From your own computer its projects were only yours, so they stay
 * that way until you share them. Its people don't know who signs in as whom, so that goes by name.
 */
function withAccounts(imported: DB): DB {
  const known = new Map(accountsAtom.get().map((a) => [a.id, a]));
  const people = imported.settings.people.map((p) => (p.account && !known.has(p.account) ? { ...p, account: null } : p));
  for (const account of known.values()) {
    if (people.some((p) => p.account === account.id)) continue;
    const person = likelyPerson(people, account.name);
    if (person) people[people.indexOf(person)] = { ...person, account: account.id };
  }
  const members = startingMembers();
  const projects = isFromOnePerson(imported) ? imported.projects.map((p) => ({ ...p, members })) : imported.projects;
  return { ...imported, projects, settings: { ...imported.settings, people } };
}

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
  const { projects, tasks, activities } = imported;
  const staysPrivate = sessionAtom.get()?.accounts && isFromOnePerson(imported) ? ' Only you will see the imported projects, until you share them.' : '';
  const ok = await confirmDialog({
    title: 'Replace all data?',
    message: `The projects you can see, and your own time log, routines and notes, will be replaced with this file (${projects.length} projects, ${tasks.length} tasks, ${activities.length} logged activities).${staysPrivate} A backup is made first, so you can go back.`,
    confirmLabel: 'Replace everything',
    danger: true,
  });
  return ok && replaceWith(() => api.replaceAll(toCollections(withAccounts(imported))), 'Import complete.');
}

export async function restoreBackup(backup: BackupInfo): Promise<boolean> {
  const ok = await confirmDialog({
    title: 'Go back to this backup?',
    message: `The projects you can see, and your own time log, routines and notes, will be as they were on ${formatTimestamp(backup.savedAt)}. Projects that are private now stay private. What you have now is backed up first.`,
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
