import { useMemo, useState } from 'react';
import { Sun, X } from 'lucide-react';
import { createTask, openTask, toast } from '../actions';
import { capture, type Captured } from '../lib/capture';
import { todayKey } from '../lib/dates';
import { byOrder } from '../lib/logic';
import { repeatFrom } from '../lib/repeat';
import { quickProject } from '../lib/start';
import { quickAddAtom, sessionAtom, useAtom, useDb } from '../state';
import type { Project, Task } from '../types';
import { Modal, useLocalState } from './ui';

export function QuickAddHost() {
  const defaults = useAtom(quickAddAtom);
  return defaults ? <QuickAddDialog defaults={defaults} onClose={() => quickAddAtom.set(null)} /> : null;
}

/** Reads what is typed and remembers which parts to leave as plain text. */
export function useCapture(initial = '') {
  const db = useDb();
  const [text, setText] = useState(initial);
  const [keep, setKeep] = useState<string[]>([]);
  const captured = useMemo(() => capture(text, db, todayKey(), keep), [text, db, keep]);
  return {
    text,
    captured,
    setText,
    keepAsText: (part: string) => setKeep([...keep, part]),
    reset: () => {
      setText('');
      setKeep([]);
    },
  };
}

/** The fields of a new task that were recognized. */
export function fieldsOf({ title, dueDate, repeat, priorityId, ownerId, tags, estimateHours }: Captured): Partial<Task> {
  return {
    title,
    tags,
    ...(dueDate && { dueDate }),
    ...(repeat && { repeat: repeatFrom(repeat, dueDate) }),
    ...(priorityId && { priorityId }),
    ...(ownerId && { ownerId }),
    ...(estimateHours && { estimateHours }),
  };
}

export function CapturedTokens({ captured, onKeep }: { captured: Captured; onKeep: (part: string) => void }) {
  if (!captured.tokens.length) return null;
  return (
    <div className="captured" aria-live="polite">
      {captured.tokens.map((token) => (
        <span key={token.text} className={`tag token-${token.kind}`}>
          {token.label}
          <button type="button" title="Keep it as text" aria-label={`Keep “${token.text}” as text`} onClick={() => onKeep(token.text)}>
            <X size={11} />
          </button>
        </span>
      ))}
    </div>
  );
}

/** The project for a quick task: the one chosen here, or what quickProject() suggests. */
export function useQuickProject(open: Project[], initial: string | null = null): [string, (id: string) => void] {
  const db = useDb();
  const accounts = useAtom(sessionAtom)?.accounts ?? false;
  const [lastUsed, setLastUsed] = useLocalState<string | null>('daily.quickadd.project', null);
  const [chosen, setChosen] = useState(initial);
  const choose = (id: string) => {
    setChosen(id);
    setLastUsed(id);
  };
  return [open.some((p) => p.id === chosen) ? chosen! : quickProject(db, open, lastUsed, accounts) ?? '', choose];
}

function QuickAddDialog({ defaults, onClose }: { defaults: Partial<Task>; onClose: () => void }) {
  const db = useDb();
  const { text, captured, setText, keepAsText, reset } = useCapture(defaults.title);
  const [plan, setPlan] = useState(Boolean(defaults.plannedFor));
  const projects = db.projects.filter((p) => p.status === 'active' || p.status === 'on_hold').sort(byOrder);
  const [suggested, choose] = useQuickProject(projects, defaults.projectId);
  const projectId = projects.some((p) => p.id === captured.projectId) ? captured.projectId! : suggested;
  const ready = captured.title !== '' && projectId !== '';

  const add = (another: boolean) => {
    if (!ready) return;
    const task = createTask({
      ...defaults,
      ...fieldsOf(captured),
      projectId,
      groupId: projectId === defaults.projectId ? defaults.groupId : undefined,
      plannedFor: plan ? todayKey() : null,
    });
    toast(`Added to ${db.projects.find((p) => p.id === projectId)?.name}.`, 'info', { label: 'Open', run: () => openTask(task.id) });
    if (another) reset();
    else onClose();
  };

  return (
    <Modal
      title="New task"
      onClose={onClose}
      width={600}
      footer={
        <>
          <button type="button" className="btn ghost wide-only" disabled={!ready} onClick={() => add(true)} title="Ctrl+Enter">
            Add and write another
          </button>
          <span className="spacer" />
          <button type="button" className="btn" onClick={onClose}>
            Cancel
          </button>
          <button type="button" className="btn primary" disabled={!ready} onClick={() => add(false)}>
            Add task
          </button>
        </>
      }
    >
      <form
        className="form"
        onSubmit={(e) => {
          e.preventDefault();
          add(false);
        }}
      >
        <input
          className="input quick-add-text"
          autoFocus
          value={text}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
              e.preventDefault();
              add(true);
            }
          }}
          placeholder="What needs doing?"
          aria-label="New task"
          aria-describedby="quick-add-help"
        />
        <CapturedTokens captured={captured} onKeep={keepAsText} />
        <p id="quick-add-help" className="hint">
          {defaults.notes ? 'What you shared goes into its notes. ' : ''}You can write it all in one line: <em>Renew certificate friday !high #security @ana ~2h</em>. Also <em>every monday</em> and <em>/project</em>.
        </p>
        <div className="field-row">
          <label className="field grow">
            <span>Project</span>
            <select
              className="select"
              value={projectId}
              onChange={(e) => {
                choose(e.target.value);
                const typed = captured.tokens.find((t) => t.kind === 'project');
                if (typed) keepAsText(typed.text);
              }}
            >
              {projects.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.icon} {p.name}
                </option>
              ))}
            </select>
          </label>
          <label className="toggle end">
            <input type="checkbox" checked={plan} onChange={(e) => setPlan(e.target.checked)} />
            <Sun size={14} aria-hidden="true" /> Plan it for today
          </label>
        </div>
        <button type="submit" hidden />
      </form>
    </Modal>
  );
}
