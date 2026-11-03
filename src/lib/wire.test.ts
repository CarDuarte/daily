import { describe, expect, it } from 'vitest';
import type { DB } from '../types';
import { buildSeed } from './logic';
import { applyChanges, everything, fromServer, toCollections } from './wire';

describe('wire format', () => {
  it('round-trips the whole database through the server records', () => {
    const db: DB = {
      ...buildSeed('2026-11-03'),
      routineChecks: { '2026-11-03': ['seed-r1'] },
      dayNotes: { '2026-11-03': 'A good day' },
      timer: { title: 'Writing', projectId: 'seed-tour', taskId: null, startedAt: '2026-11-03T09:00:00.000Z' },
    };
    expect(fromServer(toCollections(db) as never)).toEqual(db);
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
