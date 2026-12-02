import {randomUUID} from 'node:crypto';
import type {ExclusionSource, MessageEvent, MessageReplyStatusHistoryItem, Platform, ReplyStatus, ReplyStatusSource} from '@casebee/shared';
import {pool} from '../db/pool.js';
import {upsertSenderEmailExclusionRule} from './messageExclusionRulesRepository.js';
import {mapMessage} from './mappers.js';
import {activeReviewPredicate} from './aiReviewRepository.js';

export type MessageVisibility = 'active' | 'excluded' | 'all';
export interface ThreadScope {connectionId?: string; platform: Platform}

function visibilityWhereClause(visibility: MessageVisibility) {
  if (visibility === 'excluded') return 'WHERE excluded_at IS NOT NULL';
  if (visibility === 'all') return '';
  return 'WHERE excluded_at IS NULL';
}

export async function findAllMessages(visibility: MessageVisibility = 'active'): Promise<MessageEvent[]> {
  const result = await pool.query(
    `SELECT messages.*,
             CASE WHEN EXISTS (SELECT 1 FROM ai_review_items r JOIN cases c ON c.id=r.case_id WHERE r.message_id=messages.id AND to_jsonb(r)->>'context_link_id' IS NULL AND ${activeReviewPredicate}) THEN 'pending'
                  WHEN EXISTS (SELECT 1 FROM ai_review_items r WHERE r.message_id = messages.id AND to_jsonb(r)->>'context_link_id' IS NULL AND r.status <> 'pending') THEN 'resolved'
                 WHEN messages.raw_payload->>'reviewStatus' = 'pending' THEN 'pending'
                 ELSE 'none'
            END AS review_status,
             (EXISTS (SELECT 1 FROM ai_review_items r JOIN cases c ON c.id=r.case_id WHERE r.message_id=messages.id AND to_jsonb(r)->>'context_link_id' IS NULL AND ${activeReviewPredicate})
              OR messages.raw_payload->>'reviewStatus' = 'pending') AS needs_human_review
     FROM messages
     ${visibilityWhereClause(visibility)}
     ORDER BY timestamp DESC, created_at DESC`,
  );
  return result.rows.map(mapMessage);
}

export async function findMessageById(messageId: string, options: {includeExcluded?: boolean} = {}): Promise<MessageEvent | null> {
  const result = await pool.query(`SELECT * FROM messages WHERE id = $1 ${options.includeExcluded ? '' : 'AND excluded_at IS NULL'} LIMIT 1`, [messageId]);
  return result.rows[0] ? mapMessage(result.rows[0]) : null;
}

export async function findLatestMessageByCaseId(caseId: string): Promise<MessageEvent | null> {
  const result = await pool.query('SELECT * FROM messages WHERE case_id = $1 AND excluded_at IS NULL ORDER BY timestamp DESC, created_at DESC LIMIT 1', [caseId]);
  return result.rows[0] ? mapMessage(result.rows[0]) : null;
}

export async function findMessageByGmailMessageId(gmailMessageId: string, connectionId?: string): Promise<MessageEvent | null> {
  const result = await pool.query(`SELECT * FROM messages WHERE platform = 'Gmail' AND raw_payload->>'gmailMessageId' = $1 ${connectionId ? 'AND connection_id=$2' : ''} LIMIT 1`, connectionId ? [gmailMessageId, connectionId] : [gmailMessageId]);
  return result.rows[0] ? mapMessage(result.rows[0]) : null;
}

export async function findMessageByDemoMessageId(demoMessageId: string): Promise<MessageEvent | null> {
  const result = await pool.query("SELECT * FROM messages WHERE raw_payload->>'demoMessageId' = $1 LIMIT 1", [demoMessageId]);
  return result.rows[0] ? mapMessage(result.rows[0]) : null;
}

export async function findMessagesByThreadId(threadId: string, options: {includeExcluded?: boolean; scope?: ThreadScope} = {}): Promise<MessageEvent[]> {
  const result = await pool.query(`SELECT * FROM messages WHERE thread_id = $1 ${options.includeExcluded ? '' : 'AND excluded_at IS NULL'} ${options.scope ? `AND platform=$2 ${options.scope.connectionId ? 'AND connection_id=$3' : "AND to_jsonb(messages)->>'connection_id' IS NULL"}` : ''} ORDER BY timestamp ASC, created_at ASC`, options.scope ? [threadId, options.scope.platform, ...(options.scope.connectionId ? [options.scope.connectionId] : [])] : [threadId]);
  return result.rows.map(mapMessage);
}

export async function findLatestCaseIdByThreadId(threadId: string, scope?: ThreadScope): Promise<string | null> {
  const result = await pool.query(
    `SELECT messages.case_id
     FROM messages
     INNER JOIN cases ON cases.id = messages.case_id
     WHERE messages.thread_id = $1
       AND messages.excluded_at IS NULL
        AND cases.excluded_at IS NULL
        ${scope ? `AND messages.platform=$2 ${scope.connectionId ? 'AND messages.connection_id=$3' : "AND to_jsonb(messages)->>'connection_id' IS NULL"}` : ''}
     ORDER BY messages.timestamp DESC, messages.created_at DESC
     LIMIT 1`,
    scope ? [threadId, scope.platform, ...(scope.connectionId ? [scope.connectionId] : [])] : [threadId],
  );
  return result.rows[0]?.case_id ? String(result.rows[0].case_id) : null;
}

export async function findManualNonCaseCaseIdByThreadId(threadId: string, scope?: ThreadScope): Promise<string | null> {
  const result = await pool.query(
    `SELECT messages.case_id
     FROM messages
     INNER JOIN cases ON cases.id = messages.case_id
     WHERE messages.thread_id = $1
        AND cases.exclusion_source = 'manual_non_case'
        ${scope ? `AND messages.platform=$2 ${scope.connectionId ? 'AND messages.connection_id=$3' : "AND to_jsonb(messages)->>'connection_id' IS NULL"}` : ''}
     ORDER BY messages.timestamp DESC, messages.created_at DESC
     LIMIT 1`,
    scope ? [threadId, scope.platform, ...(scope.connectionId ? [scope.connectionId] : [])] : [threadId],
  );
  return result.rows[0]?.case_id ? String(result.rows[0].case_id) : null;
}

export async function createMessage(input: {platform: Platform; senderId: string; senderName: string; text: string; timestamp?: string; threadId?: string; caseId?: string; rawPayload?: unknown} & Pick<MessageEvent, 'connectionId' | 'externalMessageId' | 'externalEventId' | 'conversationType' | 'externalConversationId'>): Promise<MessageEvent> {
  const result = await pool.query(
    `INSERT INTO messages (id, platform, sender_id, sender_name, text, timestamp, thread_id, case_id, raw_payload${input.connectionId ? ', connection_id, external_message_id, external_event_id, conversation_type, external_conversation_id' : ''})
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9::jsonb${input.connectionId ? ', $10, $11, $12, $13, $14' : ''})
     RETURNING *`,
    [
      `msg-${randomUUID()}`,
      input.platform,
      input.senderId,
      input.senderName,
      input.text,
      input.timestamp ?? new Date().toISOString(),
      input.threadId ?? `thread-${randomUUID()}`,
      input.caseId ?? null,
      input.rawPayload ? JSON.stringify(input.rawPayload) : null,
      ...(input.connectionId ? [input.connectionId, input.externalMessageId ?? null, input.externalEventId ?? null, input.conversationType ?? null, input.externalConversationId ?? null] : []),
    ],
  );

  return mapMessage(result.rows[0]);
}

export async function markMessageAsManualNonCase(messageId: string, reason: string): Promise<MessageEvent | null> {
  const result = await pool.query(
    `UPDATE messages
     SET excluded_at = COALESCE(excluded_at, now()),
         excluded_reason = $2,
         exclusion_source = 'manual_non_case'
     WHERE id = $1
     RETURNING *`,
    [messageId, reason],
  );
  return result.rows[0] ? mapMessage(result.rows[0]) : null;
}

export async function attachMessageToCase(messageId: string, caseId: string): Promise<MessageEvent> {
  const result = await pool.query('UPDATE messages SET case_id = $2 WHERE id = $1 RETURNING *', [messageId, caseId]);
  return mapMessage(result.rows[0]);
}

export async function setReplyStatus(messageId: string, replyStatus: ReplyStatus, source: ReplyStatusSource): Promise<MessageEvent | null> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const current = await client.query('SELECT * FROM messages WHERE id = $1 AND excluded_at IS NULL FOR UPDATE', [messageId]);
    const row = current.rows[0];
    if (!row) {
      await client.query('ROLLBACK');
      return null;
    }

    if (row.reply_status === replyStatus) {
      await client.query('COMMIT');
      return mapMessage(row);
    }

    const result = await client.query(
      `UPDATE messages
       SET reply_status = $2,
           reply_status_source = $3,
           reply_status_updated_at = now()
       WHERE id = $1
       RETURNING *`,
      [messageId, replyStatus, source],
    );
    await client.query(
      `INSERT INTO message_reply_status_history (id, message_id, previous_status, new_status, source)
       VALUES ($1, $2, $3, $4, $5)`,
      [`reply-history-${randomUUID()}`, messageId, row.reply_status, replyStatus, source],
    );
    await client.query('COMMIT');
    return mapMessage(result.rows[0]);
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}

export async function setSystemPendingReplyIfUnset(messageId: string): Promise<MessageEvent | null> {
  const current = await findMessageById(messageId);
  if (!current) return null;
  if (current.replyStatusSource !== 'system' || current.replyStatus !== 'no_reply_needed') {
    return current;
  }
  return setReplyStatus(messageId, 'pending_reply', 'system');
}

function mapReplyStatusHistory(row: Record<string, unknown>): MessageReplyStatusHistoryItem {
  return {
    id: String(row.id),
    messageId: String(row.message_id),
    previousStatus: row.previous_status ? row.previous_status as ReplyStatus : null,
    newStatus: row.new_status as ReplyStatus,
    source: row.source as ReplyStatusSource,
    changedAt: new Date(String(row.changed_at)).toISOString(),
  };
}

export async function findReplyStatusHistoryByMessageId(messageId: string): Promise<MessageReplyStatusHistoryItem[]> {
  const result = await pool.query('SELECT * FROM message_reply_status_history WHERE message_id = $1 ORDER BY changed_at DESC, id DESC', [messageId]);
  return result.rows.map(mapReplyStatusHistory);
}

async function hideCaseIfNoActiveMessages(caseId: string | null, reason: string) {
  if (!caseId) return null;

  const activeMessages = await pool.query('SELECT COUNT(*)::int AS count FROM messages WHERE case_id = $1 AND excluded_at IS NULL', [caseId]);
  if (Number(activeMessages.rows[0]?.count ?? 0) !== 0) return null;

  const updatedCase = await pool.query(
    `UPDATE cases
     SET excluded_at = COALESCE(excluded_at, now()),
         excluded_reason = $2,
         exclusion_source = 'system_auto_case',
         updated_at = now()
     WHERE id = $1
       AND (excluded_at IS NULL OR exclusion_source = 'system_auto_case')
     RETURNING id`,
    [caseId, reason],
  );
  return updatedCase.rows[0]?.id ? String(updatedCase.rows[0].id) : null;
}

async function excludeMessageWithSource(messageId: string, reason: string, source: ExclusionSource) {
  const message = await pool.query(
    `UPDATE messages
     SET excluded_at = COALESCE(excluded_at, now()),
         excluded_reason = $2,
         exclusion_source = $3
     WHERE id = $1
     RETURNING *`,
    [messageId, reason, source],
  );
  if (!message.rows[0]) {
    return null;
  }

  const caseId = message.rows[0].case_id ? String(message.rows[0].case_id) : null;
  const excludedCaseId = await hideCaseIfNoActiveMessages(caseId, reason);

  return {message: mapMessage(message.rows[0]), excludedCaseId, learnedRule: null};
}

export async function excludeMessage(messageId: string, reason: string) {
  return excludeMessageWithSource(messageId, reason, 'manual_message');
}

export async function excludeSenderForMessage(messageId: string, reason: string) {
  const result = await excludeMessageWithSource(messageId, reason, 'sender_rule');
  if (!result) return null;

  const message = result.message;
  const learnedRule = message.platform === 'Gmail'
    ? await upsertSenderEmailExclusionRule({platform: 'Gmail', senderEmail: message.senderId, reason, sourceMessageId: message.id})
    : null;

  return {...result, learnedRule};
}

export async function restoreMessage(messageId: string) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const current = await client.query('SELECT * FROM messages WHERE id = $1 FOR UPDATE', [messageId]);
    const row = current.rows[0];
    if (!row) {
      await client.query('ROLLBACK');
      return null;
    }

    const messageResult = await client.query(
      `UPDATE messages
       SET excluded_at = NULL,
           excluded_reason = NULL,
           exclusion_source = NULL
       WHERE id = $1
       RETURNING *`,
      [messageId],
    );

    let restoredCaseId: string | null = null;
    const caseId = row.case_id ? String(row.case_id) : null;
    if (caseId) {
      const caseResult = await client.query(
        `UPDATE cases
         SET excluded_at = NULL,
             excluded_reason = NULL,
             exclusion_source = NULL,
             updated_at = now()
         WHERE id = $1
           AND excluded_at IS NOT NULL
           AND exclusion_source = 'system_auto_case'
         RETURNING id`,
        [caseId],
      );
      restoredCaseId = caseResult.rows[0]?.id ? String(caseResult.rows[0].id) : null;
    }

    await client.query('COMMIT');
    return {message: mapMessage(messageResult.rows[0]), restoredCaseId};
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}
