import {createHash} from 'node:crypto';
import {pool, withDatabaseTransaction} from '../db/pool.js';
import {mapCustomer} from './mappers.js';
import type {NormalizedLineEvent} from '../services/lineService.js';

export function lineThreadId(connectionId: string, kind: string, externalConversationId: string) {
  return JSON.stringify(['LINE', connectionId, kind, externalConversationId]);
}

export async function persistLineWebhook(channelId: string, events: NormalizedLineEvent[]) {
  return withDatabaseTransaction(async () => {
    const id = `line-${createHash('sha256').update(channelId).digest('hex').slice(0, 32)}`;
    const connection = await pool.query(`INSERT INTO platform_connections(id,platform,external_account_id)
      VALUES ($1,'LINE',$2) ON CONFLICT(platform) DO UPDATE SET updated_at=platform_connections.updated_at
      WHERE platform_connections.external_account_id=EXCLUDED.external_account_id RETURNING id`, [id, channelId]);
    if (!connection.rows[0]) throw new Error('LINE_CONNECTION_MISMATCH');
    const connectionId = String(connection.rows[0].id);
    let acceptedCount = 0;
    for (const event of events) {
      const inserted = await pool.query(`INSERT INTO line_webhook_events
        (connection_id,external_event_id,external_message_id,event_type,conversation_type,external_conversation_id,sender_id,text_content,event_timestamp,status,last_error)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) ON CONFLICT DO NOTHING RETURNING id`,
      [connectionId, event.eventId, event.messageId, event.eventType, event.conversationType, event.conversationId, event.senderId, event.text, event.timestamp, event.reason ? 'ignored' : 'received', event.reason]);
      if (inserted.rowCount) acceptedCount++;
      else await pool.query(`UPDATE line_webhook_events SET next_attempt_at=now() WHERE connection_id=$1
        AND (external_event_id=$2 OR external_message_id=$3) AND status='failed'`, [connectionId, event.eventId, event.messageId]);
    }
    return {connectionId, receivedCount: events.length, acceptedCount, duplicateCount: events.length - acceptedCount};
  });
}

export async function persistLineWebhookForConnection(connectionId: string, events: NormalizedLineEvent[]) {
  let acceptedCount = 0;
  for (const event of events) {
    const inserted = await pool.query(`INSERT INTO line_webhook_events
      (connection_id,external_event_id,external_message_id,event_type,conversation_type,external_conversation_id,sender_id,text_content,event_timestamp,status,last_error)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) ON CONFLICT DO NOTHING RETURNING id`,
    [connectionId, event.eventId, event.messageId, event.eventType, event.conversationType, event.conversationId, event.senderId, event.text, event.timestamp, event.reason ? 'ignored' : 'received', event.reason]);
    if (inserted.rowCount) acceptedCount++;
    else await pool.query(`UPDATE line_webhook_events SET next_attempt_at=now() WHERE connection_id=$1
      AND (external_event_id=$2 OR external_message_id=$3) AND status='failed'`, [connectionId, event.eventId, event.messageId]);
  }
  return {connectionId, receivedCount: events.length, acceptedCount, duplicateCount: events.length - acceptedCount};
}

export async function lookupLineWebhookRoute(destination: string) {
  const {rows: [route]} = await pool.query<{
    connection_id: string; workspace_id: string; channel_secret_encrypted: string; active: boolean;
  }>('SELECT * FROM public.lookup_line_webhook_route($1)', [destination]);
  return route;
}

export async function updateLineWebhookRoute(connectionId: string, destination: string, operation: 'register' | 'verify' | 'disconnect') {
  const {rows: [result]} = await pool.query<{updated: boolean}>(
    'SELECT public.update_line_webhook_route($1, $2, $3) AS updated', [connectionId, destination, operation],
  );
  return result.updated;
}

export async function lockLineConnection(key: string) {
  await pool.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [key]);
}

export async function disableWorkspaceLineConnection(connectionId: string) {
  await pool.query(`UPDATE platform_connections SET access_token_encrypted=NULL, channel_secret_encrypted=NULL,
    access_token=NULL, disabled_at=now(), updated_at=now() WHERE id=$1 AND platform='LINE'`, [connectionId]);
}

export async function workspaceLineInbox(connectionId: string) {
  const {rows} = await pool.query<{id: string; ready: boolean}>(`SELECT id, next_attempt_at<=now() AS ready
    FROM line_webhook_events WHERE connection_id=$1 AND status IN ('received','failed') ORDER BY id LIMIT 101`, [connectionId]);
  return rows;
}

export async function findLineConnection(channelId: string) {
  const result = await pool.query("SELECT id FROM platform_connections WHERE platform='LINE' AND external_account_id=$1", [channelId]);
  return result.rows[0] ? String(result.rows[0].id) : null;
}

export async function findOrCreateLineCustomer(connectionId: string, senderId: string, displayName: string) {
  const result = await pool.query(`INSERT INTO customers(id,name,platform,contact_handle,connection_id,external_sender_id)
    VALUES ($1,$2,'LINE',$3,$4,$5) ON CONFLICT(connection_id,external_sender_id)
    DO UPDATE SET last_contact_at=now(),updated_at=now() RETURNING *`,
  [`line-customer-${createHash('sha256').update(JSON.stringify([connectionId, senderId])).digest('hex')}`, displayName, senderId, connectionId, senderId]);
  return mapCustomer(result.rows[0]);
}

export async function pendingLineEventIds(connectionId: string, limit: number) {
  const result = await pool.query(`SELECT e.id FROM line_webhook_events e WHERE e.connection_id=$1
    AND e.status IN ('received','failed') AND e.next_attempt_at<=now()
    AND NOT EXISTS (SELECT 1 FROM line_webhook_events earlier WHERE earlier.connection_id=e.connection_id
      AND earlier.conversation_type IS NOT DISTINCT FROM e.conversation_type
      AND earlier.external_conversation_id IS NOT DISTINCT FROM e.external_conversation_id
      AND earlier.id<e.id AND earlier.status IN ('received','failed')) ORDER BY e.id LIMIT $2`, [connectionId, limit]);
  return result.rows.map((row) => String(row.id));
}
