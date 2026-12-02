import {createHash, randomUUID} from 'node:crypto';
import {pool, withDatabaseTransaction} from '../db/pool.js';

export interface AuthUser {
  id: string;
  provider: string;
  providerSubject: string;
  email: string | null;
  displayName: string;
  workspaceId: string;
}

export interface AuthSession extends AuthUser {
  expiresAt: string;
}

const hash = (value: string) => createHash('sha256').update(value).digest('hex');

function mapAuthUser(row: Record<string, unknown>): AuthUser {
  return {
    id: String(row.user_id),
    provider: String(row.identity_provider),
    providerSubject: String(row.provider_subject),
    email: row.email ? String(row.email) : null,
    displayName: String(row.display_name),
    workspaceId: String(row.workspace_id),
  };
}

export async function upsertUserWithPrivateWorkspace(input: {provider: string; providerSubject: string; email?: string | null; displayName: string}) {
  return withDatabaseTransaction(async () => {
    const userResult = await pool.query(
      `INSERT INTO users(id, identity_provider, provider_subject, email, display_name)
       VALUES ($1, $2, $3, $4, $5)
       ON CONFLICT (identity_provider, provider_subject) DO UPDATE SET
         email = EXCLUDED.email,
         display_name = EXCLUDED.display_name,
         updated_at = now()
       RETURNING *`,
      [`user-${randomUUID()}`, input.provider, input.providerSubject, input.email ?? null, input.displayName.trim().slice(0, 200) || 'CaseBee 使用者'],
    );
    const user = userResult.rows[0];
    const workspaceResult = await pool.query(
      `INSERT INTO workspaces(id, owner_user_id) VALUES ($1, $2)
       ON CONFLICT (owner_user_id) DO UPDATE SET owner_user_id = EXCLUDED.owner_user_id
       RETURNING *`,
      [`workspace-${randomUUID()}`, user.id],
    );
    return mapAuthUser({...user, user_id: user.id, workspace_id: workspaceResult.rows[0].id});
  });
}

export async function createSession(userId: string, rawSessionId: string, expiresAt: Date) {
  await pool.query(
    'INSERT INTO sessions(id_hash, user_id, expires_at) VALUES ($1, $2, $3)',
    [hash(rawSessionId), userId, expiresAt.toISOString()],
  );
}

export async function findSession(rawSessionId: string): Promise<AuthSession | null> {
  const result = await pool.query(
    `SELECT s.expires_at, u.id AS user_id, u.identity_provider, u.provider_subject, u.email, u.display_name, w.id AS workspace_id
     FROM sessions s JOIN users u ON u.id=s.user_id JOIN workspaces w ON w.owner_user_id=u.id
     WHERE s.id_hash=$1 AND s.revoked_at IS NULL AND s.expires_at > now()`,
    [hash(rawSessionId)],
  );
  return result.rows[0] ? {...mapAuthUser(result.rows[0]), expiresAt: new Date(String(result.rows[0].expires_at)).toISOString()} : null;
}

export async function revokeSession(rawSessionId: string) {
  await pool.query('UPDATE sessions SET revoked_at=now() WHERE id_hash=$1 AND revoked_at IS NULL', [hash(rawSessionId)]);
}

export async function saveOAuthState(input: {state: string; nonce: string; codeVerifier: string; expiresAt: Date}) {
  await pool.query(
    `INSERT INTO auth_oauth_states(state_hash, nonce_hash, code_verifier_hash, expires_at)
     VALUES ($1, $2, $3, $4)`,
    [hash(input.state), hash(input.nonce), hash(input.codeVerifier), input.expiresAt.toISOString()],
  );
}

export async function consumeOAuthState(state: string) {
  const result = await pool.query(
    `DELETE FROM auth_oauth_states WHERE state_hash=$1 AND expires_at > now()
     RETURNING nonce_hash, code_verifier_hash`,
    [hash(state)],
  );
  return result.rows[0] ? {nonceHash: String(result.rows[0].nonce_hash), codeVerifierHash: String(result.rows[0].code_verifier_hash)} : null;
}

export {hash as hashAuthSecret};
