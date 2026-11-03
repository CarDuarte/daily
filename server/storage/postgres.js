import { emptyCollections } from './records.js';

const TABLE = 'daily_records';

const CREATE_SQL = `create table if not exists ${TABLE} (
  collection text not null,
  id text not null,
  data jsonb not null,
  updated_at timestamptz not null default now(),
  primary key (collection, id)
)`;

// Both statements take one jsonb parameter, so a batch of any size is a single round trip.
const UPSERT_SQL = `insert into ${TABLE} (collection, id, data)
select r->>'c', r->'d'->>'id', r->'d' from jsonb_array_elements($1::jsonb) as r
on conflict (collection, id) do update set data = excluded.data, updated_at = now()`;

const DELETE_SQL = `delete from ${TABLE} as t
using jsonb_array_elements($1::jsonb) as r
where t.collection = r->>'c' and t.id = r->>'id'`;

/**
 * Postgres storage. `db` runs SQL: { query(text, params) -> rows, transaction([[text, params]]) }.
 * See neon.js for the driver used on Vercel; tests use an in-process Postgres.
 */
export function createPostgresStore(db) {
  let ready;
  const init = () => {
    ready ??= db.query(CREATE_SQL, []).catch((err) => {
      ready = undefined;
      throw err;
    });
    return ready;
  };

  return {
    kind: 'postgres',
    location: `Postgres table "${TABLE}"`,
    async all() {
      await init();
      const out = emptyCollections();
      const rows = await db.query(`select collection, data from ${TABLE}`, []);
      for (const row of rows) out[row.collection]?.push(row.data);
      return out;
    },
    async apply({ put, del }) {
      await init();
      const statements = [];
      if (del.length) statements.push([DELETE_SQL, [JSON.stringify(del)]]);
      if (put.length) statements.push([UPSERT_SQL, [JSON.stringify(put)]]);
      if (statements.length) await db.transaction(statements);
    },
    async replace(collections) {
      await init();
      const put = Object.entries(collections).flatMap(([c, list]) => list.map((d) => ({ c, d })));
      const statements = [[`delete from ${TABLE}`, []]];
      if (put.length) statements.push([UPSERT_SQL, [JSON.stringify(put)]]);
      await db.transaction(statements);
    },
  };
}
