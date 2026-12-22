import { useEffect, useMemo, useRef, useState } from 'react';
import {
  CircleDashed,
  Ellipsis,
  FolderKanban,
  House,
  ListTodo,
  LogOut,
  Menu as MenuIcon,
  Play,
  Plus,
  Search,
  Settings,
  Square,
  Sun,
  X,
} from 'lucide-react';
import { confirmDialog, discardTimer, logout, openNewProject, openTask, startTimer, stopTimer, toast } from '../actions';
import { toneOf } from '../lib/colors';
import { diffDays, formatClock, formatDate, formatMinutes, formatRelativeInline, todayKey } from '../lib/dates';
import { byOrder, isDone, projectProgress } from '../lib/logic';
import { hrefOf, navigate, useRoute, type Route } from '../router';
import { sessionAtom, useAtom, useDb } from '../state';
import { BrandMark, Popover, useAnchor, useLocalState, useNow } from './ui';

function sameRoute(a: Route, b: Route): boolean {
  if (a.page !== b.page) return false;
  if (a.page === 'project' && b.page === 'project') return a.id === b.id;
  return true;
}

interface NavItem {
  route: Route;
  label: string;
  icon: typeof House;
  count?: number;
  alert?: boolean;
  countLabel?: string;
}

/** The main pages with their counts, for the sidebar and the tab bar on phones. */
function useNavItems(): NavItem[] {
  const db = useDb();
  const { settings } = db;
  const today = todayKey();
  const visibleProjectIds = new Set(db.projects.filter((p) => p.status !== 'archived').map((p) => p.id));
  const plannedOpen = db.tasks.filter((t) => t.plannedFor === today && !isDone(settings, t)).length;
  const overdue = db.tasks.filter(
    (t) => t.dueDate && t.dueDate < today && !isDone(settings, t) && visibleProjectIds.has(t.projectId),
  ).length;
  return [
    { route: { page: 'home' }, label: 'Home', icon: House },
    { route: { page: 'today', date: null }, label: 'Today', icon: Sun, count: plannedOpen, countLabel: 'open tasks planned today' },
    { route: { page: 'work' }, label: 'My work', icon: ListTodo, count: overdue, alert: true, countLabel: 'overdue tasks' },
    { route: { page: 'projects' }, label: 'Projects', icon: FolderKanban },
  ];
}

function NavCount({ item }: { item: NavItem }) {
  if (!item.count) return null;
  return (
    <span className={`nav-count${item.alert ? ' alert' : ''}`} aria-label={`${item.count} ${item.countLabel}`}>
      {item.count}
    </span>
  );
}

export function Sidebar({ route, open }: { route: Route; open: boolean }) {
  const db = useDb();
  const session = useAtom(sessionAtom);
  const { settings } = db;
  const items = useNavItems();
  const projects = db.projects
    .filter((p) => p.status === 'active' || p.status === 'on_hold')
    .sort((a, b) => Number(b.favorite) - Number(a.favorite) || byOrder(a, b));

  return (
    <nav className={`sidebar${open ? ' open' : ''}`} aria-label="Main">
      <a className="brand" href="#/">
        <BrandMark />
        Daily
      </a>
      <ul className="nav">
        {items.map((item) => {
          const current = sameRoute(item.route, route);
          return (
            <li key={item.label}>
              <a href={hrefOf(item.route)} className={`nav-item${current ? ' active' : ''}`} aria-current={current ? 'page' : undefined}>
                <item.icon size={18} aria-hidden="true" />
                <span className="grow">{item.label}</span>
                <NavCount item={item} />
              </a>
            </li>
          );
        })}
      </ul>

      <div className="nav-heading">
        <span>Projects</span>
        <button type="button" className="icon-btn sm" onClick={openNewProject} aria-label="New project">
          <Plus size={16} />
        </button>
      </div>
      <ul className="nav nav-projects">
        {projects.map((p) => {
          const current = route.page === 'project' && route.id === p.id;
          return (
            <li key={p.id}>
              <a
                href={hrefOf({ page: 'project', id: p.id })}
                className={`nav-item${current ? ' active' : ''}`}
                style={toneOf(p.color)}
                aria-current={current ? 'page' : undefined}
              >
                <span className="nav-icon" aria-hidden="true">
                  {p.icon}
                </span>
                <span className="grow truncate">{p.name}</span>
                <span className="nav-pct num">{projectProgress(p, db.tasks, settings)}%</span>
              </a>
            </li>
          );
        })}
        {!projects.length && <li className="nav-empty">No active projects</li>}
      </ul>

      <div className="sidebar-foot">
        <a href="#/settings" className={`nav-item${route.page === 'settings' ? ' active' : ''}`}>
          <Settings size={18} aria-hidden="true" />
          <span>Settings</span>
        </a>
        {session?.authRequired && (
          <button type="button" className="nav-item" onClick={() => void logout()}>
            <LogOut size={18} aria-hidden="true" />
            <span>Sign out</span>
          </button>
        )}
      </div>
    </nav>
  );
}

export function TopBar({ onMenu }: { onMenu: () => void }) {
  return (
    <>
      <header className="topbar">
        <button type="button" className="icon-btn menu-btn" onClick={onMenu} aria-label="Open menu">
          <MenuIcon size={20} />
        </button>
        <GlobalSearch />
        <div className="topbar-right">
          <TimerWidget />
        </div>
      </header>
      <TabBar onMore={onMenu} />
    </>
  );
}

/** The main pages at the bottom of the screen on phones; "More" opens the sidebar with projects and settings. */
function TabBar({ onMore }: { onMore: () => void }) {
  const route = useRoute();
  const items = useNavItems().slice(0, 4);
  return (
    <nav className="tabbar" aria-label="Pages">
      {items.map((item) => {
        const current = sameRoute(item.route, route);
        const inside = item.route.page === 'projects' && route.page === 'project';
        return (
          <a
            key={item.label}
            href={hrefOf(item.route)}
            className={`tab${current || inside ? ' active' : ''}`}
            aria-current={current ? 'page' : undefined}
          >
            <item.icon size={22} aria-hidden="true" />
            <span>{item.label}</span>
            <NavCount item={item} />
          </a>
        );
      })}
      <button type="button" className={`tab tab-more${route.page === 'settings' ? ' active' : ''}`} onClick={onMore}>
        <Ellipsis size={22} aria-hidden="true" />
        <span>More</span>
      </button>
    </nav>
  );
}

type SearchResult = { kind: 'project' | 'task'; id: string; title: string; sub: string; icon: string };

function GlobalSearch() {
  const db = useDb();
  const [query, setQuery] = useState('');
  const [open, setOpen] = useState(false);
  const [index, setIndex] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        inputRef.current?.focus();
        inputRef.current?.select();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  const q = query.trim().toLowerCase();
  const results = useMemo<SearchResult[]>(() => {
    if (!q) return [];
    const projectById = new Map(db.projects.map((p) => [p.id, p]));
    const projects = db.projects
      .filter((p) => p.name.toLowerCase().includes(q))
      .slice(0, 5)
      .map((p) => ({ kind: 'project' as const, id: p.id, title: p.name, sub: 'Project', icon: p.icon }));
    const tasks = db.tasks
      .filter((t) => t.title.toLowerCase().includes(q) || t.tags.some((tag) => tag.toLowerCase().includes(q)))
      .slice(0, 8)
      .map((t) => {
        const project = projectById.get(t.projectId);
        return { kind: 'task' as const, id: t.id, title: t.title, sub: project?.name ?? '', icon: project?.icon ?? '' };
      });
    return [...projects, ...tasks];
  }, [db, q]);

  const choose = (r: SearchResult) => {
    setOpen(false);
    setQuery('');
    inputRef.current?.blur();
    if (r.kind === 'project') navigate({ page: 'project', id: r.id });
    else openTask(r.id);
  };

  const showResults = open && q !== '';
  return (
    <div className="search">
      <Search size={16} className="search-icon" aria-hidden="true" />
      <input
        ref={inputRef}
        type="search"
        value={query}
        placeholder="Search tasks and projects"
        aria-label="Search tasks and projects"
        role="combobox"
        aria-expanded={showResults}
        aria-controls="search-results"
        aria-activedescendant={showResults && results[index] ? `search-result-${index}` : undefined}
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
            setIndex((i) => Math.min(i + 1, results.length - 1));
          } else if (e.key === 'ArrowUp') {
            e.preventDefault();
            setIndex((i) => Math.max(i - 1, 0));
          } else if (e.key === 'Enter' && results[index]) {
            e.preventDefault();
            choose(results[index]);
          } else if (e.key === 'Escape') {
            e.stopPropagation();
            setQuery('');
            setOpen(false);
            inputRef.current?.blur();
          }
        }}
      />
      <kbd className="kbd" aria-hidden="true">
        Ctrl K
      </kbd>
      {showResults && (
        <ul id="search-results" className="search-results" role="listbox" aria-label="Search results">
          {results.length ? (
            results.map((r, i) => (
              <li
                key={`${r.kind}-${r.id}`}
                id={`search-result-${i}`}
                role="option"
                aria-selected={i === index}
                className={i === index ? 'active' : ''}
                onMouseDown={(e) => e.preventDefault()}
                onMouseEnter={() => setIndex(i)}
                onClick={() => choose(r)}
              >
                <span className="sr-icon" aria-hidden="true">
                  {r.kind === 'project' ? r.icon : <CircleDashed size={14} />}
                </span>
                <span className="sr-title truncate">{r.title}</span>
                <span className="sr-sub truncate">{r.sub}</span>
              </li>
            ))
          ) : (
            <li className="sr-empty">No matches</li>
          )}
        </ul>
      )}
    </div>
  );
}

function TimerWidget() {
  const db = useDb();
  const timer = db.timer;
  const now = useNow(1000, Boolean(timer));
  const pop = useAnchor();

  if (!timer) {
    return (
      <>
        <button
          type="button"
          className="btn timer-btn"
          onClick={pop.toggle}
          aria-expanded={Boolean(pop.anchor)}
          aria-label="Start timer"
        >
          <Play size={15} aria-hidden="true" />
          <span className="wide-only">Start timer</span>
        </button>
        <Popover anchor={pop.anchor} onClose={pop.close} align="end" className="timer-pop" label="Start a timer">
          <TimerForm onStarted={pop.close} />
        </Popover>
      </>
    );
  }

  const project = db.projects.find((p) => p.id === timer.projectId);
  const stop = () => {
    const activity = stopTimer();
    if (!activity) return;
    const near = Math.abs(diffDays(activity.date, todayKey())) <= 1;
    toast(`Logged ${formatMinutes(activity.minutes)} ${near ? formatRelativeInline(activity.date) : `on ${formatDate(activity.date)}`}.`);
  };
  const discard = async () => {
    const ok = await confirmDialog({ title: 'Discard this timer?', message: 'The time will not be logged.', confirmLabel: 'Discard', danger: true });
    if (ok) discardTimer();
  };
  return (
    <div className="timer-running" role="group" aria-label="Running timer">
      <span className="pulse" aria-hidden="true" />
      <span className="timer-clock num">{formatClock(now - new Date(timer.startedAt).getTime())}</span>
      <span className="timer-title truncate" title={timer.title}>
        {timer.title || 'Untitled'}
        {project ? <span className="muted"> · {project.name}</span> : null}
      </span>
      <button type="button" className="btn sm primary" onClick={stop}>
        <Square size={12} aria-hidden="true" /> Stop
      </button>
      <button type="button" className="icon-btn sm" aria-label="Discard timer" onClick={() => void discard()}>
        <X size={15} />
      </button>
    </div>
  );
}

function TimerForm({ onStarted }: { onStarted: () => void }) {
  const db = useDb();
  const [title, setTitle] = useState('');
  const [savedProjectId, setSavedProjectId] = useLocalState('daily.timer.project', '');
  const [taskId, setTaskId] = useState('');
  const projects = db.projects.filter((p) => p.status === 'active' || p.status === 'on_hold').sort(byOrder);
  const projectId = projects.some((p) => p.id === savedProjectId) ? savedProjectId : '';
  const tasks = projectId ? db.tasks.filter((t) => t.projectId === projectId && !isDone(db.settings, t)).sort(byOrder) : [];

  return (
    <form
      className="form compact"
      onSubmit={(e) => {
        e.preventDefault();
        const task = db.tasks.find((t) => t.id === taskId);
        startTimer({ title: title.trim() || task?.title || '', projectId: projectId || null, taskId: task?.id ?? null });
        onStarted();
      }}
    >
      <label className="field">
        <span>What are you working on?</span>
        <input className="input" autoFocus value={title} onChange={(e) => setTitle(e.target.value)} placeholder="e.g. Answering email" />
      </label>
      <label className="field">
        <span>Project</span>
        <select
          className="select"
          value={projectId}
          onChange={(e) => {
            setSavedProjectId(e.target.value);
            setTaskId('');
          }}
        >
          <option value="">No project</option>
          {projects.map((p) => (
            <option key={p.id} value={p.id}>
              {p.icon} {p.name}
            </option>
          ))}
        </select>
      </label>
      <label className="field">
        <span>Task</span>
        <select className="select" value={taskId} disabled={!projectId} onChange={(e) => setTaskId(e.target.value)}>
          <option value="">No task</option>
          {tasks.map((t) => (
            <option key={t.id} value={t.id}>
              {t.title}
            </option>
          ))}
        </select>
      </label>
      <button type="submit" className="btn primary">
        <Play size={15} aria-hidden="true" /> Start
      </button>
    </form>
  );
}
