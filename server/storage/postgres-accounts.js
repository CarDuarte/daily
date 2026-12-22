import { OWNER } from './records.js';

const COLUMNS = {
  login: 'login',
  name: 'name',
  role: 'role',
  password: 'password',
  link: 'link',
  linkExpires: 'link_expires',
  disabled: 'disabled',
  seenAt: 'seen_at',
};

const toIso = (value) => (value === null || value === undefined ? null : new Date(value).toISOString());

const toAccount = (row) =>
  row
    ? {
        id: row.id,
        login: row.login,
        name: row.name,
        role: row.role,
        password: row.password,
        link: row.link,
        linkExpires: toIso(row.link_expires),
        disabled: row.disabled,
        createdAt: toIso(row.created_at),
        seenAt: toIso(row.seen_at),
      }
    : null;

/** Accounts and sign-in sessions. Passwords, sessions and invite links are only stored as hashes. */
export function createPostgresAccounts(query, transaction) {
  const insert = async (account, condition) => {
    const rows = await query(
      `insert into daily_accounts (id, login, name, role, password, link, link_expires)
       select $1::text, $2::text, $3::text, $4::text, $5::text, $6::text, $7::timestamptz ${condition}
       on conflict do nothing returning id`,
      [account.id, account.login, account.name, account.role, account.password ?? null, account.link ?? null, account.linkExpires ?? null],
    );
    return rows.length > 0;
  };
  const one = async (condition, value) => toAccount((await query(`select * from daily_accounts where ${condition}`, [value]))[0]);

  return {
    async count() {
      return (await query('select count(*)::int as n from daily_accounts'))[0].n;
    },

    async list() {
      return (await query('select * from daily_accounts order by created_at, id')).map(toAccount);
    },

    byId: (id) => one('id = $1::text', id),
    byLogin: (login) => one('login = $1::text', login),
    byLink: (link) => one('link = $1::text and link_expires > now() and not disabled', link),

    /** Adds the first account; false when there already is one. Its fixed id settles two attempts at once. */
    addOwner: (account) => insert({ ...account, id: OWNER }, 'where not exists (select 1 from daily_accounts)'),

    /** False when someone already uses this login. */
    add: (account) => insert(account, ''),

    /** False when the account is gone or the new login is taken. */
    async update(id, patch) {
      const names = Object.keys(patch).filter((name) => COLUMNS[name]);
      const set = names.map((name, i) => `${COLUMNS[name]} = $${i + 2}`).join(', ');
      try {
        const rows = await query(`update daily_accounts set ${set} where id = $1::text returning id`, [id, ...names.map((name) => patch[name])]);
        return rows.length > 0;
      } catch (err) {
        if (err?.code === '23505') return false; // unique_violation
        throw err;
      }
    },

    /** Uses up an invite link to set a password; false when it was used a moment ago. */
    async takeLink(link, password) {
      const rows = await query(
        `update daily_accounts set password = $2::text, link = null, link_expires = null
         where link = $1::text and link_expires > now() and not disabled returning id`,
        [link, password],
      );
      return rows.length > 0;
    },

    async remove(id) {
      await query('delete from daily_accounts where id = $1::text', [id]);
    },

    async addSession({ id, userId, expires }) {
      await transaction([
        ['delete from daily_sessions where expires < now()', []],
        ['insert into daily_sessions (id, user_id, expires) values ($1::text, $2::text, $3::timestamptz)', [id, userId, expires]],
      ]);
    },

    /** The account behind a session, or null when either is no longer valid. */
    async bySession(id) {
      const [row] = await query(
        `select a.*, s.expires as session_expires from daily_sessions as s join daily_accounts as a on a.id = s.user_id
         where s.id = $1::text and s.expires > now() and a.password is not null and not a.disabled`,
        [id],
      );
      return row ? { account: toAccount(row), expires: toIso(row.session_expires) } : null;
    },

    async extendSession(id, expires) {
      await query('update daily_sessions set expires = $2::timestamptz where id = $1::text', [id, expires]);
    },

    async removeSession(id) {
      await query('delete from daily_sessions where id = $1::text', [id]);
    },

    /** Signs someone out everywhere, or everywhere but in one browser. */
    async removeSessionsOf(userId, exceptId = null) {
      await query('delete from daily_sessions where user_id = $1::text and id is distinct from $2::text', [userId, exceptId]);
    },
  };
}
