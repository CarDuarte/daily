// Saving settings and renaming tags: what is stored, and what follows.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { matcher, readFilter } from '../lib/filter';
import { buildSeed } from '../lib/logic';
import { applyChanges } from '../lib/wire';
import type { Changes, SessionInfo, Settings } from '../types';

const saved: Changes[] = [];
vi.mock('../sync/sync', async () => {
  const { dbAtom } = await import('../state');
  return {
    lastRefresh: () => 0,
    save: (changes: Changes) => {
      saved.push(changes);
      dbAtom.set(applyChanges(dbAtom.get()!, changes));
    },
  };
});

const { addPersonFor, renameTag, saveSettings } = await import('./settings');
const { undo } = await import('./store');
const { dbAtom, sessionAtom } = await import('../state');

const session: SessionInfo = { accounts: true, user: { id: 'me', name: 'Ana', login: 'ana@example.com', role: 'admin' }, setup: null, configError: null, maxFileBytes: null };
const db = () => dbAtom.get()!;

beforeEach(() => {
  sessionAtom.set(session);
  dbAtom.set(buildSeed('2026-11-03'));
  saved.length = 0;
});

describe('saving the Settings page', () => {
  it('doesn’t undo what happened since it was opened', () => {
    const opened = db().settings;
    const edited: Settings = { ...opened, statuses: opened.statuses.map((s, i) => (i ? s : { ...s, name: 'Renamed' })) };
    addPersonFor({ id: 'acc-dana', name: 'Dana' });
    saveSettings(opened, edited);
    expect(db().settings.statuses[0].name).toBe('Renamed');
    expect(db().settings.people.map((p) => p.name)).toContain('Dana');
    expect(saved.at(-1)!.put.map((p) => Object.keys(p.d))).toEqual([['id', 'statuses']]);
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
