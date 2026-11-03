// Runs the Postgres storage against PGlite, a real Postgres compiled to WebAssembly, so the
// SQL used on Vercel is tested without a database server.
import { PGlite } from '@electric-sql/pglite';
import { describe, expect, it } from 'vitest';
import { createPostgresStore } from './postgres.js';

function pglite() {
  const pg = new PGlite();
  return {
    query: async (text, params) => (await pg.query(text, params)).rows,
    transaction: (statements) =>
      pg.transaction(async (tx) => {
        for (const [text, params] of statements) await tx.query(text, params);
      }),
  };
}

describe('Postgres storage', () => {
  it('creates its table, upserts, deletes and lists records', async () => {
    const store = createPostgresStore(pglite());
    await store.apply({
      put: [
        { c: 'tasks', d: { id: 'a', title: 'One' } },
        { c: 'tasks', d: { id: 'b', title: 'Two' } },
        { c: 'projects', d: { id: 'a', name: 'Same id, other collection' } },
      ],
      del: [],
    });
    await store.apply({ put: [{ c: 'tasks', d: { id: 'a', title: 'One, renamed' } }], del: [{ c: 'tasks', id: 'b' }] });

    const all = await store.all();
    expect(all.tasks).toEqual([{ id: 'a', title: 'One, renamed' }]);
    expect(all.projects).toEqual([{ id: 'a', name: 'Same id, other collection' }]);
    expect(all.meta).toEqual([]);
  });

  it('replaces everything at once', async () => {
    const store = createPostgresStore(pglite());
    await store.apply({ put: [{ c: 'tasks', d: { id: 'old' } }], del: [] });
    await store.replace({ projects: [{ id: 'p1', name: 'Imported' }], tasks: [] });
    const all = await store.all();
    expect(all.tasks).toEqual([]);
    expect(all.projects).toEqual([{ id: 'p1', name: 'Imported' }]);
  });

  it('applies a batch completely or not at all', async () => {
    const store = createPostgresStore(pglite());
    await store.apply({ put: [{ c: 'tasks', d: { id: 'keep' } }], del: [] });
    // A record without an id violates the table's NOT NULL key, so the delete must roll back too.
    await expect(store.apply({ del: [{ c: 'tasks', id: 'keep' }], put: [{ c: 'tasks', d: { title: 'no id' } }] })).rejects.toThrow();
    expect((await store.all()).tasks).toEqual([{ id: 'keep' }]);
  });
});
