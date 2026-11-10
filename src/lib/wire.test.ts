import { describe, expect, it } from 'vitest';
import type { DB } from '../types';
import { buildSeed, defaultSettings } from './logic';
import { applyChanges, everything, fromServer, normalizeSettings, toCollections } from './wire';

describe('wire format', () => {
  it('round-trips the whole database through the server records', () => {
    const seed = buildSeed('2026-11-03');
    const db: DB = {
      ...seed,
      settings: { ...seed.settings, people: [{ id: 'carlos', name: 'Carlos', color: 'blue' }] },
      tasks: seed.tasks.map((t, i) => (i === 0 ? { ...t, ownerId: 'carlos' } : t)),
      routineChecks: { '2026-11-03': ['seed-r1'] },
      dayNotes: { '2026-11-03': 'A good day' },
      timer: { title: 'Writing', projectId: 'seed-tour', taskId: null, startedAt: '2026-11-03T09:00:00.000Z' },
    };
    expect(fromServer(toCollections(db) as never)).toEqual(db);
  });

  it('loads settings stored before people existed, and tasks without an owner', () => {
    const db = fromServer({
      meta: [{ id: 'settings', statuses: defaultSettings().statuses, priorities: [], weekStartsOn: 1, dailyGoalMinutes: 60 }],
      tasks: [{ id: 't1', projectId: 'p', groupId: 'g', title: 'Old task', statusId: 'todo', priorityId: null }],
    });
    expect(db?.settings.people).toEqual([]);
    expect(db?.tasks[0].ownerId).toBeNull();
  });

  it('keeps stored people, dropping malformed ones', () => {
    const settings = normalizeSettings({
      people: [{ id: 'jorge', name: 'Jorge', color: 'orange' }, { id: 'x' }, { id: 'luis', name: 'Luis' }],
    });
    expect(settings.people).toEqual([
      { id: 'jorge', name: 'Jorge', color: 'orange' },
      { id: 'luis', name: 'Luis', color: 'gray' },
    ]);
  });

  it('reports a first run when there are no settings yet', () => {
    expect(fromServer({})).toBeNull();
  });

  it('stores every seed record on first run', () => {
    const changes = everything(buildSeed('2026-11-03'));
    expect(changes.put.filter((p) => p.c === 'tasks')).toHaveLength(8);
    expect(changes.put.filter((p) => p.c === 'meta').map((p) => p.d.id)).toEqual(['settings', 'timer']);
  });

  it('applies a batch the same way the server stores it', () => {
    const seed = buildSeed('2026-11-03');
    const renamed = { ...seed.tasks[0], title: 'Renamed' };
    const note = { id: '2026-11-03', text: 'hi' };
    const next = applyChanges(seed, {
      put: [
        { c: 'tasks', d: renamed },
        { c: 'dayNotes', d: note },
      ],
      del: [{ c: 'tasks', id: seed.tasks[1].id }],
    });
    expect(next.tasks).toHaveLength(seed.tasks.length - 1);
    expect(next.tasks.find((t) => t.id === renamed.id)?.title).toBe('Renamed');
    expect(next.tasks.some((t) => t.id === seed.tasks[1].id)).toBe(false);
    expect(next.dayNotes['2026-11-03']).toBe('hi');
    expect(seed.tasks[0].title).not.toBe('Renamed');
  });
});
