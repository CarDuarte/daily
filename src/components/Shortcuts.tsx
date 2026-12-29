import { useEffect } from 'react';
import { openQuickAdd, redo, undo } from '../actions';
import { todayKey } from '../lib/dates';
import { navigate, parseRoute, type Route } from '../router';
import { activityDialogAtom, automationsAtom, confirmAtom, openTaskAtom, projectDialogAtom, quickAddAtom, shortcutsAtom, useAtom } from '../state';
import { Modal, useLatest } from './ui';

const GO: Record<string, Route> = {
  h: { page: 'home' },
  t: { page: 'today', date: null },
  w: { page: 'work' },
  v: { page: 'review' },
  p: { page: 'projects' },
  r: { page: 'report' },
  s: { page: 'settings' },
};

const LIST: [string, string[]][] = [
  ['New task', ['N']],
  ['Search, or do something', ['Ctrl K', '/']],
  ['Undo', ['Ctrl Z']],
  ['Redo', ['Ctrl Shift Z']],
  ['Go to Home, Today, My work', ['G H', 'G T', 'G W']],
  ['Go to Projects, Report, Settings', ['G P', 'G R', 'G S']],
  ['Review tasks left untouched, one by one', ['G V']],
  ['Select several tasks at once', ['Shift click']],
  ['Close what is open, clear the selection', ['Esc']],
  ['Show these shortcuts', ['?']],
];

const isTyping = (target: EventTarget | null) =>
  target instanceof HTMLElement &&
  (target.isContentEditable || target.matches('textarea, select, input:not([type="checkbox"], [type="radio"], [type="range"], [type="button"])'));

const isBusy = () => [quickAddAtom, projectDialogAtom, activityDialogAtom, confirmAtom, automationsAtom].some((a) => a.get()) || shortcutsAtom.get();

/** A new task for the project or the day you are looking at. */
export function quickAddHere() {
  const route = parseRoute(window.location.hash);
  openQuickAdd(route.page === 'project' ? { projectId: route.id } : route.page === 'today' && !route.date ? { plannedFor: todayKey() } : {});
}

const focusSearch = () => window.dispatchEvent(new Event('daily:search'));

let pageKeys: ((key: string) => boolean) | null = null;

/** What other keys do while a page is shown. The handler returns whether the key means something there. */
export function usePageKeys(handler: (key: string) => boolean) {
  const latest = useLatest(handler);
  useEffect(() => {
    pageKeys = (key) => latest.current(key);
    return () => {
      pageKeys = null;
    };
  }, [latest]);
}

/** Something lies over the page, so its keys wait. */
const isCovered = () => openTaskAtom.get() !== null || document.querySelector('.popover') !== null;

export function useShortcuts() {
  useEffect(() => {
    let leader = 0;
    const onKey = (e: KeyboardEvent) => {
      const key = e.key.toLowerCase();
      if (e.ctrlKey || e.metaKey) {
        if (key === 'k') {
          e.preventDefault();
          focusSearch();
        } else if ((key === 'z' || key === 'y') && !isTyping(e.target) && !isBusy()) {
          e.preventDefault();
          if (key === 'y' || e.shiftKey) redo();
          else undo();
        }
        return;
      }
      if (e.altKey || e.repeat || isTyping(e.target) || isBusy()) return;
      const route = Date.now() - leader < 1500 ? GO[key] : undefined;
      leader = key === 'g' ? Date.now() : 0;
      if (route) {
        openTaskAtom.set(null);
        navigate(route);
      } else if (key === 'n') {
        quickAddHere();
      } else if (key === '/') focusSearch();
      else if (e.key === '?') shortcutsAtom.set(true);
      else if (isCovered() || !pageKeys?.(key)) return;
      e.preventDefault();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);
}

export function ShortcutsHost() {
  if (!useAtom(shortcutsAtom)) return null;
  return (
    <Modal title="Keyboard shortcuts" onClose={() => shortcutsAtom.set(false)} width={480}>
      <dl className="shortcuts">
        {LIST.map(([what, keys]) => (
          <div key={what}>
            <dt>{what}</dt>
            <dd>
              {keys.map((key) => (
                <kbd key={key} className="kbd">
                  {key}
                </kbd>
              ))}
            </dd>
          </div>
        ))}
      </dl>
    </Modal>
  );
}
