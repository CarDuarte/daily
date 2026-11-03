import { neon } from '@neondatabase/serverless';

/** SQL over HTTPS: no connections to manage, which suits serverless functions. */
export function neonDatabase(connectionString) {
  const sql = neon(connectionString);
  return {
    query: (text, params) => sql.query(text, params),
    transaction: (statements) => sql.transaction((txn) => statements.map(([text, params]) => txn.query(text, params))),
  };
}
