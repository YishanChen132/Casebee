import {randomUUID} from 'node:crypto';
import {pool} from '../db/pool.js';
import {decryptSecret, encryptSecret} from '../services/secretCrypto.js';

export interface GmailSyncCursor {
  query: string;
  pageToken: string;
}

export interface PlatformConnectionRecord {
  id: string;
  platform: string;
  accountEmail: string | null;
  accessToken: string | null;
  refreshToken: string | null;
  scope: string | null;
  tokenType: string | null;
  expiryDate: number | null;
  lastSyncedAt: string | null;
  providerAccountSubject: string | null;
  channelSecret: string | null;
  lastError: string | null;
  disabledAt: string | null;
  gmailSyncCursor: GmailSyncCursor | null;
}

function mapConnection(row: Record<string, unknown>): PlatformConnectionRecord {
  const cursor = row.gmail_sync_cursor as Partial<GmailSyncCursor> | null | undefined;
  return {
    id: String(row.id),
    platform: String(row.platform),
    accountEmail: row.account_email ? String(row.account_email) : null,
    accessToken: decryptSecret(row.access_token_encrypted ? String(row.access_token_encrypted) : null),
    refreshToken: decryptSecret(row.refresh_token_encrypted ? String(row.refresh_token_encrypted) : null),
    scope: row.scope ? String(row.scope) : null,
    tokenType: row.token_type ? String(row.token_type) : null,
    expiryDate: row.expiry_date === null ? null : Number(row.expiry_date),
    lastSyncedAt: row.last_synced_at ? new Date(String(row.last_synced_at)).toISOString() : null,
    providerAccountSubject: row.provider_account_subject ? String(row.provider_account_subject) : null,
    channelSecret: decryptSecret(row.channel_secret_encrypted ? String(row.channel_secret_encrypted) : null),
    lastError: row.last_error ? String(row.last_error) : null,
    disabledAt: row.disabled_at ? new Date(String(row.disabled_at)).toISOString() : null,
    gmailSyncCursor: typeof cursor?.query === 'string' && typeof cursor?.pageToken === 'string' && cursor.pageToken
      ? {query: cursor.query, pageToken: cursor.pageToken} : null,
  };
}

export async function getPlatformConnection(platform: string, providerAccountSubject?: string, activeOnly = false): Promise<PlatformConnectionRecord | null> {
  const result = await pool.query(`SELECT * FROM platform_connections WHERE platform = $1
    ${activeOnly ? 'AND disabled_at IS NULL' : ''}
    ${providerAccountSubject ? 'AND provider_account_subject = $2' : ''} ORDER BY updated_at DESC LIMIT 1`, providerAccountSubject ? [platform, providerAccountSubject] : [platform]);
  return result.rows[0] ? mapConnection(result.rows[0]) : null;
}

export async function getPlatformConnections(platform: string) {
  const result = await pool.query('SELECT * FROM platform_connections WHERE platform = $1 ORDER BY updated_at DESC', [platform]);
  return result.rows.map(mapConnection);
}

export async function getPlatformConnectionById(id: string) {
  const result = await pool.query('SELECT * FROM platform_connections WHERE id=$1 LIMIT 1', [id]);
  return result.rows[0] ? mapConnection(result.rows[0]) : null;
}

export async function upsertPlatformConnection(input: {
  platform: string;
  accountEmail?: string | null;
  accessToken?: string | null;
  refreshToken?: string | null;
  scope?: string | null;
  tokenType?: string | null;
  expiryDate?: number | null;
  providerAccountSubject?: string | null;
  channelSecret?: string | null;
}) {
  const result = await pool.query(
    `INSERT INTO platform_connections (id, platform, account_email, access_token_encrypted, refresh_token_encrypted, channel_secret_encrypted, scope, token_type, expiry_date, provider_account_subject)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
     ON CONFLICT (workspace_id, platform, provider_account_subject)
       WHERE workspace_id IS NOT NULL AND provider_account_subject IS NOT NULL DO UPDATE SET
       account_email = COALESCE(EXCLUDED.account_email, platform_connections.account_email),
        access_token_encrypted = COALESCE(EXCLUDED.access_token_encrypted, platform_connections.access_token_encrypted),
        refresh_token_encrypted = COALESCE(EXCLUDED.refresh_token_encrypted, platform_connections.refresh_token_encrypted),
        channel_secret_encrypted = COALESCE(EXCLUDED.channel_secret_encrypted, platform_connections.channel_secret_encrypted),
        scope = COALESCE(EXCLUDED.scope, platform_connections.scope),
        token_type = COALESCE(EXCLUDED.token_type, platform_connections.token_type),
        expiry_date = COALESCE(EXCLUDED.expiry_date, platform_connections.expiry_date),
        disabled_at = NULL,
        updated_at = now()
     RETURNING *`,
    [
      `connection-${randomUUID()}`,
      input.platform,
      input.accountEmail ?? null,
      encryptSecret(input.accessToken),
      encryptSecret(input.refreshToken),
      encryptSecret(input.channelSecret),
      input.scope ?? null,
      input.tokenType ?? null,
      input.expiryDate ?? null,
      input.providerAccountSubject ?? null,
    ],
  );

  return mapConnection(result.rows[0]);
}

export async function markPlatformSynced(connectionId: string, gmailCursor?: GmailSyncCursor | null) {
  const params = gmailCursor === undefined ? [connectionId] : [connectionId, gmailCursor];
  const result = await pool.query(`UPDATE platform_connections
    SET last_synced_at = now(), last_error = NULL, updated_at = now()
    ${gmailCursor === undefined ? '' : ', gmail_sync_cursor = $2'}
    WHERE id = $1 RETURNING *`, params);
  return result.rows[0] ? mapConnection(result.rows[0]) : null;
}

export async function disableGmailConnections(exceptId: string | null = null) {
  await pool.query(`UPDATE platform_connections
    SET access_token_encrypted = NULL, refresh_token_encrypted = NULL, access_token = NULL, refresh_token = NULL,
        expiry_date = NULL, last_error = NULL, gmail_sync_cursor = NULL, disabled_at = now(), updated_at = now()
    WHERE platform = 'Gmail' AND disabled_at IS NULL AND id IS DISTINCT FROM $1`, [exceptId]);
}

export async function markPlatformError(connectionId: string, error: string) {
  const result = await pool.query('UPDATE platform_connections SET last_error = $2, updated_at = now() WHERE id = $1 RETURNING *', [connectionId, error.slice(0, 500)]);
  return result.rows[0] ? mapConnection(result.rows[0]) : null;
}
