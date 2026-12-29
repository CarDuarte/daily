// Postgres storage, used on Vercel. Records live in spaces: 'team' holds what everyone shares,
// and each person has a space for what is only theirs. A project can list the people who may see
// it; every statement below leaves out the projects hidden from the person asking, so what they
// can't see they can't change either.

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
  // Deleted records stay for a while without data, to tell other browsers they are gone. A project
  // keeps its members then, so the traces of a private one don't show up for others.
  `create table if not exists daily_data (
    space text not null,
    collection text not null,
    id text not null,
    project_id text,
    members jsonb,
    version bigint not null,
    data jsonb,
    updated_at timestamptz not null default now(),
    primary key (space, collection, id)
  )`,
  'create index if not exists daily_data_project on daily_data (project_id)',
  // Files on tasks; files.js explains how their contents are kept. `info` is what the task lists,
  // and `got` the size of each part that arrived. Without a `key` a file is gone for good, and
  // only waits for its contents to be removed.
  `create table if not exists daily_files (
    id text primary key,
    task_id text not null,
    info jsonb,
    key text,
    size int not null,
    parts int not null,
    got jsonb not null default '{}',
    ready boolean not null default false,
    added_by text not null,
    added_at timestamptz not null default now(),
    removed_at timestamptz
  )`,
  'create index if not exists daily_files_task on daily_files (task_id)',
  // What was sent to and read from the file storage, which allows only so much in a month.
  `create table if not exists daily_file_use (
    day date primary key,
    uploads int not null default 0,
    reads int not null default 0,
    bytes_read bigint not null default 0
  )`,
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
    name text not null,
    attempts int not null,
    primary key (slot, name)
  )`,
  'create table if not exists daily_config (name text primary key, value jsonb not null)',
];

// In every statement about someone's view of the data, $1 is their id.

const HIDDEN = `select id from daily_data where space = '${TEAM}' and collection = 'projects' and not (members ? $1::text)`;

/** Rows of table alias `t` that belong to this person or are shared with them. */
const visible = (t) => `(${t}.space = $1::text or (${t}.space = '${TEAM}' and (${t}.project_id is null or ${t}.project_id not in (${HIDDEN}))))`;

// First in every write: the row locks make people who save at the same moment take turns.
// $2 is sorted, so two writes always lock in the same order.
const BUMP_SQL = `insert into daily_spaces (space, version)
select s, 1 from jsonb_array_elements_text($2::jsonb) as s
where s in ('${TEAM}', $1::text) or exists (select 1 from daily_accounts where id = s)
on conflict (space) do update set version = daily_spaces.version + 1`;

// The same turns for the other statements that change many records. The order is that of $2 above,
// which is by character code; two transactions that lock in different orders could block each other.
const LOCK_SPACES_SQL = 'select space from daily_spaces order by space collate "C" for update';

const NEW_EPOCH_SQL = `update daily_spaces set epoch = epoch + 1 where space = '${TEAM}'`;

// The rows `r` of a batch are { s: space, c: collection, p: project, d: record }, and patch: true for single fields.

/** Who may see the project in row `r`; null means everyone. */
const MEMBERS = `case when r->>'c' = 'projects' and jsonb_typeof(r->'d'->'members') = 'array' then r->'d'->'members' end`;

/** Nothing can be put into a project that is deleted, or hidden from this person. */
const HAS_SOMEONE = `(${MEMBERS} is null or exists (select 1 from daily_accounts as a where ${MEMBERS} ? a.id))`;

const MAY_ENTER = `(r->>'p' is null or (r->>'p' not in (${HIDDEN}) and (r->>'c' = 'projects' or not exists (
  select 1 from daily_data as p where p.space = '${TEAM}' and p.collection = 'projects' and p.id = r->>'p' and p.data is null
))))`;

// Browsers ask for what changed after their version. That isn't enough when a project gets other
// members, or something moves to a project that other people see: then someone lacks older records
// or still has some to take away. $2 lists what says who may see a project, or what is in one.
const EPOCH_IF_SHARING_CHANGED_SQL = `${NEW_EPOCH_SQL} and (
  exists (
    select 1 from jsonb_array_elements($2::jsonb) as r
    join daily_data as d on d.space = '${TEAM}' and d.project_id = r->'d'->>'id'
    left join daily_data as now on now.space = '${TEAM}' and now.collection = 'projects' and now.id = d.project_id
    where r->>'c' = 'projects' and now.members is distinct from ${MEMBERS} and d.project_id not in (${HIDDEN})
  ) or exists (
    select 1 from jsonb_array_elements($2::jsonb) as r
    join daily_data as d on d.space = '${TEAM}' and d.collection = r->>'c' and d.id = r->'d'->>'id'
    left join daily_data as here on here.space = '${TEAM}' and here.collection = 'projects' and here.id = d.project_id
    left join daily_data as there on there.space = '${TEAM}' and there.collection = 'projects' and there.id = r->>'p'
    where r->>'c' <> 'projects' and d.project_id is distinct from r->>'p' and (d.project_id is null or d.project_id not in (${HIDDEN}))
      and (here.members is distinct from there.members or (r->>'p' is not null and there.id is null))
  )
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

// The next three return what they stored, so the browser hears what was refused.

// Whole records: new ones, and deleted ones brought back.
const upsertSql = (rows) => `insert into daily_data (space, collection, id, project_id, members, version, data)
select r->>'s', r->>'c', r->'d'->>'id', r->>'p', ${MEMBERS}, s.version, r->'d'
from ${rows} join daily_spaces as s on s.space = r->>'s'
where ${MAY_ENTER} and ${HAS_SOMEONE}
on conflict (space, collection, id) do update
set data = excluded.data, project_id = excluded.project_id, members = excluded.members, version = excluded.version, updated_at = now()
where daily_data.project_id is null or daily_data.project_id not in (${HIDDEN})
returning collection, id`;
const UPSERT_SQL = upsertSql('jsonb_array_elements($2::jsonb) as r');

// Single fields, so people who change different things about a record don't undo each other's
// work. Deleted records stay deleted. A row without `p` leaves the record in its project.
const PATCH_SQL = `update daily_data as t
set data = t.data || (r->'d'), version = s.version, updated_at = now(),
  project_id = case when r ? 'p' then r->>'p' else t.project_id end,
  members = case when t.collection = 'projects' and r->'d' ? 'members' then ${MEMBERS} else t.members end
from jsonb_array_elements($2::jsonb) as r join daily_spaces as s on s.space = r->>'s'
where t.space = r->>'s' and t.collection = r->>'c' and t.id = r->'d'->>'id' and t.data is not null and ${visible('t')}
  and (not (r ? 'p') or ${MAY_ENTER}) and ${HAS_SOMEONE}
returning t.collection, t.id`;

// Fields of settings, which are made when they don't exist yet.
const PATCH_META_SQL = `insert into daily_data (space, collection, id, version, data)
select r->>'s', r->>'c', r->'d'->>'id', s.version, r->'d'
from jsonb_array_elements($1::jsonb) as r join daily_spaces as s on s.space = r->>'s'
on conflict (space, collection, id) do update
set data = coalesce(daily_data.data, '{}') || excluded.data, version = excluded.version, updated_at = now()
returning collection, id`;

/**
 * The project of the task with this id, or null when this person can't see it. This looks up one task
 * at a time on purpose: right after many records were stored, a join of them all can take minutes.
 */
const projectOfTask = (id, exists = 't.data is not null') => `(
  select t.project_id from daily_data as t where t.space = '${TEAM}' and t.collection = 'tasks' and t.id = ${id} and ${exists} and ${visible('t')}
)`;

// An update always is in the project of its task, because that decides who sees it. So when a task
// moves, the updates that are with it go along, also those that whoever moves it doesn't know of. The
// same goes for a deleted task that is brought back somewhere else. This comes before the tasks
// themselves are stored, and `r` are the tasks.
const TAKE_ALONG_SQL = `with moved as materialized (
  select r->'d'->>'id' as id, ${projectOfTask("r->'d'->>'id'", "(t.data is not null or not r ? 'patch')")} as source, r->>'p' as target
  from jsonb_array_elements($2::jsonb) as r where ${MAY_ENTER}
)
update daily_data as u set project_id = m.target, data = u.data || jsonb_build_object('projectId', m.target), version = s.version, updated_at = now()
from moved as m, daily_spaces as s
where m.source <> m.target and s.space = '${TEAM}'
  and u.space = '${TEAM}' and u.collection = 'updates' and u.project_id = m.source and u.data is not null and u.data->>'taskId' = m.id`;

// Whoever writes an update may not know yet that its task has moved, so it is stored where that is now.
// For a task this person can't see it stays where they thought it was. Then it isn't with its task,
// and the app shows it to nobody. Without "materialized" this would look up each task several times.
const UPSERT_UPDATES_SQL = upsertSql(`(
  with written as materialized (
    select w, coalesce(${projectOfTask("w->'d'->>'taskId'")}, w->>'p') as place from jsonb_array_elements($2::jsonb) as w
  )
  select w || jsonb_build_object('p', place, 'd', w->'d' || jsonb_build_object('projectId', place)) as r from written
) as placed`);

// $2 is a list of { s: space, c: collection, id }.
const DELETE_SQL = `update daily_data as t set data = null, version = s.version, updated_at = now()
from jsonb_array_elements($2::jsonb) as r join daily_spaces as s on s.space = r->>'s'
where t.space = r->>'s' and t.collection = r->>'c' and t.id = r->>'id' and t.data is not null and ${visible('t')}`;

// Whatever is still in a deleted project goes with it, also what the person deleting didn't know of.
// Only updates wait for a day (see DELETE_LEFT_BEHIND_SQL): a browser that doesn't know them couldn't
// bring them back.
const DELETE_CONTENTS_SQL = `update daily_data as t set data = null, version = s.version, updated_at = now()
from daily_spaces as s
where s.space = '${TEAM}' and t.space = '${TEAM}' and t.data is not null and t.collection not in ('projects', 'updates')
  and t.project_id in (select value from jsonb_array_elements_text($1::jsonb))
  and exists (select 1 from daily_data as p where p.space = '${TEAM}' and p.collection = 'projects' and p.id = t.project_id and p.data is null)`;

// $2 is a list of { to, d }. Nobody hears about a project they can't see, or from someone who can't.
// The project is the one the browser knew, and the one where the task is by now.
const NOTIFY_SQL = `insert into daily_data (space, collection, id, version, data)
select a.id, 'inbox', n->'d'->>'id', s.version, (n->'d') || jsonb_build_object('from', $1::text, 'read', false)
from jsonb_array_elements($2::jsonb) as n
join daily_accounts as a on a.id = n->>'to'
join daily_spaces as s on s.space = a.id
where not exists (
  select 1 from daily_data as p where p.space = '${TEAM}' and p.collection = 'projects' and not (p.members ? a.id and p.members ? $1::text)
    and p.id in (n->'d'->>'projectId', (select t.project_id from daily_data as t where t.space = '${TEAM}' and t.collection = 'tasks' and t.id = n->'d'->>'taskId'))
)
on conflict (space, collection, id) do nothing
returning space`;

// ---------- files on tasks

/** Whoever sees a task sees its files: this is what decides about file row `f`. */
const TASK_SEEN = `exists (
  select 1 from daily_data as t where t.space = '${TEAM}' and t.collection = 'tasks' and t.id = f.task_id and t.data is not null and ${visible('t')}
)`;

// One at a time, so files that are announced at the same moment can't all count on the same room.
const LOCK_FILES_SQL = 'select pg_advisory_xact_lock(724100)';

// Uploads that broke off make room when the same person starts another: five at most are on their way.
const GIVE_UP_UPLOADS_SQL = `update daily_files set key = null, info = null
where added_by = $1::text and not ready and key is not null and id not in (
  select id from daily_files where added_by = $1::text and not ready and key is not null order by added_at desc, id limit 4
)`;

/** Bytes taken by files: all of those that are there or on their way, and what arrived of the rest. */
const BYTES_TAKEN = `(select coalesce(sum(case when f.key is not null then f.size else (select coalesce(sum(value::int), 0) from jsonb_each_text(f.got)) end), 0) from daily_files as f)`;

const BEGIN_FILE_SQL = `insert into daily_files (id, task_id, info, key, size, parts, added_by)
select f.id, f.task_id, f.info, f.key, f.size, f.parts, $1::text
from (values ($2::text, $3::text, $4::jsonb, $5::text, $6::int, $7::int)) as f (id, task_id, info, key, size, parts)
where ${TASK_SEEN} and ($8::float8 is null or ${BYTES_TAKEN} + f.size <= $8::float8) returning id`;

const FILE_PART_SQL = `update daily_files set got = got || jsonb_build_object($3::text, $4::int)
where id = $2::text and added_by = $1::text and not ready and key is not null returning id`;

// Finishing twice is fine: the answer to the first time may have been lost on the way.
const FINISH_FILE_SQL = `update daily_files as f set ready = true
where f.id = $2::text and f.added_by = $1::text and f.removed_at is null and f.key is not null and ${TASK_SEEN}
  and (f.ready or (select count(*) = f.parts and sum(value::int) = f.size from jsonb_each_text(f.got)))
returning id`;

const REMOVE_FILE_SQL = `update daily_files as f set removed_at = now()
where f.id = $2::text and f.ready and f.removed_at is null and f.key is not null and ${TASK_SEEN} returning id`;

const RESTORE_FILE_SQL = `update daily_files as f set removed_at = null
where f.id = $2::text and f.ready and f.removed_at is not null and f.key is not null and ${TASK_SEEN} returning id`;

const FIND_FILE_SQL = `select f.info, f.key, f.parts from daily_files as f
where f.id = $2::text and f.ready and f.removed_at is null and f.key is not null and ${TASK_SEEN}`;

// Writes the lists of these tasks ($1) again, where they differ. $2 is when they were changed, or null.
const LIST_FILES_SQL = `with lists as (
  select t.id, coalesce((
    select jsonb_agg(f.info order by f.added_at, f.id) from daily_files as f
    where f.task_id = t.id and f.ready and f.removed_at is null and f.key is not null
  ), '[]'::jsonb) as files
  from daily_data as t where t.space = '${TEAM}' and t.collection = 'tasks' and t.data is not null
    and t.id in (select value from jsonb_array_elements_text($1::jsonb))
)
update daily_data as t set version = s.version, updated_at = now(),
  data = t.data || jsonb_build_object('files', l.files) || case when $2::text is null then '{}'::jsonb else jsonb_build_object('updatedAt', $2::text) end
from lists as l, daily_spaces as s
where s.space = '${TEAM}' and t.space = '${TEAM}' and t.collection = 'tasks' and t.id = l.id and coalesce(t.data->'files', '[]') is distinct from l.files`;

// Counts what is about to be sent or read, unless that would go over what a month allows.
const USE_FILES_SQL = `with month as (
  select coalesce(sum(uploads), 0) as uploads, coalesce(sum(reads), 0) as reads, coalesce(sum(bytes_read), 0) as bytes_read
  from daily_file_use where day > current_date - 31
)
insert into daily_file_use (day, uploads, reads, bytes_read)
select current_date, $1::int, $2::int, $3::float8 from month
where uploads + $1::int <= $4::float8 and reads + $2::int <= $5::float8 and bytes_read + $3::float8 <= $6::float8
on conflict (day) do update set uploads = daily_file_use.uploads + excluded.uploads,
  reads = daily_file_use.reads + excluded.reads, bytes_read = daily_file_use.bytes_read + excluded.bytes_read
returning day`;

// Takes the keys of all files whose day to be brought back is over, in one step: one that is
// brought back at this moment is either still there completely, or not at all.
const EXPIRE_FILES_SQL = `update daily_files as f set key = null, info = null where f.key is not null and (
  f.removed_at < now() - interval '1 day'
  or (not f.ready and f.added_at < now() - interval '1 day')
  or not exists (
    select 1 from daily_data as t where t.space = '${TEAM}' and t.collection = 'tasks' and t.id = f.task_id
      and (t.data is not null or t.updated_at > now() - interval '1 day')
  )
)`;

// Projects and tasks leave a trace, like when they are deleted one by one. It keeps their ids from
// being used by someone else, who would find the files of a task they can't see.
const CLEAR_SQL = [
  `update daily_data as t set data = null, updated_at = now() where t.space = '${TEAM}' and t.collection in ('projects', 'tasks') and t.data is not null and ${visible('t')}`,
  `delete from daily_data as t where t.collection not in ('inbox', 'projects', 'tasks') and ${visible('t')}`,
];

// Copies the records inside the database, so nothing has to travel to the app and back.
const BACKUP_SQL = `with mine as (
  select t.collection, case when t.collection = 'tasks' then t.data - 'files' else t.data end as data
  from daily_data as t where t.data is not null and t.collection <> 'inbox' and ${visible('t')}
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

const COUNT_LOGIN_SQL = `insert into daily_logins (slot, name, attempts) values ($1::bigint, $2::text, 1)
on conflict (slot, name) do update set attempts = daily_logins.attempts + 1
returning attempts`;

// Takes someone off every project's list, deleted ones included.
const LEAVE_PROJECTS_SQL = `update daily_data set members = members - $1::text, data = jsonb_set(data, '{members}', members - $1::text)
where space = '${TEAM}' and collection = 'projects' and members ? $1::text`;

/** Projects that nobody but this person ($1) could see: a list may also name accounts that are long gone. */
const UNSEEN = `select id from daily_data where space = '${TEAM}' and collection = 'projects' and members is not null
  and not exists (select 1 from daily_accounts as a where a.id <> $1::text and members ? a.id)`;

// Without their keys the files in those projects can't be read from this moment on.
const DELETE_UNSEEN_FILES_SQL = `update daily_files set key = null, info = null where task_id in (
  select id from daily_data where space = '${TEAM}' and collection = 'tasks' and project_id in (${UNSEEN})
)`;

const DELETE_UNSEEN_SQL = `delete from daily_data where space = '${TEAM}' and project_id in (${UNSEEN})`;

// Updates that aren't with a task any more, because whoever deleted it didn't know of them, or whoever
// wrote them didn't know that it was gone. For a day they wait for it, in case it is brought back.
// Each looks up its own task, for the same reason as in projectOfTask.
const DELETE_LEFT_BEHIND_SQL = `update daily_data as u set data = null, version = s.version, updated_at = now()
from daily_spaces as s
where s.space = '${TEAM}' and u.space = '${TEAM}' and u.collection = 'updates' and u.data is not null and (
  select 1 from daily_data as t where t.space = '${TEAM}' and t.collection = 'tasks' and t.id = u.data->>'taskId'
    and t.project_id is not distinct from u.project_id and (t.data is not null or t.updated_at > now() - interval '1 day')
) is null`;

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

    /** Deletes what only this person could see. Projects shared with others stay. */
    async erase(userId) {
      if (userId === OWNER) throw new HttpError(400, 'The first account can’t be deleted');
      await transaction([
        [LOCK_SPACES_SQL, []],
        [NEW_EPOCH_SQL, []],
        [LEAVE_PROJECTS_SQL, [userId]],
        [DELETE_UNSEEN_FILES_SQL, [userId]],
        [DELETE_UNSEEN_SQL, [userId]],
        ['delete from daily_data where space = $1::text', [userId]],
        ['delete from daily_spaces where space = $1::text', [userId]],
        ['delete from daily_backups where user_id = $1::text', [userId]],
      ]);
    },

    /** Counts an attempt under a name and returns how many there were in this time slot. */
    async countLogin(name, slot) {
      const [[{ attempts }]] = await transaction([
        [COUNT_LOGIN_SQL, [slot, name]],
        ['delete from daily_logins where slot < $1::bigint', [slot]],
      ]);
      return attempts;
    },

    async clearLogins(names) {
      await query('delete from daily_logins where name in (select value from jsonb_array_elements_text($1::jsonb))', [JSON.stringify(names)]);
    },

    /** Reads a server setting, storing `create()` as its value the first time. */
    async config(name, create) {
      const read = () => query('select value from daily_config where name = $1::text', [name]);
      const [found] = await read();
      if (found) return found.value;
      await query('insert into daily_config (name, value) values ($1::text, $2::jsonb) on conflict do nothing', [name, JSON.stringify(create())]);
      return (await read())[0].value;
    },

    /** True the first time it is called with this name, and never again. */
    async once(name) {
      const rows = await query('insert into daily_config (name, value) values ($1::text, $2::jsonb) on conflict do nothing returning name', [name, 'true']);
      return rows.length > 0;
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
      /** All of one person's, except the one to keep. */
      async removeOf(userId, except = null) {
        await query('delete from daily_push where user_id = $1::text and endpoint is distinct from $2::text', [userId, except]);
      },
      async of(userIds) {
        const rows = await query('select endpoint from daily_push where user_id in (select value from jsonb_array_elements_text($1::jsonb))', [
          JSON.stringify(userIds),
        ]);
        return rows.map((r) => r.endpoint);
      },
    },

    /** For everyone's files together; what one person does with them is in open(id).files. */
    files: {
      /** Counts parts that are about to be sent or read; false when a month allows no more. */
      async use({ uploads = 0, reads = 0, bytesRead = 0 }, room) {
        return (await query(USE_FILES_SQL, [uploads, reads, bytesRead, room.uploads, room.reads, room.bytesRead])).length > 0;
      },
      /** Makes all files unreadable whose time to be brought back is over. */
      async expire() {
        await query(EXPIRE_FILES_SQL);
      },
      /** Files whose contents can be removed, in the order of their ids: { id, parts }. */
      toRemove: (after, limit) => query('select id, parts from daily_files where key is null and id > $1::text order by id limit $2::int', [after, limit]),
      async removed(ids) {
        await query('delete from daily_files where key is null and id in (select value from jsonb_array_elements_text($1::jsonb))', [JSON.stringify(ids)]);
      },
    },

    /** Removes old notifications, updates whose task is gone, and traces of deleted records. */
    async tidy() {
      await transaction([
        [LOCK_SPACES_SQL, []],
        [`update daily_spaces set version = version + 1 where space = '${TEAM}'`, []],
        [DELETE_LEFT_BEHIND_SQL, []],
        [TIDY_SQL, []],
      ]);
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

  const toRow = ({ c, d, patch }) => ({ s: spaceOf(c, d.id), c, d, ...(patch && { patch }), ...(patch && !('projectId' in d) ? {} : { p: projectOf(c, d) }) });

  /**
   * Projects go first, so records can follow into a project that is new or was brought back. Updates
   * go last, where their tasks are by then. With `asTheyAre` they stay in the project they come with.
   */
  function putStatements(put, asTheyAre = false) {
    const rows = (test) => put.filter(test).map(toRow);
    const isProject = ({ c }) => c === 'projects';
    const isPlaced = ({ c, patch }) => c === 'updates' && !patch && !asTheyAre;
    return [
      [UPSERT_SQL, rows((x) => isProject(x) && !x.patch)],
      [PATCH_SQL, rows((x) => isProject(x) && x.patch)],
      [TAKE_ALONG_SQL, rows((x) => x.c === 'tasks' && 'projectId' in x.d)],
      [UPSERT_SQL, rows((x) => !isProject(x) && !x.patch && !isPlaced(x))],
      [PATCH_SQL, rows((x) => !isProject(x) && x.c !== 'meta' && x.patch)],
      [UPSERT_UPDATES_SQL, rows(isPlaced)],
      [PATCH_META_SQL, rows((x) => x.c === 'meta' && x.patch)],
    ]
      .filter(([, list]) => list.length)
      .map(([sql, list]) => [sql, sql === PATCH_META_SQL ? [JSON.stringify(list)] : [userId, JSON.stringify(list)]]);
  }

  /** Whether a change can alter who sees something: only then other browsers may have to start over. */
  const concernsSharing = ({ c, d, patch }) => c !== 'meta' && isShared(c, d.id) && (!patch || (c === 'projects' ? 'members' : 'projectId') in d);

  /** Tasks that are new or came back get the list of their files again. */
  const listFiles = (put) => {
    const ids = put.filter((x) => x.c === 'tasks' && !x.patch).map((x) => x.d.id);
    return ids.length ? [[LIST_FILES_SQL, [JSON.stringify(ids), null]]] : [];
  };

  /** Changes a file and the list on its task together; null when it isn't there for this person. */
  async function changeFile(id, sql) {
    const [row] = await query(`select f.task_id from daily_files as f where f.id = $2::text and ${TASK_SEEN}`, [userId, id]);
    if (!row) return null;
    const [, changed, , [after]] = await transaction([
      [BUMP_SQL, [userId, JSON.stringify([TEAM])]],
      [sql, [userId, id]],
      [LIST_FILES_SQL, [JSON.stringify([row.task_id]), new Date().toISOString()]],
      [VERSIONS_SQL, [userId]],
    ]);
    return changed.length ? { base: token({ ...after, team: String(Number(after.team) - 1) }), version: token(after) } : null;
  }

  async function replace(collections) {
    // A project that is private now stays that way, deleted or not. Otherwise going back to a day
    // when it was open to everyone would show them what was added since, files included.
    const now = await query(`select t.id, t.members from daily_data as t where t.collection = 'projects' and t.members is not null and ${visible('t')}`, [userId]);
    const members = new Map(now.map((p) => [p.id, p.members]));
    const project = (d) => (members.has(d.id) ? { ...d, members: members.get(d.id) } : d);
    const put = Object.entries(collections)
      .filter(([c]) => c !== 'inbox')
      .flatMap(([c, list]) => list.map((d) => ({ c, d: c === 'projects' ? project(d) : d })));
    const [safetyCopy] = backupStatements('before-restore');
    const results = await transaction([
      [BUMP_SQL, [userId, JSON.stringify([TEAM, userId].sort())]],
      [NEW_EPOCH_SQL, []],
      safetyCopy,
      ...CLEAR_SQL.map((sql) => [sql, [userId]]),
      ...putStatements(put, true),
      ...listFiles(put),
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

    /**
     * Saves a batch. `refused` lists the records it couldn't change, because they were deleted or
     * are hidden from this person; `notified` the people it left a notification for.
     */
    async apply({ put, del, notify = [] }) {
      const touched = new Set([...put.map((p) => spaceOf(p.c, p.d.id)), ...del.map((x) => spaceOf(x.c, x.id)), ...notify.map((n) => n.to)]);
      const sharing = put.filter(concernsSharing);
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
      if (sharing.length) add([EPOCH_IF_SHARING_CHANGED_SQL, [userId, JSON.stringify(sharing.map(toRow))]], 'sharing');
      if (del.length) add([DELETE_SQL, [userId, JSON.stringify(del.map(({ c, id }) => ({ s: spaceOf(c, id), c, id })))]]);
      const firstPut = statements.length;
      for (const statement of putStatements(put)) add(statement);
      const afterPuts = statements.length;
      // After the puts, so what was moved out of the project before it was deleted isn't in it any more.
      if (deletedProjects.length) add([DELETE_CONTENTS_SQL, [JSON.stringify(deletedProjects)]]);
      for (const statement of listFiles(put)) add(statement);
      if (notify.length) add([NOTIFY_SQL, [userId, JSON.stringify(notify)]], 'notify');
      add([VERSIONS_SQL, [userId]], 'versions');

      const results = await transaction(statements);
      const [after] = results[named.versions];
      const before = (count, space) => String(Number(count) - (touched.has(space) ? 1 : 0));
      const sharingChanged = named.sharing !== undefined && results[named.sharing].length > 0;
      const stored = new Set(results.slice(firstPut, afterPuts).flat().map((r) => `${r.collection}/${r.id}`));
      return {
        // Without a base the browser loads everything again, as it must when sharing changed.
        base: sharingChanged ? null : token({ epoch: after.epoch, team: before(after.team, TEAM), mine: before(after.mine, userId) }),
        version: token(after),
        refused: put.filter(({ c, d }) => !stored.has(`${c}/${d.id}`)).map(({ c, d }) => ({ c, id: d.id })),
        notified: named.notify === undefined ? [] : [...new Set(results[named.notify].map((r) => r.space))],
      };
    },

    /** Files on the tasks this person can see. */
    files: {
      /** Whether this person sees a task. */
      async mayAdd(taskId) {
        const seen = `select 1 from (values ($2::text)) as f (task_id) where ${TASK_SEEN}`;
        return (await query(seen, [userId, taskId])).length > 0;
      },
      /** Starts one; false when all files together would take more than `maxBytes`. */
      async begin({ id, taskId, info, key, size, parts, maxBytes = null }) {
        const [, , started] = await transaction([
          [LOCK_FILES_SQL, []],
          [GIVE_UP_UPLOADS_SQL, [userId]],
          [BEGIN_FILE_SQL, [userId, id, taskId, JSON.stringify(info), key, size, parts, maxBytes]],
        ]);
        return started.length > 0;
      },
      /** One this person started: { size, parts, key }. */
      async underway(id) {
        const [row] = await query('select size, parts, key from daily_files where id = $2::text and added_by = $1::text and not ready and key is not null', [userId, id]);
        return row ?? null;
      },
      /** False when the file was given up in the meantime. */
      async received(id, index, bytes) {
        return (await query(FILE_PART_SQL, [userId, id, String(index), bytes])).length > 0;
      },
      /** Puts it on its task once all parts are there. This and the next two answer with { base, version }, or null. */
      finish: (id) => changeFile(id, FINISH_FILE_SQL),
      remove: (id) => changeFile(id, REMOVE_FILE_SQL),
      restore: (id) => changeFile(id, RESTORE_FILE_SQL),
      /** { info, key, parts }, or null when it isn't there for this person. */
      async find(id) {
        const [row] = await query(FIND_FILE_SQL, [userId, id]);
        return row ?? null;
      },
    },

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
      return replace(await this.readBackup(id));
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
