import { useEffect, useState } from 'react';
import { Bell, CalendarClock, CircleDot, CloudOff, CloudUpload, FolderOpen, MessageSquareText, UserRound, Zap } from 'lucide-react';
import { clearInbox, errorMessage, markRead, openTask, toast } from '../actions';
import { formatTimestamp } from '../lib/dates';
import { navigate } from '../router';
import { sessionAtom, syncAtom, useAtom, useDb } from '../state';
import { type PushState, pushState, turnOffPush, turnOnPush } from '../sync/push';
import { sync } from '../sync/sync';
import type { Notice } from '../types';
import { Popover, useAnchor } from './ui';

const ICONS: Record<Notice['kind'], typeof Bell> = { assigned: UserRound, status: CircleDot, update: MessageSquareText, shared: FolderOpen, automation: Zap, due: CalendarClock };
const MAX_SHOWN = 40;

export function NotificationBell() {
  const { inbox } = useDb();
  const pop = useAnchor();
  const unread = inbox.filter((n) => !n.read);
  const sorted = [...inbox].sort((a, b) => b.at.localeCompare(a.at)).slice(0, MAX_SHOWN);

  const open = (notice: Notice) => {
    pop.close();
    markRead([notice.id]);
    if (notice.taskId) openTask(notice.taskId, notice.id);
    else if (notice.projectId) navigate({ page: 'project', id: notice.projectId });
    else if (notice.kind === 'due') navigate({ page: 'today', date: null });
    else navigate({ page: 'work' });
  };

  return (
    <>
      <button
        type="button"
        className="icon-btn bell"
        onClick={pop.toggle}
        aria-expanded={Boolean(pop.anchor)}
        aria-label={unread.length ? `Notifications, ${unread.length} unread` : 'Notifications'}
      >
        <Bell size={18} />
        {unread.length > 0 && <span className="bell-count">{unread.length > 99 ? '99+' : unread.length}</span>}
      </button>
      <Popover anchor={pop.anchor} onClose={pop.close} align="end" className="inbox sheet" label="Notifications" toRead>
        <header className="inbox-head">
          <h2>Notifications</h2>
          {unread.length > 0 ? (
            <button type="button" className="btn ghost sm" onClick={() => markRead(unread.map((n) => n.id))}>
              Mark all as read
            </button>
          ) : (
            inbox.length > 0 && (
              <button type="button" className="btn ghost sm" onClick={clearInbox}>
                Clear
              </button>
            )
          )}
        </header>
        {sorted.length ? (
          <ul className="notices">
            {sorted.map((n) => {
              const Icon = ICONS[n.kind] ?? Bell;
              return (
                <li key={n.id}>
                  <button type="button" className={`notice${n.read ? '' : ' unread'}`} onClick={() => open(n)}>
                    <Icon size={16} aria-hidden="true" />
                    <span className="grow">
                      <span>{n.text}</span>
                      <span className="muted small">{formatTimestamp(n.at)}</span>
                    </span>
                    {!n.read && <span className="unread-dot" aria-label="Unread" />}
                  </button>
                </li>
              );
            })}
          </ul>
        ) : (
          <p className="muted small inbox-empty">Nothing new. You hear here about tasks that are due, tasks others give you, updates on yours or that mention you, and automations that notify you.</p>
        )}
        <PushToggle />
      </Popover>
    </>
  );
}

const PUSH_HINTS: Partial<Record<PushState, string>> = {
  blocked: 'Notifications are blocked for this site in your browser’s settings.',
  'install-first': 'To get notifications on this device, first add Daily to your home screen (Share > Add to Home Screen).',
};

function PushToggle() {
  const session = useAtom(sessionAtom);
  const [state, setState] = useState<PushState | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    void pushState().then(setState);
  }, []);
  if (!session?.accounts || !state || state === 'unsupported') return null;
  if (PUSH_HINTS[state]) return <p className="muted small inbox-foot">{PUSH_HINTS[state]}</p>;
  return (
    <label className="toggle inbox-foot">
      <input
        type="checkbox"
        checked={state === 'on'}
        disabled={busy}
        onChange={async (e) => {
          setBusy(true);
          try {
            setState(await (e.target.checked ? turnOnPush() : turnOffPush()));
          } catch (err) {
            toast(`Couldn’t change that. ${errorMessage(err)}`, 'error');
          }
          setBusy(false);
        }}
      />
      Notify me on this device, also when Daily is closed
    </label>
  );
}

/** Says when changes aren't on the server yet. Quiet as long as all is well. */
export function SyncStatus() {
  const { state, waiting, problem } = useAtom(syncAtom);
  if (state === 'saved') return null;
  if (state === 'saving') {
    return (
      <span className="sync-status saving" role="status">
        <CloudUpload size={15} aria-hidden="true" /> Saving…
      </span>
    );
  }
  return (
    <button type="button" className="btn sm sync-status waiting" title={`${problem ?? ''} Click to try again.`} onClick={() => void sync('refresh')}>
      <CloudOff size={15} aria-hidden="true" />
      {waiting ? 'Not saved yet' : 'Offline'}
      <span className="sr-only" role="status">
        {waiting ? 'Your changes are kept on this device until the server answers.' : 'Showing the copy on this device.'}
      </span>
    </button>
  );
}
