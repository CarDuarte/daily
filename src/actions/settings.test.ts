// Saving settings and renaming tags: what is stored, and what follows.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { matcher, readFilter } from '../lib/filter';
import { buildSeed } from '../lib/logic';
import { applyChanges } from '../lib/wire';
import type { Changes, SessionInfo, Settings } from '../types';

const saved: Changes[] = [];
/** What others did that this browser hears of when it asks. */
let news = async () => {};
vi.mock('../sync/sync', async () => {
  const { dbAtom } = await import('../state');
  return {
    lastRefresh: () => 0,
    sync: () => news(),
    save: (changes: Changes) => {
      saved.push(changes);
      dbAtom.set(applyChanges(dbAtom.get()!, changes));
    },
  };
});

const { addPersonFor, renameTag, saveSettings } = await import('./settings');
const { undo } = await import('./store');
const { confirmAtom, dbAtom, sessionAtom } = await import('../state');

const session: SessionInfo = { accounts: true, user: { id: 'me', name: 'Ana', login: 'ana@example.com', role: 'admin' }, setup: null, configError: null, maxFileBytes: null };
const db = () => dbAtom.get()!;

beforeEach(() => {
  sessionAtom.set(session);
  dbAtom.set(buildSeed('2026-11-03'));
  confirmAtom.set(null);
  saved.length = 0;
  news = async () => {};
});

describe('saving the Settings page', () => {
  it('doesn’t undo what happened since it was opened', async () => {
    const opened = db().settings;
    const edited: Settings = { ...opened, statuses: opened.statuses.map((s, i) => (i ? s : { ...s, name: 'Renamed' })) };
    addPersonFor({ id: 'acc-dana', name: 'Dana' });
    expect(await saveSettings(opened, edited)).toBe(db().settings);
    expect(db().settings.statuses[0].name).toBe('Renamed');
    expect(db().settings.people.map((p) => p.name)).toContain('Dana');
    expect(saved.at(-1)!.put.map((p) => Object.keys(p.d))).toEqual([['id', 'statuses']]);
  });

  it('nor what others did that this browser hadn’t heard of, unless the server doesn’t answer', async () => {
    vi.useFakeTimers();
    addPersonFor({ id: 'acc-ben', name: 'Ben' });
    const rename = (from: Settings): Settings => ({ ...from, people: from.people.map((p) => ({ ...p, name: 'Benjamin' })) });
    const names = () => db().settings.people.map((p) => p.name);
    news = async () => void dbAtom.set({ ...db(), settings: { ...db().settings, people: [...db().settings.people, { id: 'dana', name: 'Dana', color: 'red' }] } });
    await saveSettings(db().settings, rename(db().settings));
    expect(names()).toEqual(['Benjamin', 'Dana']);
    news = () => new Promise(() => {});
    const waiting = saveSettings(db().settings, { ...db().settings, people: db().settings.people.slice(0, 1) });
    await vi.advanceTimersByTimeAsync(3000);
    await waiting;
    expect(names()).toEqual(['Benjamin']);
    vi.useRealTimers();
  });

  it('asks before a label in use goes, once, and saves nothing when the answer is no', async () => {
    const [first] = db().tasks;
    const { statuses } = db().settings;
    const stuck = statuses.find((s) => s.name === 'Stuck')!;
    dbAtom.set({ ...db(), tasks: [{ ...first, statusId: statuses[0].id, subtasks: [{ id: 's', title: 'S', done: false, statusId: stuck.id, dueDate: null }] }] });
    const without: Settings = { ...db().settings, statuses: statuses.filter((s) => s !== stuck) };
    const answer = async (ok: boolean) => {
      const saving = saveSettings(db().settings, without);
      await vi.waitUntil(() => confirmAtom.get());
      const { message, resolve } = confirmAtom.get()!;
      confirmAtom.set(null);
      resolve(ok);
      return { message, result: await saving };
    };
    expect(await answer(false)).toMatchObject({ message: expect.stringMatching(/^1 subtask uses a status/), result: null });
    expect([saved, db().settings.statuses]).toEqual([[], statuses]);
    expect((await answer(true)).result?.statuses).toHaveLength(3);
    // The subtask still says "Stuck", so undo can bring it back. That is no reason to ask again.
    await saveSettings(db().settings, { ...db().settings, dailyGoalMinutes: 60 });
    expect([confirmAtom.get(), db().settings.dailyGoalMinutes]).toEqual([null, 60]);
  });
});

describe('renaming a tag', () => {
  it('goes for saved views too, so they still show the same tasks', () => {
    const [first, second] = db().tasks;
    const views = [
      { id: 'v1', name: 'Network', query: 'tag=network&group=due' },
      { id: 'v2', name: 'Both', query: 'tag=network&tag=net' },
      { id: 'v3', name: 'Other', query: 'q=network' },
    ];
    dbAtom.set({ ...db(), settings: { ...db().settings, views }, tasks: [{ ...first, tags: ['network'] }, { ...second, tags: ['net'] }] });
    const shown = (query: string) => db().tasks.filter(matcher(readFilter(query), db())).length;
    renameTag('network', 'net');
    const [v1, v2, v3] = db().settings.views;
    expect([v1.query, shown(v1.query)]).toEqual(['group=due&tag=net', 2]);
    expect(v2.query).toBe('tag=net');
    expect(v3).toEqual(views[2]);
    undo();
    expect(db().settings.views).toEqual(views);
    expect(db().tasks[0].tags).toEqual(['network']);
  });
});
