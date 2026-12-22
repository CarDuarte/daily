// Postgres storage, used on Vercel. Records live in spaces: 'team' holds what everyone shares,
// and each person has a space for what is only theirs. A project can list the people who may see
// it (data.members); every statement below leaves out the projects hidden from the person asking,
// so what they can't see they can't change either.

import { createPostgresAccounts } from './postgres-accounts.js';
import { emptyCollections, HttpError, isShared, OWNER, projectOf, stamp, TEAM } from './records.js';

const KEEP_DAILY_BACKUPS = 14;
const KEEP_OTHER_BACKUPS = 20;

const SCHEMA = [
  `create table if not exists daily_accounts (
    id text primary key,
    login text not null unique,
    name text not null,
    role text not null check (role in ('admin', 'member')),
    password text,
    link text unique,
    link_expires timestamptz,
    disabled boolean not null default false,
    created_at timestamptz not null default now(),
    seen_at timestamptz
  )`,
  `create table if not exists daily_sessions (
    id text primary key,
    user_id text not null references daily_accounts (id) on delete cascade,
    expires timestamptz not null
  )`,
  `create table if not exists daily_push (
    endpoint text primary key,
    user_id text not null references daily_accounts (id) on delete cascade
  )`,
  // Each write counts its space's version up, and its records remember that number. So a browser
  // can ask for just what changed since the version it has. A new epoch means "load everything".
  `create table if not exists daily_spaces (
    space text primary key,
    version bigint not null,
    epoch int not null default 0,
    horizon bigint not null default 0
  )`,
  // Deleted records stay for a while without data, to tell other browsers they are gone.
  `create table if not exists daily_data (
    space text not null,
    collection text not null,
    id text not null,
    project_id text,
    version bigint not null,
    data jsonb,
    updated_at timestamptz not null default now(),
    primary key (space, collection, id)
  )`,
  'create index if not exists daily_data_project on daily_data (project_id)',
  `create table if not exists daily_backups (
    user_id text not null,
    id text not null,
    kind text not null,
    saved_at timestamptz not null default now(),
    counts jsonb not null,
    data jsonb not null,
    primary key (user_id, id)
  )`,
  `create table if not exists daily_logins (
    slot bigint not null,
    source text not null,
    attempts int not null,
    primary key (slot, source)
  )`,
  'create table if not exists daily_config (name text primary key, value jsonb not null)',
];

// In every statement about someone's view of the data, $1 is their id.

const HIDDEN = `select id from daily_data where space = '${TEAM}' and collection = 'projects'
  and jsonb_typeof(data->'members') = 'array' and not (data->'members' ? $1::text)`;

/** Rows of table alias `t` that belong to this person or are shared with them. */
const visible = (t) => `(${t}.space = $1::text or (${t}.space = '${TEAM}' and (${t}.project_id is null or ${t}.project_id not in (${HIDDEN}))))`;

// First in every write: the row locks make people who save at the same moment take turns.
// $2 is sorted, so two writes always lock in the same order.
const BUMP_SQL = `insert into daily_spaces (space, version)
select s, 1 from jsonb_array_elements_text($2::jsonb) as s
where s in ('${TEAM}', $1::text) or exists (select 1 from daily_accounts where id = s)
on conflict (space) do update set version = daily_spaces.version + 1`;

const NEW_EPOCH_SQL = `update daily_spaces set epoch = epoch + 1 where space = '${TEAM}'`;

// Sharing a project shows people records older than their version, and unsharing takes some away.
const EPOCH_IF_SHARING_CHANGED_SQL = `${NEW_EPOCH_SQL} and exists (
  select 1 from jsonb_array_elements($1::jsonb) as r
  join daily_data as d on d.space = '${TEAM}' and d.collection = 'projects' and d.id = r->'d'->>'id' and d.data is not null
  where nullif(d.data->'members', 'null') is distinct from nullif(r->'d'->'members', 'null')
) returning epoch`;

const VERSIONS_SQL = `select
  coalesce(max(epoch) filter (where space = '${TEAM}'), 0)::int as epoch,
  coalesce(max(version) filter (where space = '${TEAM}'), 0)::text as team,
  coalesce(max(version) filter (where space = $1::text), 0)::text as mine
from daily_spaces where space in ('${TEAM}', $1::text)`;

// One statement, so the versions always belong to the records they come with. $2 to $4 are the
// epoch and versions the browser has; when those can't be continued from, it gets everything.
const STATE_SQL = `with now as (
  select coalesce(max(epoch) filter (where space = '${TEAM}'), 0) as epoch,
    coalesce(max(version) filter (where space = '${TEAM}'), 0) as team,
    coalesce(max(version) filter (where space = $1::text), 0) as mine,
    coalesce(max(horizon) filter (where space = '${TEAM}'), 0) as team_horizon,
    coalesce(max(horizon) filter (where space = $1::text), 0) as my_horizon
  from daily_spaces where space in ('${TEAM}', $1::text)
), answer as (
  select *, epoch = $2::int and $3::bigint between team_horizon and team and $4::bigint between my_horizon and mine as partial from now
)
select epoch::int as epoch, team::text as team, mine::text as mine, partial,
  (select coalesce(json_agg(json_build_array(d.collection, d.id, d.data)), '[]'::json)
   from daily_data as d
   where ${visible('d')} and case
     when partial then d.version > case when d.space = '${TEAM}' then $3::bigint else $4::bigint end
     else d.data is not null end
  ) as records
from answer`;

// $2 is a list of { s: space, c: collection, p: project, d: record }. A record can't be put into a
// project that is hidden or deleted, nor replace one that is in a hidden project.
const UPSERT_SQL = `insert into daily_data (space, collection, id, project_id, version, data)
select r->>'s', r->>'c', r->'d'->>'id', r->>'p', s.version, r->'d'
from jsonb_array_elements($2::jsonb) as r join daily_spaces as s on s.space = r->>'s'
where r->>'p' is null or (r->>'p' not in (${HIDDEN}) and (r->>'c' = 'projects' or not exists (
  select 1 from daily_data as p where p.space = '${TEAM}' and p.collection = 'projects' and p.id = r->>'p' and p.data is null
)))
on conflict (space, collection, id) do update
set data = excluded.data, project_id = excluded.project_id, version = excluded.version, updated_at = now()
where daily_data.project_id is null or daily_data.project_id not in (${HIDDEN})`;

// $2 is a list of { s: space, c: collection, id }.
const DELETE_SQL = `update daily_data as t set data = null, version = s.version, updated_at = now()
from jsonb_array_elements($2::jsonb) as r join daily_spaces as s on s.space = r->>'s'
where t.space = r->>'s' and t.collection = r->>'c' and t.id = r->>'id' and t.data is not null and ${visible('t')}`;

// Whatever is still in a deleted project goes with it, also what the person deleting didn't know of.
const DELETE_CONTENTS_SQL = `update daily_data as t set data = null, version = s.version, updated_at = now()
from daily_spaces as s
where s.space = '${TEAM}' and t.space = '${TEAM}' and t.data is not null and t.collection <> 'projects'
  and t.project_id in (select value from jsonb_array_elements_text($1::jsonb))
  and exists (select 1 from daily_data as p where p.space = '${TEAM}' and p.collection = 'projects' and p.id = t.project_id and p.data is null)`;

// $2 is a list of { to, d }. Nobody hears about a project they can't see.
const NOTIFY_SQL = `insert into daily_data (space, collection, id, version, data)
select a.id, 'inbox', n->'d'->>'id', s.version, (n->'d') || jsonb_build_object('from', $1::text, 'read', false)
from jsonb_array_elements($2::jsonb) as n
join daily_accounts as a on a.id = n->>'to'
join daily_spaces as s on s.space = a.id
where not exists (
  select 1 from daily_data as p where p.space = '${TEAM}' and p.collection = 'projects' and p.id = n->'d'->>'projectId'
    and jsonb_typeof(p.data->'members') = 'array' and not (p.data->'members' ? a.id)
)
on conflict (space, collection, id) do nothing
returning space`;

const CLEAR_SQL = `delete from daily_data as t where t.collection <> 'inbox' and ${visible('t')}`;

// Copies the records inside the database, so nothing has to travel to the app and back.
const BACKUP_SQL = `with mine as (
  select t.collection, t.data from daily_data as t where t.data is not null and t.collection <> 'inbox' and ${visible('t')}
)
insert into daily_backups (user_id, id, kind, counts, data)
select $1::text, $2::text, $3::text,
  (select jsonb_object_agg(collection, n) from (select collection, count(*) as n from mine group by collection) as c),
  (select jsonb_object_agg(collection, list) from (select collection, jsonb_agg(data) as list from mine group by collection) as l)
where not exists (select 1 from daily_backups where user_id = $1::text and id = $2::text) and exists (select 1 from mine)
on conflict (user_id, id) do nothing`;

const pruneSql = (condition, keep) => `delete from daily_backups where user_id = $1::text and ${condition} and id not in (
  select id from daily_backups where user_id = $1::text and ${condition} order by saved_at desc, id desc limit ${keep}
)`;

const COUNT_LOGIN_SQL = `insert into daily_logins (slot, source, attempts) values ($1::bigint, $2::text, 1), ($1::bigint, '*', 1)
on conflict (slot, source) do update set attempts = daily_logins.attempts + 1
returning source, attempts`;

const TIDY_SQL = `with gone as (
  delete from daily_data where (data is null or collection = 'inbox') and updated_at < now() - interval '60 days' returning space, version
)
update daily_spaces as s set horizon = greatest(s.horizon, g.version)
from (select space, max(version) as version from gone group by space) as g where g.space = s.space`;

/**
 * `db` runs SQL: { query(text, params) -> rows, transaction([[text, params]]) -> [rows] }.
 * See neon.js for the driver used on Vercel; tests use an in-process Postgres.
 */
export function createPostgresStorage(db, { today = () => new Date().toISOString().slice(0, 10) } = {}) {
  /** Runs `work`, creating the tables first if it turns out they (or newer ones) don't exist yet. */
  async function withTables(work) {
    try {
      return await work();
    } catch (err) {
      if (err?.code !== '42P01') throw err; // undefined_table
      await db.transaction(SCHEMA.map((sql) => [sql, []]));
      return work();
    }
  }
  const query = (text, params = []) => withTables(() => db.query(text, params));
  const transaction = (statements) => withTables(() => db.transaction(statements));

  return {
    kind: 'postgres',
    accounts: createPostgresAccounts(query, transaction),

    /** The data as one person sees it. */
    open: (userId) => createStore(userId, { query, transaction, today }),

    /** Deletes what only this person could see. Shared projects stay. */
    async erase(userId) {
      if (userId === OWNER) throw new HttpError(400, 'The first account can’t be deleted');
      await transaction([
        [NEW_EPOCH_SQL, []],
        [
          `delete from daily_data where space = '${TEAM}' and project_id in (
            select id from daily_data where space = '${TEAM}' and collection = 'projects' and data->'members' = jsonb_build_array($1::text)
          )`,
          [userId],
        ],
        ['delete from daily_data where space = $1::text', [userId]],
        ['delete from daily_spaces where space = $1::text', [userId]],
        ['delete from daily_backups where user_id = $1::text', [userId]],
      ]);
    },

    /** Counts a sign-in attempt and returns how many there were in this time slot. */
    async countLogin(source, slot) {
      const [rows] = await transaction([
        [COUNT_LOGIN_SQL, [slot, source]],
        ['delete from daily_logins where slot < $1::bigint', [slot]],
      ]);
      const attempts = (name) => rows.find((r) => r.source === name)?.attempts ?? 0;
      return { source: attempts(source), total: attempts('*') };
    },

    async clearLogins(source) {
      await query('delete from daily_logins where source = $1::text', [source]);
    },

    /** Reads a server setting, storing `create()` as its value the first time. */
    async config(name, create) {
      const read = () => query('select value from daily_config where name = $1::text', [name]);
      const [found] = await read();
      if (found) return found.value;
      await query('insert into daily_config (name, value) values ($1::text, $2::jsonb) on conflict do nothing', [name, JSON.stringify(create())]);
      return (await read())[0].value;
    },

    /** Browsers that want push notifications. */
    push: {
      async add(userId, endpoint) {
        await query(
          'insert into daily_push (endpoint, user_id) values ($1::text, $2::text) on conflict (endpoint) do update set user_id = excluded.user_id',
          [endpoint, userId],
        );
      },
      async remove(endpoints) {
        await query('delete from daily_push where endpoint in (select value from jsonb_array_elements_text($1::jsonb))', [JSON.stringify(endpoints)]);
      },
      async of(userIds) {
        const rows = await query('select endpoint from daily_push where user_id in (select value from jsonb_array_elements_text($1::jsonb))', [
          JSON.stringify(userIds),
        ]);
        return rows.map((r) => r.endpoint);
      },
    },

    /** Removes old notifications and traces of deleted records. */
    async tidy() {
      await query(TIDY_SQL);
    },
  };
}

function createStore(userId, { query, transaction, today }) {
  const spaceOf = (c, id) => (isShared(c, id) ? TEAM : userId);
  const token = ({ epoch, team, mine }) => `${epoch}.${team}.${mine}`;

  const backupStatements = (kind, id = `${kind}-${stamp()}`) => [
    [BACKUP_SQL, [userId, id, kind]],
    [kind === 'daily' ? pruneSql("kind = 'daily'", KEEP_DAILY_BACKUPS) : pruneSql("kind <> 'daily'", KEEP_OTHER_BACKUPS), [userId]],
  ];

  /** Projects go first, so records can follow into a project that is new or was brought back. */
  function putStatements(put) {
    const rows = put.map(({ c, d }) => ({ s: spaceOf(c, d.id), c, p: projectOf(c, d), d }));
    return [rows.filter((r) => r.c === 'projects'), rows.filter((r) => r.c !== 'projects')]
      .filter((list) => list.length)
      .map((list) => [UPSERT_SQL, [userId, JSON.stringify(list)]]);
  }

  async function replace(collections, kind) {
    const put = Object.entries(collections)
      .filter(([c]) => c !== 'inbox')
      .flatMap(([c, list]) => list.map((d) => ({ c, d: c === 'projects' ? withMembersOf(d, userId) : d })));
    const [safetyCopy] = backupStatements(kind);
    const results = await transaction([
      [BUMP_SQL, [userId, JSON.stringify([TEAM, userId].sort())]],
      [NEW_EPOCH_SQL, []],
      safetyCopy,
      [CLEAR_SQL, [userId]],
      ...putStatements(put),
      [VERSIONS_SQL, [userId]],
    ]);
    return { base: null, version: token(results.at(-1)[0]) };
  }

  return {
    location: 'Postgres',

    /** Everything this person can see, only what changed since `since`, or nothing when that is the latest. */
    async state(since) {
      const [epoch, team, mine] = /^\d+\.\d+\.\d+$/.test(since ?? '') ? since.split('.') : [-1, 0, 0];
      const [row] = await query(STATE_SQL, [userId, epoch, team, mine]);
      const version = token(row);
      if (row.partial) {
        if (!row.records.length) return { version, collections: null };
        const changes = { put: [], del: [] };
        for (const [c, id, d] of row.records) {
          if (d) changes.put.push({ c, d });
          else changes.del.push({ c, id });
        }
        return { version, changes };
      }
      const collections = emptyCollections();
      for (const [c, , d] of row.records) collections[c]?.push(d);
      return { version, collections };
    },

    /** Saves a batch; `notified` lists the people it left a notification for. */
    async apply({ put, del, notify = [] }) {
      const touched = new Set([...put.map((p) => spaceOf(p.c, p.d.id)), ...del.map((x) => spaceOf(x.c, x.id)), ...notify.map((n) => n.to)]);
      const projects = put.filter((p) => p.c === 'projects');
      const deletedProjects = del.filter((x) => x.c === 'projects').map((x) => x.id);
      const named = {};
      const statements = [];
      const add = (statement, name) => {
        if (name) named[name] = statements.length;
        statements.push(statement);
      };

      add([BUMP_SQL, [userId, JSON.stringify([...touched].sort())]]);
      // The day's first change keeps a copy of how things were; after that this does nothing.
      for (const statement of backupStatements('daily', `daily-${today()}`)) add(statement);
      if (projects.length) add([EPOCH_IF_SHARING_CHANGED_SQL, [JSON.stringify(projects)]], 'sharing');
      if (del.length) add([DELETE_SQL, [userId, JSON.stringify(del.map(({ c, id }) => ({ s: spaceOf(c, id), c, id })))]]);
      if (deletedProjects.length) add([DELETE_CONTENTS_SQL, [JSON.stringify(deletedProjects)]]);
      for (const statement of putStatements(put)) add(statement);
      if (notify.length) add([NOTIFY_SQL, [userId, JSON.stringify(notify)]], 'notify');
      add([VERSIONS_SQL, [userId]], 'versions');

      const results = await transaction(statements);
      const [after] = results[named.versions];
      const before = (count, space) => String(Number(count) - (touched.has(space) ? 1 : 0));
      const sharingChanged = named.sharing !== undefined && results[named.sharing].length > 0;
      return {
        // Without a base the browser loads everything again, as it must when sharing changed.
        base: sharingChanged ? null : token({ epoch: after.epoch, team: before(after.team, TEAM), mine: before(after.mine, userId) }),
        version: token(after),
        notified: named.notify === undefined ? [] : [...new Set(results[named.notify].map((r) => r.space))],
      };
    },

    replace: (collections) => replace(collections, 'before-import'),

    async backups() {
      const rows = await query(
        'select id, kind, saved_at, counts from daily_backups where user_id = $1::text order by saved_at desc, id desc',
        [userId],
      );
      return rows.map((r) => ({ id: r.id, kind: r.kind, savedAt: new Date(r.saved_at).toISOString(), counts: r.counts }));
    },

    async backup() {
      const id = `manual-${stamp()}`;
      await transaction(backupStatements('manual', id));
      return id;
    },

    async readBackup(id) {
      const [row] = await query('select data from daily_backups where user_id = $1::text and id = $2::text', [userId, id]);
      if (!row) throw new HttpError(404, 'That backup no longer exists');
      return { ...emptyCollections(), ...row.data };
    },

    async restore(id) {
      return replace(await this.readBackup(id), 'before-restore');
    },

    /** The newest unread notifications, for the service worker to show. */
    async unread(limit = 3) {
      const rows = await query(
        `select data from daily_data where space = $1::text and collection = 'inbox' and data is not null and data->>'read' is distinct from 'true'
         order by updated_at desc, id limit $2::int`,
        [userId, limit],
      );
      return rows.map((r) => r.data);
    },
  };
}

/** An imported private project may list accounts from another install; keep it private to whoever imports it. */
function withMembersOf(project, userId) {
  if (!Array.isArray(project.members) || project.members.includes(userId)) return project;
  return { ...project, members: [userId] };
}
