import {randomUUID} from 'node:crypto';
import {pool} from '../db/pool.js';
import {hashAuthSecret} from './authRepository.js';
import {encryptSecret} from '../services/secretCrypto.js';

export async function saveIntegrationOAuthState(input: {state: string; provider: string; userId: string; workspaceId: string; codeVerifier: string; expiresAt: Date}) {
  await pool.query(`INSERT INTO integration_oauth_states(state_hash,provider,user_id,workspace_id,code_verifier_hash,expires_at)
    VALUES ($1,$2,$3,$4,$5,$6)`, [hashAuthSecret(input.state), input.provider, input.userId, input.workspaceId, hashAuthSecret(input.codeVerifier), input.expiresAt.toISOString()]);
}

export async function consumeIntegrationOAuthState(input: {state: string; provider: string; userId: string; workspaceId: string; codeVerifier: string}) {
  const result = await pool.query(`DELETE FROM integration_oauth_states
    WHERE state_hash=$1 AND provider=$2 AND user_id=$3 AND workspace_id=$4 AND expires_at>now()
    AND code_verifier_hash=$5 RETURNING state_hash`, [hashAuthSecret(input.state), input.provider, input.userId, input.workspaceId, hashAuthSecret(input.codeVerifier)]);
  return result.rowCount === 1;
}

export async function clearGmailOAuthStates(workspaceId: string) {
  await pool.query("DELETE FROM integration_oauth_states WHERE workspace_id = $1 AND provider = 'Gmail'", [workspaceId]);
}

export async function upsertIntegrationRoute(input: {connectionId: string; provider: string; externalAccountSubject: string; workspaceId: string; channelSecret?: string | null; active?: boolean}) {
  const existing = await pool.query('SELECT workspace_id,connection_id,active FROM integration_connection_routes WHERE provider=$1 AND external_account_subject=$2 FOR UPDATE', [input.provider, input.externalAccountSubject]);
  if (existing.rows[0]?.active && (String(existing.rows[0].workspace_id) !== input.workspaceId || String(existing.rows[0].connection_id) !== input.connectionId)) throw new Error('Integration account is already connected to another workspace');
  const active = input.active ?? true;
  await pool.query(`INSERT INTO integration_connection_routes(connection_id,provider,external_account_subject,workspace_id,channel_secret_encrypted,active)
    VALUES ($1,$2,$3,$4,$5,$6)
    ON CONFLICT (provider,external_account_subject) DO UPDATE SET connection_id=EXCLUDED.connection_id,workspace_id=EXCLUDED.workspace_id,channel_secret_encrypted=COALESCE(EXCLUDED.channel_secret_encrypted,integration_connection_routes.channel_secret_encrypted),active=EXCLUDED.active`, [input.connectionId, input.provider, input.externalAccountSubject, input.workspaceId, encryptSecret(input.channelSecret), active]);
  await pool.query(`INSERT INTO integration_sync_jobs(connection_id,provider,workspace_id,enabled)
    VALUES ($1,$2,$3,$4) ON CONFLICT (connection_id) DO UPDATE SET enabled=EXCLUDED.enabled,workspace_id=EXCLUDED.workspace_id`, [input.connectionId, input.provider, input.workspaceId, active]);
}

export async function findIntegrationRoute(provider: string, externalAccountSubject: string, includeInactive = false) {
  const result = await pool.query(`SELECT connection_id,workspace_id,provider,external_account_subject,channel_secret_encrypted FROM integration_connection_routes
    WHERE provider=$1 AND external_account_subject=$2 ${includeInactive ? '' : 'AND active'}`, [provider, externalAccountSubject]);
  return result.rows[0] ? {connectionId: String(result.rows[0].connection_id), workspaceId: String(result.rows[0].workspace_id), provider: String(result.rows[0].provider), externalAccountSubject: String(result.rows[0].external_account_subject), channelSecretEncrypted: result.rows[0].channel_secret_encrypted ? String(result.rows[0].channel_secret_encrypted) : null} : null;
}

export async function activateIntegrationRoute(connectionId: string) {
  await pool.query('UPDATE integration_connection_routes SET active=true WHERE connection_id=$1', [connectionId]);
  await pool.query('UPDATE integration_sync_jobs SET enabled=true WHERE connection_id=$1', [connectionId]);
}

export async function listSyncJobs(provider: string) {
  const result = await pool.query(`SELECT connection_id,workspace_id,provider FROM integration_sync_jobs
    WHERE provider=$1 AND enabled=true AND next_run_at<=now() ORDER BY next_run_at LIMIT 100`, [provider]);
  return result.rows.map((row) => ({connectionId: String(row.connection_id), workspaceId: String(row.workspace_id), provider: String(row.provider)}));
}

export async function markSyncJobStarted(connectionId: string) {
  await pool.query('UPDATE integration_sync_jobs SET last_started_at=now(),attempts=attempts+1 WHERE connection_id=$1', [connectionId]);
}

export async function markSyncJobFinished(connectionId: string, error?: string) {
  await pool.query(`UPDATE integration_sync_jobs SET last_finished_at=now(),last_error=$2,next_run_at=now()+interval '60 seconds' WHERE connection_id=$1`, [connectionId, error?.slice(0, 500) ?? null]);
}

export function integrationStateCookie(state: string, codeVerifier: string) {
  return {state, codeVerifier};
}

export function integrationId() { return `integration-${randomUUID()}`; }
