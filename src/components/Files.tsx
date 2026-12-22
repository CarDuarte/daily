// The files of a task: adding them with the button or by dropping them on the task, opening, deleting.

import { type DragEvent, useEffect, useRef, useState } from 'react';
import { Download, File as OtherFile, FileImage, FileSpreadsheet, FileText, Paperclip, Trash2, Upload as UploadIcon, X } from 'lucide-react';
import { addFiles, dropUpload, fileUrl, megabytes, removeFile, toast } from '../actions';
import { formatDate, isoToKey } from '../lib/dates';
import { accountsAtom, sessionAtom, type Upload, uploadsAtom, useAtom } from '../state';
import type { Project, Task, TaskFile } from '../types';
import { useWhoSees } from './Accounts';

/** What browsers show by themselves; the rest is downloaded. The same list is in server/files.js. */
const SHOWN = /\.(pdf|png|jpe?g|gif|webp|txt)$/i;

const KINDS: [RegExp, typeof FileText][] = [
  [/\.(png|jpe?g|gif|webp|heic|svg|bmp|tiff?)$/i, FileImage],
  [/\.(xlsx?|xlsm|csv|ods|numbers)$/i, FileSpreadsheet],
  [/\.(pdf|docx?|odt|txt|md|rtf|pages|pptx?)$/i, FileText],
];

function FileIcon({ name }: { name: string }) {
  const Icon = KINDS.find(([ending]) => ending.test(name))?.[1] ?? OtherFile;
  return <Icon size={18} aria-hidden="true" />;
}

const sizeOf = (bytes: number) => (bytes < 1000 ? `${bytes} bytes` : bytes < 1_000_000 ? `${Math.round(bytes / 1000)} KB` : `${(bytes / 1_000_000).toFixed(1)} MB`);

export function FilesSection({ task, project }: { task: Task; project: Project | undefined }) {
  const session = useAtom(sessionAtom);
  const uploads = useAtom(uploadsAtom).filter((u) => u.taskId === task.id);
  const input = useRef<HTMLInputElement>(null);
  const others = useWhoSees(project);
  const max = session?.maxFileBytes;
  if (!max && !task.files.length && session?.user?.role !== 'admin') return null;
  const who = session?.accounts ? ` ${others ?? 'Only you'} can open them.` : '';
  return (
    <section className="drawer-section">
      <div className="section-head">
        <h3>Files {task.files.length > 0 && <span className="count">{task.files.length}</span>}</h3>
        {max && (
          <button type="button" className="btn sm" onClick={() => input.current?.click()}>
            <Paperclip size={14} aria-hidden="true" /> Add files
          </button>
        )}
      </div>
      <input
        ref={input}
        type="file"
        multiple
        hidden
        onChange={(e) => {
          void addFiles(task.id, [...(e.target.files ?? [])]);
          e.target.value = ''; // So the same file can be chosen again.
        }}
      />
      {(task.files.length > 0 || uploads.length > 0) && (
        <ul className="files">
          {task.files.map((file) => (
            <FileRow key={file.id} file={file} />
          ))}
          {uploads.map((upload) => (
            <UploadRow key={upload.id} upload={upload} />
          ))}
        </ul>
      )}
      <p className="muted small">
        {max
          ? `Drop files on the task to add them, up to ${megabytes(max)} each.${who}`
          : 'Tasks can have files once a private Blob store is connected in Vercel. The README says how.'}
      </p>
    </section>
  );
}

function FileRow({ file }: { file: TaskFile }) {
  const accounts = useAtom(accountsAtom);
  const me = useAtom(sessionAtom)?.user?.id;
  const by = file.by === null || file.by === me ? null : accounts.find((a) => a.id === file.by)?.name ?? 'Someone who left';
  const shown = SHOWN.test(file.name);
  return (
    <li className="file">
      <FileIcon name={file.name} />
      <div className="grow min0">
        {/* A new tab, so Daily stays open whatever the answer is. */}
        <a className="file-name truncate" href={fileUrl(file, !shown)} target="_blank" rel="noopener" title={shown ? `Open ${file.name}` : `Download ${file.name}`}>
          {file.name}
        </a>
        <span className="muted small">{[sizeOf(file.size), by, formatDate(isoToKey(file.addedAt))].filter(Boolean).join(' · ')}</span>
      </div>
      {shown && (
        <a className="icon-btn sm" href={fileUrl(file, true)} target="_blank" rel="noopener" aria-label={`Download ${file.name}`} title="Download">
          <Download size={15} />
        </a>
      )}
      <button type="button" className="icon-btn sm" onClick={() => void removeFile(file)} aria-label={`Delete ${file.name}`} title="Delete">
        <Trash2 size={15} />
      </button>
    </li>
  );
}

function UploadRow({ upload }: { upload: Upload }) {
  const percent = Math.round((upload.sent / upload.size) * 100);
  return (
    <li className="file">
      <UploadIcon size={18} aria-hidden="true" />
      <div className="grow min0">
        <span className="file-name truncate">{upload.name}</span>
        {upload.problem ? (
          <span className="small tone-overdue" role="alert">
            Not added. {upload.problem}
          </span>
        ) : (
          <div className="meter meter-sm sending" role="progressbar" aria-label={`Adding ${upload.name}`} aria-valuemin={0} aria-valuemax={100} aria-valuenow={percent}>
            <div className="meter-fill" style={{ width: `${percent}%` }} />
          </div>
        )}
      </div>
      <button type="button" className="icon-btn sm" onClick={() => dropUpload(upload.id)} aria-label={`${upload.problem ? 'Dismiss' : 'Cancel'} ${upload.name}`}>
        <X size={15} />
      </button>
    </li>
  );
}

// ---------- dropping files

const holdsFiles = (e: Pick<DataTransferEvent, 'dataTransfer'>) => Boolean(e.dataTransfer?.types.includes('Files'));
type DataTransferEvent = { dataTransfer: DataTransfer | null };

/** Lets files be dropped anywhere on a task. `dropping` is true while some are held above it. */
export function useFileDrop(taskId: string) {
  const enabled = Boolean(useAtom(sessionAtom)?.maxFileBytes);
  const [dropping, setDropping] = useState(false);
  const depth = useRef(0);
  const stop = () => {
    depth.current = 0;
    setDropping(false);
  };
  if (!enabled) return { dropping: false, target: {} };
  return {
    dropping,
    target: {
      // These also fire for everything inside the task, so entering and leaving are counted.
      onDragEnter: (e: DragEvent) => {
        if (!holdsFiles(e)) return;
        depth.current += 1;
        setDropping(true);
      },
      onDragLeave: (e: DragEvent) => {
        if (holdsFiles(e) && --depth.current <= 0) stop();
      },
      onDrop: (e: DragEvent) => {
        if (!holdsFiles(e)) return;
        e.preventDefault();
        stop();
        const items = [...e.dataTransfer.items].filter((i) => i.kind === 'file');
        const files = items.filter((i) => !i.webkitGetAsEntry?.()?.isDirectory).map((i) => i.getAsFile());
        if (files.length < items.length) toast('Folders can’t be added, only the files in them.', 'error');
        void addFiles(taskId, files.filter((f) => f !== null));
      },
    },
  };
}

/** Keeps a file dropped beside its target from replacing Daily, and an upload from being cut off by closing the tab. */
export function useFileGuards() {
  useEffect(() => {
    const keep = (e: globalThis.DragEvent) => {
      if (holdsFiles(e)) e.preventDefault();
    };
    const warn = (e: BeforeUnloadEvent) => {
      if (uploadsAtom.get().some((u) => !u.problem)) e.preventDefault();
    };
    window.addEventListener('dragover', keep);
    window.addEventListener('drop', keep);
    window.addEventListener('beforeunload', warn);
    return () => {
      window.removeEventListener('dragover', keep);
      window.removeEventListener('drop', keep);
      window.removeEventListener('beforeunload', warn);
    };
  }, []);
}
