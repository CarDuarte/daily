import { Component, useEffect, useState, type ReactNode } from 'react';
import { boot } from './actions';
import { ActivityDialogHost, ConfirmHost, ProjectDialogHost, Toasts } from './components/Dialogs';
import { AutomationsHost } from './components/Automations';
import { useFileGuards } from './components/Files';
import { QuickAddHost } from './components/QuickAdd';
import { Sidebar, TopBar } from './components/Shell';
import { ShortcutsHost, useShortcuts } from './components/Shortcuts';
import { TaskDrawer } from './components/TaskDrawer';
import { leaveTask } from './components/ui';
import { BoardPage } from './pages/Board';
import { HomePage } from './pages/Home';
import { LoginPage, SetupPage, WelcomePage } from './pages/Login';
import { MyWorkPage } from './pages/MyWork';
import { ProjectsPage } from './pages/Projects';
import { ReportPage } from './pages/Report';
import { ReviewPage } from './pages/Review';
import { SettingsPage } from './pages/Settings';
import { TodayPage } from './pages/Today';
import { followHistory, type Route, useRoute } from './router';
import { bootErrorAtom, dbAtom, sessionAtom, useAtom, useDb } from './state';
import { handleLaunch } from './sync/launch';

export function App() {
  const session = useAtom(sessionAtom);
  const db = useAtom(dbAtom);
  const bootError = useAtom(bootErrorAtom);
  const route = useRoute();

  useEffect(() => {
    void boot();
  }, []);

  if (bootError) return <Notice title="Daily couldn’t load" message={bootError} retry />;
  if (!session) return <Loading />;
  if (session.configError) return <Notice title="Setup needed" message={session.configError} />;
  if (route.page === 'welcome') return <WelcomePage key={route.token} token={route.token} />;
  if (session.setup) return <SetupPage codeNeeded={session.setup.codeNeeded} />;
  if (!session.user) return <LoginPage />;
  if (!db) return <Loading />;
  return (
    <Fallback>
      <Shell key={session.user.id} />
    </Fallback>
  );
}

/** Shown instead of a blank page when something in the app fails. */
class Fallback extends Component<{ children: ReactNode }, { error: Error | null }> {
  state: { error: Error | null } = { error: null };

  static getDerivedStateFromError(error: Error) {
    return { error };
  }

  render() {
    if (!this.state.error) return this.props.children;
    return (
      <div className="center-screen">
        <div className="notice-card" role="alert">
          <h1>Something went wrong</h1>
          <p>Your data is safe: changes are saved as you make them. If this keeps happening, this is what failed: {this.state.error.message}</p>
          <a className="btn primary" href="#/" onClick={() => setTimeout(() => window.location.reload())}>
            Reload Daily
          </a>
        </div>
      </div>
    );
  }
}

function Loading() {
  return (
    <div className="center-screen" aria-busy="true">
      <span className="spinner" role="status" aria-label="Loading" />
    </div>
  );
}

function Notice({ title, message, retry = false }: { title: string; message: string; retry?: boolean }) {
  return (
    <div className="center-screen">
      <div className="notice-card" role="alert">
        <h1>{title}</h1>
        <p>{message}</p>
        {retry && (
          <button type="button" className="btn primary" onClick={() => void boot()}>
            Try again
          </button>
        )}
      </div>
    </div>
  );
}

const TITLES: Record<Route['page'], string> = {
  home: 'Home',
  today: 'Today',
  work: 'My work',
  review: 'Review',
  projects: 'Projects',
  project: 'Project',
  report: 'Report',
  settings: 'Settings',
  welcome: 'Welcome',
};

/** Names the browser tab after the page, or after what the timer is running for. */
function useTitle(route: Route) {
  const { projects, timer } = useDb();
  const page = route.page === 'project' ? projects.find((p) => p.id === route.id)?.name ?? TITLES.project : TITLES[route.page];
  const title = timer ? `⏱ ${timer.title || 'Timer running'}` : page;
  useEffect(() => {
    document.title = `${title} · Daily`;
    return () => {
      document.title = 'Daily';
    };
  }, [title]);
}

function Shell() {
  const route = useRoute();
  const [navOpen, setNavOpen] = useState(false);
  useTitle(route);
  useShortcuts();
  useFileGuards();
  useEffect(() => followHistory(leaveTask), []);
  useEffect(handleLaunch, []);

  useEffect(() => {
    setNavOpen(false);
    document.getElementById('main')?.scrollTo(0, 0);
  }, [route]);

  let page: ReactNode;
  switch (route.page) {
    case 'today':
      page = <TodayPage key={route.date ?? 'today'} date={route.date} />;
      break;
    case 'work':
      page = <MyWorkPage />;
      break;
    case 'review':
      page = <ReviewPage />;
      break;
    case 'projects':
      page = <ProjectsPage />;
      break;
    case 'project':
      page = <BoardPage key={route.id} projectId={route.id} />;
      break;
    case 'report':
      page = <ReportPage />;
      break;
    case 'settings':
      page = <SettingsPage />;
      break;
    default:
      page = <HomePage />;
  }

  return (
    <div className="app">
      <button type="button" className="skip-link" onClick={() => document.getElementById('main')?.focus()}>
        Skip to content
      </button>
      <Sidebar route={route} open={navOpen} />
      {navOpen && <div className="scrim" onClick={() => setNavOpen(false)} aria-hidden="true" />}
      <div className="main">
        <TopBar onMenu={() => setNavOpen((open) => !open)} />
        <main id="main" className="content" tabIndex={-1}>
          {page}
        </main>
      </div>
      <TaskDrawer />
      <ProjectDialogHost />
      <ActivityDialogHost />
      <QuickAddHost />
      <AutomationsHost />
      <ShortcutsHost />
      <ConfirmHost />
      <Toasts />
    </div>
  );
}
