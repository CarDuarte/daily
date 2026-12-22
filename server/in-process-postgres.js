// A Postgres that runs inside Node (PGlite), for the tests and for "npm run demo:team".
import { PGlite } from '@electric-sql/pglite';

/** Starting it takes most of the time, so tests share one and call empty() to start over. */
export function createInProcessPostgres() {
  let pg;
  const db = {
    query: async (text, params = []) => (await pg.query(text, params)).rows,
    transaction: (statements) =>
      pg.transaction(async (tx) => {
        const results = [];
        for (const [text, params] of statements) results.push((await tx.query(text, params)).rows);
        return results;
      }),
  };
  return {
    ...db,
    async empty() {
      pg ??= new PGlite();
      const { rows } = await pg.query("select tablename from pg_tables where schemaname = 'public'");
      if (rows.length) await pg.exec(`truncate ${rows.map((r) => r.tablename).join(', ')} cascade`);
      return db;
    },
    close: async () => pg?.close(),
  };
}
