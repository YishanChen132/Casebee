import {AsyncLocalStorage} from 'node:async_hooks';
import pg, {type PoolClient, type QueryResult} from 'pg';
import '../config/env.js';

const {Pool} = pg;

const databasePool = new Pool({
  connectionString: process.env.DATABASE_URL ?? 'postgresql://casebee:casebee@localhost:5432/casebee',
  ...(process.env.CASEBEE_LOGIN_ONLY === 'true' && {max: 3, idleTimeoutMillis: 10_000, connectionTimeoutMillis: 10_000}),
});
databasePool.on('error', () => console.warn('Idle database connection closed unexpectedly'));

const transactionClient = new AsyncLocalStorage<PoolClient>();
let savepointId = 0;

function savepointClient(client: PoolClient): PoolClient {
  const name = `casebee_scope_${++savepointId}`;
  // Repository transactions must use savepoints so they cannot commit the outer import.
  return new Proxy(client, {
    get(target, property) {
      if (property === 'release') return () => {};
      if (property === 'query') {
        return (...args: unknown[]) => {
          const query = args[0];
          const text = typeof query === 'string' ? query
            : query && typeof query === 'object' && 'text' in query
              && !('submit' in query) ? query.text : undefined;
          const command = typeof text === 'string'
            ? /^\s*(BEGIN|COMMIT|ROLLBACK)\s*;?\s*$/i.exec(text)?.[1].toUpperCase()
            : undefined;
          if (!command) return Reflect.apply(target.query, target, args);

          const run = async (): Promise<QueryResult> => {
            if (command === 'BEGIN') return target.query(`SAVEPOINT ${name}`);
            if (command === 'ROLLBACK') await target.query(`ROLLBACK TO SAVEPOINT ${name}`);
            return target.query(`RELEASE SAVEPOINT ${name}`);
          };
          const callback = args[args.length - 1];
          if (typeof callback === 'function') {
            void run().then(result => callback(null, result), error => callback(error));
            return;
          }
          return run();
        };
      }
      const value = Reflect.get(target, property, target);
      return typeof value === 'function' ? value.bind(target) : value;
    },
  });
}

export const pool: pg.Pool = new Proxy(databasePool, {
  get(target, property) {
    if (property === 'query') {
      return (...args: unknown[]) => {
        const client = transactionClient.getStore() ?? target;
        return Reflect.apply(client.query, client, args);
      };
    }
    if (property === 'connect') {
      return (...args: unknown[]) => {
        const client = transactionClient.getStore();
        if (!client) return Reflect.apply(target.connect, target, args);
        const scopedClient = savepointClient(client);
        const callback = args[0];
        if (typeof callback === 'function') {
          queueMicrotask(() => callback(undefined, scopedClient, scopedClient.release));
          return;
        }
        return Promise.resolve(scopedClient);
      };
    }
    const value = Reflect.get(target, property, target);
    return typeof value === 'function' ? value.bind(target) : value;
  },
});

export async function withDatabaseTransaction<T>(work: (client: PoolClient) => Promise<T>): Promise<T> {
  const existing = transactionClient.getStore();
  const client = existing ? savepointClient(existing) : await databasePool.connect();
  let discard = false;
  try {
    await client.query('BEGIN');
    return await transactionClient.run(existing ?? client, async () => {
      const result = await work(client);
      await client.query('COMMIT');
      return result;
    });
  } catch (error) {
    try {
      await client.query('ROLLBACK');
    } catch {
      discard = true;
    }
    throw error;
  } finally {
    if (!existing) client.release(discard);
  }
}

export async function runWorkspaceTransaction<T>(workspaceId: string, work: () => Promise<T>): Promise<T> {
  const client = await databasePool.connect();
  try {
    await client.query('BEGIN');
    await client.query("SELECT set_config('casebee.workspace_id', $1, true)", [workspaceId]);
    const result = await transactionClient.run(client, work);
    await client.query('COMMIT');
    return result;
  } catch (error) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}

export async function checkDatabase() {
  const startedAt = Date.now();
  await pool.query('SELECT 1');
  return {status: 'connected', latencyMs: Date.now() - startedAt};
}

const workspaceRlsTables = [
  'customers', 'cases', 'messages', 'message_reply_status_history', 'message_exclusion_rules', 'alerts',
  'ai_extractions', 'ai_review_items', 'ai_review_history', 'rag_examples', 'business_profiles',
  'business_risk_scores', 'business_verification_attempts', 'gmail_skipped_messages', 'platform_connections',
  'line_webhook_events', 'customer_identity_links', 'case_message_links', 'cross_platform_link_history',
];

function workspaceDatabaseError(error: unknown) {
  const code = error && typeof error === 'object' && 'code' in error ? error.code : undefined;
  if (code === '28P01' || code === '28000') return 'Database authentication failed (' + code + '). Check the API role and password in DATABASE_URL';
  if (code === '42501') return 'Database denied the Workspace catalog query (42501)';
  if (code === '3D000') return 'Database in DATABASE_URL does not exist (3D000)';
  if (error instanceof Error) {
    if (/client password must be (a string|a non-empty string)/.test(error.message)) return 'Database password missing from DATABASE_URL';
    if (/connection timeout|timeout exceeded when trying to connect/i.test(error.message)) return 'Timed out connecting to the database';
  }
  const connectionErrorCodes = [
    'ECONNREFUSED', 'ECONNRESET', 'EHOSTUNREACH', 'ENETUNREACH', 'ENOTFOUND', 'EAI_AGAIN', 'ETIMEDOUT',
    'ERR_TLS_CERT_ALTNAME_INVALID', 'CERT_HAS_EXPIRED', 'DEPTH_ZERO_SELF_SIGNED_CERT',
    'SELF_SIGNED_CERT_IN_CHAIN', 'UNABLE_TO_VERIFY_LEAF_SIGNATURE', 'UNABLE_TO_GET_ISSUER_CERT_LOCALLY',
  ];
  if (typeof code === 'string' && (connectionErrorCodes.includes(code) || /^[0-9A-Z]{5}$/.test(code))) {
    return 'Workspace database check failed (' + code + ')';
  }
  // Driver messages may contain connection details. Report only classified failures.
  return 'Workspace database check failed before the security requirements could be verified';
}

let workspaceSecurityCheck: Promise<string | null> | null = null;
function workspaceSecurityFailure() {
  return workspaceSecurityCheck ??= pool.query<{role_status: string | null; rls_count: number}>(`
    SELECT
      (SELECT CASE
         WHEN role.rolsuper IS TRUE THEN 'superuser'
         WHEN role.rolbypassrls IS TRUE THEN 'bypassrls'
         WHEN role.rolsuper IS FALSE AND role.rolbypassrls IS FALSE THEN 'safe'
         ELSE 'invalid'
       END FROM pg_catalog.pg_roles AS role
       WHERE role.oid = pg_catalog.to_regrole(pg_catalog.quote_ident(current_user))::pg_catalog.oid) AS role_status,
      (SELECT COUNT(*)::int FROM pg_catalog.pg_class
       WHERE relnamespace = pg_catalog.to_regnamespace('public') AND relname::text = ANY($1::text[])
         AND relkind IN ('r', 'p') AND relrowsecurity AND relforcerowsecurity) AS rls_count
  `, [workspaceRlsTables]).then(({rows: [result]}) => {
    if (result?.role_status === 'superuser') return 'Effective database role is a superuser';
    if (result?.role_status === 'bypassrls') return 'Effective database role has BYPASSRLS';
    if (result?.role_status === null) return 'Effective database role was not found in pg_catalog.pg_roles';
    if (result?.role_status !== 'safe') return 'Workspace database check returned an invalid role status';
    if (!Number.isInteger(result.rls_count)) return 'Workspace database check returned an invalid RLS count';
    if (result.rls_count !== workspaceRlsTables.length) {
      return 'Workspace RLS is enabled and forced on ' + result.rls_count + '/' + workspaceRlsTables.length + ' required tables in the configured database';
    }
    return null;
  }).catch(workspaceDatabaseError);
}

export async function hasWorkspaceSecurity() {
  return (await workspaceSecurityFailure()) === null;
}

export async function assertWorkspaceSecurity() {
  const failure = await workspaceSecurityFailure();
  if (failure) throw new Error('Login-only Workspace startup check: ' + failure);
}

export async function assertGmailOAuthStateSecurity() {
  const {rows: [result]} = await pool.query<{status: string}>(`
    SELECT CASE WHEN c.relrowsecurity AND c.relforcerowsecurity AND EXISTS (
      SELECT 1 FROM pg_catalog.pg_policy p
      WHERE p.polrelid = c.oid AND p.polname = 'workspace_isolation_integration_oauth_states'
    ) AND EXISTS (
      SELECT 1 FROM pg_catalog.pg_attribute a
      WHERE a.attrelid = pg_catalog.to_regclass('public.platform_connections')
        AND a.attname = 'gmail_sync_cursor' AND NOT a.attisdropped
    ) THEN 'ready' ELSE 'missing' END AS status
    FROM pg_catalog.pg_class c
    WHERE c.oid = pg_catalog.to_regclass('public.integration_oauth_states')
  `);
  if (result?.status !== 'ready') throw new Error('Gmail Workspace requires OAuth state RLS and the Gmail sync cursor from Migration 012');
}

export async function assertLineWorkspaceSecurity() {
  const {rows: [result]} = await pool.query<{ready: boolean}>(`
    SELECT has_function_privilege(to_regprocedure('public.lookup_line_webhook_route(text)'), 'EXECUTE')
      AND has_function_privilege(to_regprocedure('public.update_line_webhook_route(text,text,text)'), 'EXECUTE')
      AND has_table_privilege('public.line_webhook_events', 'SELECT')
      AND has_table_privilege('public.line_webhook_events', 'INSERT')
      AND has_table_privilege('public.line_webhook_events', 'UPDATE')
      AND NOT has_table_privilege('public.line_webhook_events', 'DELETE,TRUNCATE,REFERENCES,TRIGGER')
      AND has_sequence_privilege('public.line_webhook_events_id_seq', 'USAGE')
      AND NOT has_table_privilege('public.integration_connection_routes', 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER') AS ready
  `);
  if (result?.ready !== true) throw new Error('LINE Workspace requires Migration 013 and scoped webhook privileges');
}

let platformSecurityCheck: Promise<boolean> | null = null;
export function hasPlatformSecurity() {
  platformSecurityCheck ??= pool.query(`
    SELECT
      to_regclass('public.integration_oauth_states') IS NOT NULL AS oauth_states,
      to_regclass('public.integration_connection_routes') IS NOT NULL AS routes,
      to_regclass('public.integration_sync_jobs') IS NOT NULL AS jobs,
      EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name='platform_connections' AND column_name='access_token_encrypted') AS encrypted_tokens,
      EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name='gmail_skipped_messages' AND column_name='connection_id') AS skipped_connection
  `).then((result) => Object.values(result.rows[0] ?? {}).every((value) => value === true)).catch(() => false);
  return platformSecurityCheck;
}
