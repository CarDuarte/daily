import { useEffect, useState, type ReactNode } from 'react';
import { boot, refreshIfStale } from './actions';
import { ActivityDialogHost, ConfirmHost, ProjectDialogHost, Toasts } from './components/Dialogs';
import { Sidebar, TopBar } from './components/Shell';
import { TaskDrawer } from './components/TaskDrawer';
import { BoardPage } from './pages/Board';
import { HomePage } from './pages/Home';
import { LoginPage } from './pages/Login';
import { MyWorkPage } from './pages/MyWork';
import { ProjectsPage } from './pages/Projects';
import { SettingsPage } from './pages/Settings';
import { TodayPage } from './pages/Today';
import { useRoute } from './router';
import { bootErrorAtom, dbAtom, sessionAtom, useAtom } from './state';

export function App() {
  const session = useAtom(sessionAtom);
  const db = useAtom(dbAtom);
  const bootError = useAtom(bootErrorAtom);

  useEffect(() => {
    void boot();
  }, []);

  // Coming back to the tab picks up changes made on another device.
  useEffect(() => {
    const onFocus = () => refreshIfStale();
    const onVisible = () => {
      if (document.visibilityState === 'visible') refreshIfStale();
    };
    window.addEventListener('focus', onFocus);
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      window.removeEventListener('focus', onFocus);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, []);

  if (bootError) return <Notice title="Daily couldn’t load" message={bootError} retry />;
  if (!session) return <Loading />;
  if (session.configError) return <Notice title="Setup needed" message={session.configError} />;
  if (!session.authenticated) return <LoginPage />;
  if (!db) return <Loading />;
  return <Shell />;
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

function Shell() {
  const route = useRoute();
  const [navOpen, setNavOpen] = useState(false);

  useEffect(() => {
    setNavOpen(false);
    document.getElementById('main')?.scrollTo(0, 0);
  }, [route]);

  let page: ReactNode;
  switch (route.page) {
    case 'home':
      page = <HomePage />;
      break;
    case 'today':
      page = <TodayPage key={route.date ?? 'today'} date={route.date} />;
      break;
    case 'work':
      page = <MyWorkPage />;
      break;
    case 'projects':
      page = <ProjectsPage />;
      break;
    case 'project':
      page = <BoardPage key={route.id} projectId={route.id} />;
      break;
    case 'settings':
      page = <SettingsPage />;
      break;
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
      <ConfirmHost />
      <Toasts />
    </div>
  );
}
