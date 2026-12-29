// The search field in the top bar. It finds tasks, projects and things to do.

import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { CircleCheck, CircleDashed, CornerDownLeft, FolderPlus, History, Keyboard, ListTodo, Moon, Plus, Redo2, Search, Settings, Sun, Undo2, Zap } from 'lucide-react';
import { exportData, historyAtom, openAutomations, openNewProject, openQuickAdd, openTask, redo, undo } from '../actions';
import { plain, wordsOf } from '../lib/filter';
import { isDone } from '../lib/logic';
import { search } from '../lib/search';
import { setThemePref } from '../lib/theme';
import { navigate } from '../router';
import { shortcutsAtom, useAtom, useDb } from '../state';

interface Item {
  key: string;
  section: string;
  icon: ReactNode;
  title: string;
  sub?: string | null;
  run: () => void;
}

const MAX_TASKS = 8;

function useCommands(): Item[] {
  const history = useAtom(historyAtom);
  const isDark = document.documentElement.dataset.theme === 'dark'; // It can change by itself, with the system's.
  return useMemo(() => {
    const icon = { size: 15, 'aria-hidden': true } as const;
    const command = (key: string, title: string, iconElement: ReactNode, run: () => void, sub?: string): Item => ({ key, section: 'Do', title, icon: iconElement, run, sub });
    return [
      command('new-task', 'New task', <Plus {...icon} />, () => openQuickAdd(), 'N'),
      command('new-project', 'New project', <FolderPlus {...icon} />, openNewProject),
      ...(history.undo ? [command('undo', `Undo ${history.undo}`, <Undo2 {...icon} />, undo, 'Ctrl Z')] : []),
      ...(history.redo ? [command('redo', `Redo ${history.redo}`, <Redo2 {...icon} />, redo, 'Ctrl Shift Z')] : []),
      command('today', 'Plan today', <Sun {...icon} />, () => navigate({ page: 'today', date: null }), 'G T'),
      command('work', 'Go to My work', <ListTodo {...icon} />, () => navigate({ page: 'work' }), 'G W'),
      command('review', 'Review tasks left untouched', <History {...icon} />, () => navigate({ page: 'review' }), 'G V'),
      command('report', 'Write a report', <CircleCheck {...icon} />, () => navigate({ page: 'report' }), 'G R'),
      command('automations', 'Automations', <Zap {...icon} />, () => openAutomations(null)),
      command('settings', 'Settings', <Settings {...icon} />, () => navigate({ page: 'settings' }), 'G S'),
      command('theme', isDark ? 'Switch to the light theme' : 'Switch to the dark theme', isDark ? <Sun {...icon} /> : <Moon {...icon} />, () => setThemePref(isDark ? 'light' : 'dark')),
      command('export', 'Export everything', <CornerDownLeft {...icon} />, exportData),
      command('shortcuts', 'Keyboard shortcuts', <Keyboard {...icon} />, () => shortcutsAtom.set(true), '?'),
    ];
  }, [history, isDark]);
}

export function GlobalSearch() {
  const db = useDb();
  const [query, setQuery] = useState('');
  const [open, setOpen] = useState(false);
  const [index, setIndex] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLUListElement>(null);
  const commands = useCommands();

  useEffect(() => {
    const focus = () => {
      inputRef.current?.focus();
      inputRef.current?.select();
    };
    window.addEventListener('daily:search', focus);
    return () => window.removeEventListener('daily:search', focus);
  }, []);

  const words = wordsOf(query);
  const { items, total } = useMemo<{ items: Item[]; total: number }>(() => {
    if (!words.length) return { items: commands.slice(0, 8), total: 0 };
    const found = search(db, query, MAX_TASKS);
    const projects = new Map(db.projects.map((p) => [p.id, p]));
    return {
      total: found.total,
      items: [
        ...found.projects.map((p): Item => ({ key: p.id, section: 'Projects', icon: p.icon, title: p.name, run: () => navigate({ page: 'project', id: p.id }) })),
        ...found.tasks.map(({ task, excerpt, part }): Item => ({
          key: task.id,
          section: 'Tasks',
          icon: isDone(db.settings, task) ? <CircleCheck size={15} /> : <CircleDashed size={15} />,
          title: task.title,
          sub: excerpt ?? projects.get(task.projectId)?.name,
          run: () => openTask(task.id, part),
        })),
        ...commands.filter((c) => words.every((w) => plain(c.title).includes(w))).slice(0, 3),
      ],
    };
  }, [db, query, commands]);

  useEffect(() => {
    listRef.current?.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: 'nearest' });
  }, [index]);

  const close = () => {
    setOpen(false);
    setQuery('');
    setIndex(0);
    inputRef.current?.blur();
  };
  const choose = (item: Item) => {
    close();
    item.run();
  };
  const seeAll = () => {
    const params = new URLSearchParams({ q: query.trim(), done: '1' });
    close();
    navigate({ page: 'work' }, params.toString());
  };

  return (
    <div className="search">
      <Search size={16} className="search-icon" aria-hidden="true" />
      <input
        ref={inputRef}
        type="search"
        value={query}
        placeholder="Search or do something"
        aria-label="Search tasks and projects, or run a command"
        role="combobox"
        aria-expanded={open}
        aria-controls="search-results"
        aria-activedescendant={open && items[index] ? `search-result-${index}` : undefined}
        onChange={(e) => {
          setQuery(e.target.value);
          setOpen(true);
          setIndex(0);
        }}
        onFocus={() => setOpen(true)}
        onBlur={() => setOpen(false)}
        onKeyDown={(e) => {
          if (e.key === 'ArrowDown') {
            e.preventDefault();
            setIndex((i) => Math.min(i + 1, items.length - 1));
          } else if (e.key === 'ArrowUp') {
            e.preventDefault();
            setIndex((i) => Math.max(i - 1, 0));
          } else if (e.key === 'Enter' && items[index]) {
            e.preventDefault();
            choose(items[index]);
          } else if (e.key === 'Escape') {
            e.stopPropagation();
            close();
          }
        }}
      />
      <kbd className="kbd" aria-hidden="true">
        Ctrl K
      </kbd>
      {open && (
        <ul ref={listRef} id="search-results" className="search-results" role="listbox" aria-label="Results">
          {items.map((item, i) => (
            <li
              key={item.key}
              id={`search-result-${i}`}
              role="option"
              aria-selected={i === index}
              className={`${i === index ? 'active' : ''}${words.length && item.section !== items[i - 1]?.section ? ' first' : ''}`}
              data-section={item.section}
              onMouseDown={(e) => e.preventDefault()}
              onMouseEnter={() => setIndex(i)}
              onClick={() => choose(item)}
            >
              <span className="sr-icon" aria-hidden="true">
                {item.icon}
              </span>
              <span className="sr-title truncate">{item.title}</span>
              {item.sub && <span className="sr-sub truncate">{item.sub}</span>}
            </li>
          ))}
          {!items.length && <li className="sr-empty">No matches</li>}
          {total > MAX_TASKS && (
            <li className="sr-more" onMouseDown={(e) => e.preventDefault()} onClick={seeAll}>
              See all {total} tasks
            </li>
          )}
        </ul>
      )}
    </div>
  );
}
