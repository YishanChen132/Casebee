import {createHash, createHmac, timingSafeEqual} from 'node:crypto';
import type {LineIntegrationStatus, MessageEvent} from '@casebee/shared';
import {pool, withDatabaseTransaction} from '../db/pool.js';
import {findLatestCaseIdByThreadId, createMessage} from '../repositories/messagesRepository.js';
import {findLineConnection, findOrCreateLineCustomer, lineThreadId, pendingLineEventIds, persistLineWebhook, persistLineWebhookForConnection} from '../repositories/lineRepository.js';
import {activateIntegrationRoute, findIntegrationRoute, upsertIntegrationRoute} from '../repositories/integrationRepository.js';
import {getPlatformConnectionById, getPlatformConnection, upsertPlatformConnection} from '../repositories/platformConnectionsRepository.js';
import {decryptSecret} from './secretCrypto.js';
import {runWorkspaceTransaction} from '../db/pool.js';
import {preprocessEmail} from './emailPreprocessor.js';
import {classifyPreparedMessage} from './messageClassifier.js';
import {importMessage} from './messageImportService.js';

export interface LineConfig {channelId: string; channelSecret: string; accessToken?: string}
export interface NormalizedLineEvent {
  eventId: string; messageId: string | null; eventType: string;
  conversationType: 'user' | 'group' | 'room' | null; conversationId: string | null;
  senderId: string | null; text: string | null; timestamp: string | null; reason: string | null;
}
export class LineWebhookError extends Error {
  constructor(public statusCode: number, public code: string) {super(code);}
}

export function getLineConfig(): LineConfig {
  const channelId = process.env.LINE_CHANNEL_ID?.trim() ?? '';
  const channelSecret = process.env.LINE_CHANNEL_SECRET?.trim() ?? '';
  if (!channelId || !channelSecret) throw new LineWebhookError(503, 'LINE_NOT_CONFIGURED');
  return {channelId, channelSecret, accessToken: process.env.LINE_CHANNEL_ACCESS_TOKEN};
}

// Selectively ported from t112ab0019-alt/Casebee feb88d1 lineService.ts.
// Preserve HMAC/constant-time comparison, but never bypass missing credentials.
export function verifyLineSignature(rawBody: Buffer, signature: string | undefined, channelSecret = process.env.LINE_CHANNEL_SECRET ?? '') {
  if (!channelSecret || !signature) return false;
  const expected = Buffer.from(createHmac('sha256', channelSecret).update(rawBody).digest('base64'), 'utf8');
  const actual = Buffer.from(signature, 'utf8');
  return expected.length === actual.length && timingSafeEqual(expected, actual);
}

function identifier(value: unknown): value is string {
  return typeof value === 'string' && /^[A-Za-z0-9_-]{1,256}$/.test(value);
}

export function normalizeLineEvent(input: unknown): NormalizedLineEvent {
  const raw = input && typeof input === 'object' ? input as Record<string, any> : {};
  const eventId = identifier(raw.webhookEventId) ? raw.webhookEventId : `invalid-${createHash('sha256').update(JSON.stringify(input) ?? 'null').digest('hex')}`;
  const result: NormalizedLineEvent = {eventId, messageId: null, eventType: typeof raw.type === 'string' && /^[A-Za-z0-9_.:-]{1,64}$/.test(raw.type) ? raw.type : 'invalid', conversationType: null, conversationId: null, senderId: null, text: null, timestamp: null, reason: null};
  if (!identifier(raw.webhookEventId)) return {...result, reason: 'missing_event_id'};
  // Retain the teammate's text-event predicate; validate all mapped fields before use.
  if (raw.type !== 'message' || raw.message?.type !== 'text') return {...result, reason: 'unsupported_event_type'};
  const source = raw.source;
  const kind = source?.type;
  if (!['user', 'group', 'room'].includes(kind)) return {...result, reason: 'invalid_source_type'};
  const conversationId = kind === 'user' ? source.userId : kind === 'group' ? source.groupId : source.roomId;
  if (!identifier(conversationId) || !identifier(source.userId)) return {...result, reason: 'missing_conversation_or_sender'};
  if (!identifier(raw.message.id)) return {...result, reason: 'missing_message_id'};
  if (typeof raw.message.text !== 'string' || !raw.message.text.trim() || raw.message.text.includes('\u0000') || raw.message.text.length > 10000) return {...result, reason: 'invalid_text'};
  if (typeof raw.timestamp !== 'number' || !Number.isSafeInteger(raw.timestamp) || raw.timestamp < 0 || raw.timestamp > 253402300799999) return {...result, reason: 'invalid_timestamp'};
  return {...result, messageId: raw.message.id, conversationType: kind, conversationId, senderId: source.userId, text: raw.message.text.trim(), timestamp: new Date(raw.timestamp).toISOString()};
}

export async function acceptLineWebhook(rawBody: Buffer, signature: string | undefined, config = getLineConfig()) {
  if (!config.channelId || !config.channelSecret) throw new LineWebhookError(503, 'LINE_NOT_CONFIGURED');
  if (!verifyLineSignature(rawBody, signature, config.channelSecret)) throw new LineWebhookError(401, 'INVALID_LINE_SIGNATURE');
  let body;
  try {body = JSON.parse(rawBody.toString('utf8'));} catch {throw new LineWebhookError(400, 'INVALID_LINE_JSON');}
  if (!body || !Array.isArray(body.events) || body.events.length > 100) throw new LineWebhookError(400, 'INVALID_LINE_ENVELOPE');
  const events = body.events.map((event: unknown, index: number) => {
    try {return normalizeLineEvent(event);}
    catch {
      return {...normalizeLineEvent(null), eventId: `invalid-${createHash('sha256').update(rawBody).update(`:${index}`).digest('hex')}`, reason: 'invalid_event'};
    }
  });
  return persistLineWebhook(config.channelId, events);
}

export async function acceptWorkspaceLineWebhook(rawBody: Buffer, signature: string | undefined) {
  let envelope: any;
  try {envelope = JSON.parse(rawBody.toString('utf8'));} catch {throw new LineWebhookError(400, 'INVALID_LINE_JSON');}
  const destination = typeof envelope?.destination === 'string' ? envelope.destination : '';
  if (!destination) throw new LineWebhookError(400, 'LINE_DESTINATION_REQUIRED');
  const route = await findIntegrationRoute('LINE', destination, true);
  if (!route?.channelSecretEncrypted) throw new LineWebhookError(401, 'UNKNOWN_LINE_DESTINATION');
  if (!verifyLineSignature(rawBody, signature, decryptSecret(route.channelSecretEncrypted) ?? '')) throw new LineWebhookError(401, 'INVALID_LINE_SIGNATURE');
  if (!Array.isArray(envelope.events) || envelope.events.length > 100) throw new LineWebhookError(400, 'INVALID_LINE_ENVELOPE');
  const events = envelope.events.map((event: unknown) => normalizeLineEvent(event));
  return runWorkspaceTransaction(route.workspaceId, async () => {
    const receipt = await persistLineWebhookForConnection(route.connectionId, events);
    await activateIntegrationRoute(route.connectionId);
    return receipt;
  });
}

export async function registerLineConnection(input: {workspaceId: string; channelId: string; channelSecret: string; accessToken: string}) {
  const response = await fetch('https://api.line.me/v2/bot/info', {headers: {Authorization: `Bearer ${input.accessToken}`}, signal: AbortSignal.timeout(8000)});
  if (!response.ok) throw new Error('LINE access token could not be verified');
  const info = await response.json() as {userId?: string};
  if (!info.userId) throw new Error('LINE bot identity could not be verified');
  return withDatabaseTransaction(async () => {
    const connection = await upsertPlatformConnection({platform: 'LINE', providerAccountSubject: input.channelId, accessToken: input.accessToken, channelSecret: input.channelSecret, accountEmail: info.userId});
    await upsertIntegrationRoute({connectionId: connection.id, provider: 'LINE', externalAccountSubject: input.channelId, workspaceId: input.workspaceId, channelSecret: input.channelSecret, active: false});
    return {id: connection.id, channelId: input.channelId, botUserId: info.userId};
  });
}

export async function getLineDisplayName(userId: string, config: LineConfig, source: {type: string; conversationId: string}) {
  if (!config.accessToken) return userId;
  // Port the existing optional bot profile lookup, with timeout and group/room endpoints.
  const path = source.type === 'user' ? `profile/${encodeURIComponent(userId)}`
    : `${source.type}/${encodeURIComponent(source.conversationId)}/member/${encodeURIComponent(userId)}`;
  try {
    const response = await fetch(`https://api.line.me/v2/bot/${path}`, {headers: {Authorization: `Bearer ${config.accessToken}`}, signal: AbortSignal.timeout(5000)});
    if (!response.ok) return userId;
    const profile = await response.json() as {displayName?: string};
    return typeof profile.displayName === 'string' && profile.displayName.trim() ? profile.displayName.trim().slice(0, 200) : userId;
  } catch {return userId;}
}

const nonCaseTypes = new Set(['system_notification', 'calendar_invite', 'newsletter', 'announcement']);

export async function processLineEvent(eventId: string, config: LineConfig) {
  try {
    return await withDatabaseTransaction(async () => {
      const connectionId = await findLineConnection(config.channelId);
      if (!connectionId) return 'unavailable';
      // One account is intentionally serialized; all repositories share this transaction.
      const lock = await pool.query('SELECT pg_try_advisory_xact_lock(hashtext($1)) AS acquired', [`line-mvp:${connectionId}`]);
      if (!lock.rows[0].acquired) return 'busy';
      const selected = await pool.query(`SELECT * FROM line_webhook_events WHERE id=$1 AND connection_id=$2
        AND status IN ('received','failed') AND next_attempt_at<=now() FOR UPDATE`, [eventId, connectionId]);
      const event = selected.rows[0];
      if (!event) return 'skipped';
      const blocked = await pool.query(`SELECT id FROM line_webhook_events WHERE connection_id=$1 AND conversation_type=$2
        AND external_conversation_id=$3 AND id<$4 AND status IN ('received','failed') LIMIT 1`, [connectionId, event.conversation_type, event.external_conversation_id, event.id]);
      if (blocked.rowCount) return 'blocked';
      const threadId = lineThreadId(connectionId, event.conversation_type, event.external_conversation_id);
      const classification = classifyPreparedMessage(preprocessEmail(event.text_content));
      const existingCaseId = await findLatestCaseIdByThreadId(threadId, {connectionId, platform: 'LINE'});
      const isCase = !nonCaseTypes.has(classification.type) && (classification.type !== 'unknown' || Boolean(existingCaseId));
      const senderName = await getLineDisplayName(event.sender_id, config, {type: event.conversation_type, conversationId: event.external_conversation_id});
      const origin: Pick<MessageEvent, 'connectionId' | 'externalMessageId' | 'externalEventId' | 'conversationType' | 'externalConversationId'> = {
        connectionId, externalMessageId: event.external_message_id, externalEventId: event.external_event_id,
        conversationType: event.conversation_type, externalConversationId: event.external_conversation_id,
      };
      const rawPayload = {classificationType: classification.type, classificationBucket: isCase ? 'CASE_RELATED' : nonCaseTypes.has(classification.type) ? 'NON_CASE' : 'UNCERTAIN'};
      let messageId: string;
      if (isCase) {
        const customer = await findOrCreateLineCustomer(connectionId, event.sender_id, senderName);
        const imported = await importMessage({...origin, platform: 'LINE', senderId: event.sender_id, senderName,
          text: event.text_content, timestamp: new Date(event.event_timestamp).toISOString(), threadId, customer, rawPayload});
        messageId = imported.message.id;
      } else {
        const message = await createMessage({...origin, platform: 'LINE', senderId: event.sender_id, senderName,
          text: event.text_content, timestamp: new Date(event.event_timestamp).toISOString(), threadId, rawPayload});
        messageId = message.id;
      }
      await pool.query("UPDATE line_webhook_events SET status='processed',message_id=$2,attempts=attempts+1,last_error=NULL,updated_at=now() WHERE id=$1", [eventId, messageId]);
      await pool.query("UPDATE platform_connections SET last_synced_at=now() WHERE id=$1", [connectionId]);
      return 'processed';
    });
  } catch {
    // Never persist provider responses, tokens or mail contents in operational error text.
    await pool.query(`UPDATE line_webhook_events SET status='failed',attempts=attempts+1,last_error='processing_failed',
      next_attempt_at=now()+make_interval(secs=>LEAST(300,5*(attempts+1))),updated_at=now()
      WHERE id=$1 AND connection_id=(SELECT id FROM platform_connections WHERE platform='LINE' AND external_account_id=$2)
      AND status IN ('received','failed')`, [eventId, config.channelId]);
    return 'failed';
  }
}

export async function processPendingLineEvents(config = getLineConfig(), limit = 20) {
  const connectionId = await findLineConnection(config.channelId);
  if (!connectionId) return [];
  const ids = await pendingLineEventIds(connectionId, Math.max(1, Math.min(100, limit)));
  const results = [];
  for (const eventId of ids) results.push({eventId, status: await processLineEvent(eventId, config)});
  return results;
}

export async function processPendingLineEventsForConnection(connectionId: string, config?: LineConfig, limit = 20) {
  const selected = await getPlatformConnectionById(connectionId);
  if (!selected || selected.platform !== 'LINE' || !selected.providerAccountSubject || !selected.channelSecret) return [];
  const resolved: LineConfig = {channelId: selected.providerAccountSubject, channelSecret: selected.channelSecret, accessToken: selected.accessToken ?? undefined};
  const ids = await pendingLineEventIds(connectionId, Math.max(1, Math.min(100, limit)));
  const results = [];
  for (const eventId of ids) results.push({eventId, status: await processLineEvent(eventId, resolved)});
  return results;
}

export async function getLineStatus(workspaceId?: string): Promise<LineIntegrationStatus> {
  if (workspaceId) {
    const connection = await getPlatformConnection('LINE');
    if (!connection) return {configured: false, channelId: null, connectionId: null, profileLookupConfigured: false, lastProcessedAt: null, pendingCount: 0, failedCount: 0};
    const status = await pool.query(`SELECT MAX(updated_at) FILTER (WHERE status='processed') AS last_processed,
      COUNT(*) FILTER (WHERE status='received')::int AS pending,COUNT(*) FILTER (WHERE status='failed')::int AS failed
      FROM line_webhook_events WHERE connection_id=$1`, [connection.id]);
    return {configured: true, channelId: connection.providerAccountSubject, connectionId: connection.id, profileLookupConfigured: Boolean(connection.accessToken), lastProcessedAt: status.rows[0].last_processed?.toISOString() ?? null, pendingCount: status.rows[0].pending, failedCount: status.rows[0].failed};
  }
  const channelId = process.env.LINE_CHANNEL_ID?.trim() || null;
  const configured = Boolean(channelId && process.env.LINE_CHANNEL_SECRET?.trim());
  const base = {configured, channelId, connectionId: null, profileLookupConfigured: Boolean(process.env.LINE_CHANNEL_ACCESS_TOKEN), lastProcessedAt: null, pendingCount: 0, failedCount: 0};
  if (!configured || !channelId) return base;
  const connectionId = await findLineConnection(channelId);
  if (!connectionId) return base;
  const status = await pool.query(`SELECT MAX(updated_at) FILTER (WHERE status='processed') AS last_processed,
    COUNT(*) FILTER (WHERE status='received')::int AS pending,COUNT(*) FILTER (WHERE status='failed')::int AS failed
    FROM line_webhook_events WHERE connection_id=$1`, [connectionId]);
  return {...base, connectionId, lastProcessedAt: status.rows[0].last_processed?.toISOString() ?? null, pendingCount: status.rows[0].pending, failedCount: status.rows[0].failed};
}

export function startLinePollingScheduler() {
  if (process.env.LINE_WORKER_ENABLED === 'false') return;
  let running = false;
  const run = async () => {
    if (running) return;
    running = true;
    try {
      if (process.env.CASEBEE_AUTH_REQUIRED === 'true' || process.env.NODE_ENV === 'production') {
        const {listSyncJobs} = await import('../repositories/integrationRepository.js');
        for (const job of await listSyncJobs('LINE')) {
          await runWorkspaceTransaction(job.workspaceId, () => processPendingLineEventsForConnection(job.connectionId));
        }
      } else if (process.env.LINE_CHANNEL_ID && process.env.LINE_CHANNEL_SECRET) await processPendingLineEvents();
    } catch {console.warn('LINE worker could not access durable inbox');} finally {running = false;}
  };
  const interval = setInterval(() => void run(), 5000);
  interval.unref();
  void run();
}
