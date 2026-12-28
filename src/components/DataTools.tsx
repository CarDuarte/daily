// Dialogs in Settings for tidying tags and going back to a backup.

import { useEffect, useState } from 'react';
import { Download, History, Trash2 } from 'lucide-react';
import { deleteTag, downloadBackup, errorMessage, renameTag, restoreBackup, toast } from '../actions';
import { formatTimestamp } from '../lib/dates';
import { plain } from '../lib/filter';
import { useDb, useMe } from '../state';
import { api } from '../sync/api';
import { sync } from '../sync/sync';
import type { BackupInfo } from '../types';
import { InlineText, Modal } from './ui';

export function TagsDialog({ onClose }: { onClose: () => void }) {
  const { tasks } = useDb();
  const [text, setText] = useState('');
  const [byName, setByName] = useState(false);
  const counts = new Map<string, number>();
  for (const t of tasks) for (const tag of t.tags) counts.set(tag, (counts.get(tag) ?? 0) + 1);
  const tags = [...counts]
    .filter(([tag]) => plain(tag).includes(plain(text)))
    .sort((a, b) => (byName ? 0 : b[1] - a[1]) || a[0].localeCompare(b[0]));
  return (
    <Modal title="Tags" onClose={onClose} width={520}>
      <p className="hint">Click a tag to rename it everywhere. Give it the name of another tag to make them one.</p>
      <div className="add-row">
        <input className="input" type="search" autoFocus value={text} onChange={(e) => setText(e.target.value)} placeholder={`Find one of ${counts.size} tags`} aria-label="Find a tag" />
        <label className="toggle">
          <input type="checkbox" checked={byName} onChange={(e) => setByName(e.target.checked)} /> A to Z
        </label>
      </div>
      <ul className="tag-rows">
        {tags.map(([tag, count]) => (
          <li key={tag}>
            <span aria-hidden="true">#</span>
            <InlineText value={tag} onSave={(name) => renameTag(tag, name.replace(/^#/, '').replaceAll(',', ' ').trim() || tag)} label="tag" className="grow" />
            <span className="muted small num">
              {count} task{count === 1 ? '' : 's'}
            </span>
            <button type="button" className="icon-btn sm" onClick={() => deleteTag(tag)} aria-label={`Remove the tag ${tag} from all tasks`}>
              <Trash2 size={14} />
            </button>
          </li>
        ))}
        {!tags.length && <li className="muted small pad">No tags found.</li>}
      </ul>
    </Modal>
  );
}

const KINDS: Record<BackupInfo['kind'], string> = {
  daily: 'Start of the day',
  'before-import': 'Before an import',
  'before-restore': 'Before going back to a backup',
  manual: 'Made by you',
  other: 'Other file',
};

export function BackupsDialog({ onClose }: { onClose: () => void }) {
  const admin = useMe().role === 'admin';
  const [backups, setBackups] = useState<BackupInfo[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const load = () => api.backups().then((r) => setBackups(r.backups), (err) => setError(errorMessage(err)));
  useEffect(() => {
    void load();
  }, []);

  const backUp = async () => {
    try {
      await sync(); // Include what was just changed.
      await api.createBackup();
      await load();
      toast('Backup made.');
    } catch (err) {
      toast(errorMessage(err), 'error');
    }
  };

  return (
    <Modal
      title="Backups"
      onClose={onClose}
      width={620}
      footer={
        <>
          <span className="spacer" />
          <button type="button" className="btn primary" onClick={() => void backUp()}>
            Back up now
          </button>
        </>
      }
    >
      <p className="hint">Daily keeps a copy of how things were at the start of each day you change something, for 14 of those days, and one each time before you go back to a backup.</p>
      {error && <p className="form-error">{error}</p>}
      {!backups && !error && <p className="muted small pad">Loading…</p>}
      {backups?.length === 0 && <p className="muted small pad">No backups yet.</p>}
      <ul className="backup-list">
        {backups?.map((b) => (
          <li key={b.id}>
            <div className="grow min0">
              <strong>{formatTimestamp(b.savedAt)}</strong>
              <p className="muted small truncate" title={b.id}>
                {b.kind === 'other' ? b.id : KINDS[b.kind]} · {b.counts.projects ?? 0} projects, {b.counts.tasks ?? 0} tasks
              </p>
            </div>
            <button type="button" className="icon-btn" onClick={() => void downloadBackup(b)} aria-label={`Download the backup of ${formatTimestamp(b.savedAt)}`} title="Download">
              <Download size={16} />
            </button>
            {admin && (
              <button
                type="button"
                className="btn sm"
                onClick={async () => {
                  if (await restoreBackup(b)) onClose();
                }}
              >
                <History size={14} aria-hidden="true" /> Restore
              </button>
            )}
          </li>
        ))}
      </ul>
    </Modal>
  );
}
