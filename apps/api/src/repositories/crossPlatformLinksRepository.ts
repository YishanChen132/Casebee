import {createHash, randomUUID} from 'node:crypto';
import type {CaseMessageLink, ConfirmedLink, CrossPlatformLinkContext, CustomerIdentityLink} from '@casebee/shared';
import {pool, withDatabaseTransaction} from '../db/pool.js';
import {LinkingError, type LinkingOperator} from '../services/linkingAuthorization.js';
import {findReviewItemsByMessageId, refreshCaseReviewState} from './aiReviewRepository.js';
import {mapCase, mapCustomer, mapMessage} from './mappers.js';

const iso = (value: unknown) => value ? new Date(String(value)).toISOString() : null;
function confirmed(row: Record<string, any>): ConfirmedLink {
  return {id: row.id, active: row.active, version: row.version, createdBy: row.created_by, createdAt: iso(row.created_at)!,
    activatedBy: row.activated_by, activatedAt: iso(row.activated_at)!, revokedBy: row.revoked_by ?? null, revokedAt: iso(row.revoked_at)};
}
function identity(row: Record<string, any>): CustomerIdentityLink {
  return {...confirmed(row), sourceMessageId: row.source_message_id, platform: row.identity_platform, connectionId: row.identity_connection_id,
    senderId: row.identity_sender_id, originalCustomerId: row.original_customer_id, targetCustomerId: row.target_customer_id};
}
function caseLink(row: Record<string, any>): CaseMessageLink {
  return {...confirmed(row), messageId: row.message_id, originalCaseId: row.original_case_id, targetCaseId: row.target_case_id};
}

export async function requireLinkCustomer(operator: LinkingOperator, id: string) {
  if (!operator.workspaceId && !operator.customerIds.includes(id)) throw new LinkingError(403, 'Customer is outside linking permission scope');
  const found = await pool.query('SELECT * FROM customers WHERE id=$1', [id]);
  if (!found.rows[0]) throw new LinkingError(404, 'Customer not found');
  return found.rows[0];
}
export async function requireLinkCase(operator: LinkingOperator, id: string, allowExcluded = false) {
  if (!operator.workspaceId && !operator.caseIds.includes(id)) throw new LinkingError(403, 'Case is outside linking permission scope');
  const found = await pool.query('SELECT * FROM cases WHERE id=$1', [id]);
  const row = found.rows[0];
  if (!row) throw new LinkingError(404, 'Case not found');
  await requireLinkCustomer(operator, row.customer_id);
  if (row.excluded_at && !allowExcluded) throw new LinkingError(409, 'Excluded Case cannot receive a new link');
  return row;
}
export async function requireLinkMessage(operator: LinkingOperator, id: string, allowExcluded = false) {
  const found = await pool.query('SELECT * FROM messages WHERE id=$1', [id]);
  const row = found.rows[0];
  if (!row) throw new LinkingError(404, 'Message not found');
  if (row.case_id) await requireLinkCase(operator, row.case_id, allowExcluded);
  else if (!operator.workspaceId && !operator.messageIds.includes(id)) throw new LinkingError(403, 'Unassigned Message is outside linking permission scope');
  if (!['Gmail', 'LINE'].includes(row.platform)) throw new LinkingError(400, 'Only Gmail/LINE messages are supported');
  if (row.excluded_at && !allowExcluded) throw new LinkingError(409, 'Excluded Message cannot receive a new link');
  return row;
}

async function lockLinkOperation(messageId: string, targetCaseId?: string) {
  await pool.query("SELECT pg_advisory_xact_lock(hashtext('casebee-cross-platform-links'))");
  const source = await pool.query('SELECT case_id FROM messages WHERE id=$1', [messageId]);
  const cases = [...new Set([source.rows[0]?.case_id, targetCaseId].filter(Boolean))].sort();
  await pool.query('SELECT id FROM cases WHERE id=ANY($1::text[]) ORDER BY id FOR UPDATE', [cases]);
  await pool.query('SELECT id FROM messages WHERE id=$1 FOR UPDATE', [messageId]);
}

async function audit(kind: 'identity' | 'case', id: string, action: 'linked' | 'unlinked' | 'proposed', actor: string, version: number, details?: Record<string, unknown>) {
  await pool.query(`INSERT INTO cross_platform_link_history(id,${kind === 'identity' ? 'identity_link_id' : 'case_link_id'},action,actor,version,details)
    VALUES ($1,$2,$3,$4,$5,$6::jsonb)`, [`link-history-${randomUUID()}`, id, action, actor, version, details ? JSON.stringify(details) : null]);
}

function checkObservedLink(row: Record<string, any> | undefined, expectedVersion: number | undefined) {
  if (!row && expectedVersion !== undefined) throw new LinkingError(409, 'Observed link no longer exists');
  if (row && (expectedVersion !== undefined ? row.version !== expectedVersion : row.version !== 1 || !row.active)) throw new LinkingError(409, 'Link changed; reload and explicitly confirm its current version');
}

export async function linkCustomerIdentity(operator: LinkingOperator, input: {sourceMessageId: string; targetCustomerId: string; expectedSourceCaseId: string | null; expectedLinkVersion?: number}) {
  return withDatabaseTransaction(async () => {
    await lockLinkOperation(input.sourceMessageId);
    const message = await requireLinkMessage(operator, input.sourceMessageId);
    if ((message.case_id ?? null) !== input.expectedSourceCaseId) throw new LinkingError(409, 'Message origin changed; reload before linking');
    await requireLinkCustomer(operator, input.targetCustomerId);
    if (!message.sender_id || (message.platform === 'LINE' && !message.connection_id)) throw new LinkingError(409, 'Message has no reliable scoped sender identity');
    let sourceCustomerId = message.case_id ? (await requireLinkCase(operator, message.case_id)).customer_id : null;
    if (message.platform === 'LINE') {
      const sender = await pool.query('SELECT id FROM customers WHERE connection_id=$1 AND external_sender_id=$2', [message.connection_id, message.sender_id]);
      if (sender.rows[0]) {await requireLinkCustomer(operator, sender.rows[0].id); sourceCustomerId = sender.rows[0].id;}
    }
    const key = createHash('sha256').update(JSON.stringify([message.platform, message.connection_id ?? null, message.sender_id])).digest('hex');
    const active = await pool.query('SELECT * FROM customer_identity_links WHERE identity_key=$1 AND active', [key]);
    if (active.rows[0] && active.rows[0].target_customer_id !== input.targetCustomerId) throw new LinkingError(409, 'Identity already linked elsewhere; unlink explicitly first');
    const old = await pool.query('SELECT * FROM customer_identity_links WHERE identity_key=$1 AND target_customer_id=$2 FOR UPDATE', [key, input.targetCustomerId]);
    checkObservedLink(old.rows[0], input.expectedLinkVersion);
    if (old.rows[0]) {
      await requireLinkMessage(operator, old.rows[0].source_message_id, true);
      if (old.rows[0].active) return identity(old.rows[0]);
      const updated = await pool.query(`UPDATE customer_identity_links SET active=true,version=version+1,activated_by=$2,activated_at=now(),revoked_by=NULL,revoked_at=NULL WHERE id=$1 RETURNING *`, [old.rows[0].id, operator.id]);
      await audit('identity', updated.rows[0].id, 'linked', operator.id, updated.rows[0].version);
      return identity(updated.rows[0]);
    }
    const created = await pool.query(`INSERT INTO customer_identity_links
      (id,identity_key,source_message_id,identity_platform,identity_connection_id,identity_sender_id,original_customer_id,target_customer_id,created_by,activated_by)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$9) RETURNING *`,
    [`identity-link-${randomUUID()}`, key, message.id, message.platform, message.connection_id ?? null, message.sender_id, sourceCustomerId, input.targetCustomerId, operator.id]);
    await audit('identity', created.rows[0].id, 'linked', operator.id, 1);
    return identity(created.rows[0]);
  });
}

export async function linkMessageToCase(operator: LinkingOperator, input: {messageId: string; targetCaseId: string; expectedSourceCaseId: string | null; expectedLinkVersion?: number}) {
  return withDatabaseTransaction(async () => {
    await lockLinkOperation(input.messageId, input.targetCaseId);
    const message = await requireLinkMessage(operator, input.messageId);
    await requireLinkCase(operator, input.targetCaseId);
    if ((message.case_id ?? null) !== input.expectedSourceCaseId) throw new LinkingError(409, 'Message origin changed; reload before linking');
    if (message.case_id === input.targetCaseId) throw new LinkingError(409, 'Message already belongs to the original Case');
    const active = await pool.query('SELECT * FROM case_message_links WHERE message_id=$1 AND active', [message.id]);
    if (active.rows[0] && active.rows[0].target_case_id !== input.targetCaseId) throw new LinkingError(409, 'Message already has an additional Case link; unlink explicitly first');
    const old = await pool.query('SELECT * FROM case_message_links WHERE message_id=$1 AND target_case_id=$2 FOR UPDATE', [message.id, input.targetCaseId]);
    checkObservedLink(old.rows[0], input.expectedLinkVersion);
    if (old.rows[0]?.active) return caseLink(old.rows[0]);
    const result = old.rows[0]
      ? await pool.query('UPDATE case_message_links SET active=true,version=version+1,activated_by=$2,activated_at=now(),revoked_by=NULL,revoked_at=NULL WHERE id=$1 RETURNING *', [old.rows[0].id, operator.id])
      : await pool.query(`INSERT INTO case_message_links(id,message_id,original_case_id,target_case_id,created_by,activated_by) VALUES ($1,$2,$3,$4,$5,$5) RETURNING *`, [`case-link-${randomUUID()}`, message.id, message.case_id ?? null, input.targetCaseId, operator.id]);
    // Relinking may reactivate only unresolved proposals; terminal decisions never reopen.
    await pool.query("UPDATE ai_review_items SET context_active=true WHERE context_link_id=$1 AND status='pending'", [result.rows[0].id]);
    await refreshCaseReviewState(input.targetCaseId);
    await audit('case', result.rows[0].id, 'linked', operator.id, result.rows[0].version);
    return caseLink(result.rows[0]);
  });
}

export async function requireCaseMessageLink(operator: LinkingOperator, id: string, allowInactive = false) {
  const found = await pool.query('SELECT * FROM case_message_links WHERE id=$1', [id]);
  const row = found.rows[0];
  if (!row) throw new LinkingError(404, 'Case link not found');
  await requireLinkMessage(operator, row.message_id, allowInactive);
  await requireLinkCase(operator, row.target_case_id, allowInactive);
  if (!row.active && !allowInactive) throw new LinkingError(409, 'Case link is inactive');
  return row;
}

export async function unlinkCrossPlatformLink(operator: LinkingOperator, kind: 'identity' | 'case', id: string, expectedVersion: number) {
  return withDatabaseTransaction(async () => {
    const table = kind === 'identity' ? 'customer_identity_links' : 'case_message_links';
    const found = await pool.query(`SELECT * FROM ${table} WHERE id=$1`, [id]);
    if (!found.rows[0]) throw new LinkingError(404, 'Link not found');
    const row = found.rows[0];
    await lockLinkOperation(kind === 'identity' ? row.source_message_id : row.message_id, row.target_case_id);
    const current = (await pool.query(`SELECT * FROM ${table} WHERE id=$1 FOR UPDATE`, [id])).rows[0];
    if (kind === 'identity') {
      await requireLinkMessage(operator, current.source_message_id, true);
      await requireLinkCustomer(operator, current.target_customer_id);
      if (current.original_customer_id) await requireLinkCustomer(operator, current.original_customer_id);
    } else await requireCaseMessageLink(operator, id, true);
    if (!current.active && current.version === expectedVersion + 1) return kind === 'identity' ? identity(current) : caseLink(current);
    if (current.version !== expectedVersion) throw new LinkingError(409, 'Link changed; reload before unlinking');
    if (!current.active) return kind === 'identity' ? identity(current) : caseLink(current);
    const updated = await pool.query(`UPDATE ${table} SET active=false,version=version+1,revoked_by=$2,revoked_at=now() WHERE id=$1 RETURNING *`, [id, operator.id]);
    if (kind === 'case') {
      await pool.query("UPDATE ai_review_items SET context_active=false WHERE context_link_id=$1 AND status='pending'", [id]);
      await refreshCaseReviewState(current.target_case_id);
    }
    await audit(kind, id, 'unlinked', operator.id, updated.rows[0].version);
    return kind === 'identity' ? identity(updated.rows[0]) : caseLink(updated.rows[0]);
  });
}

export async function recordLinkProposal(operator: LinkingOperator, linkId: string, version: number, details?: Record<string, unknown>) {
  await audit('case', linkId, 'proposed', operator.id, version, details);
}

export async function withLockedCaseLink<T>(operator: LinkingOperator, id: string, expectedVersion: number | undefined,
  work: (link: Record<string, any>, message: Record<string, any>, target: Record<string, any>) => Promise<T>) {
  return withDatabaseTransaction(async () => {
    const initial = (await pool.query('SELECT * FROM case_message_links WHERE id=$1', [id])).rows[0];
    if (!initial) throw new LinkingError(404, 'Case link not found');
    await lockLinkOperation(initial.message_id, initial.target_case_id);
    const link = await requireCaseMessageLink(operator, id);
    if (expectedVersion !== undefined && link.version !== expectedVersion) throw new LinkingError(409, 'Link changed; reload before submitting information');
    const message = await requireLinkMessage(operator, link.message_id);
    const target = await requireLinkCase(operator, link.target_case_id);
    return work(link, message, target);
  });
}

export async function getCrossPlatformLinkContext(operator: LinkingOperator): Promise<CrossPlatformLinkContext> {
  if (operator.workspaceId) {
    const [customers, cases, messages, identities, links, history] = await Promise.all([
      pool.query('SELECT * FROM customers ORDER BY last_contact_at DESC'),
      pool.query('SELECT * FROM cases WHERE excluded_at IS NULL ORDER BY updated_at DESC'),
      pool.query("SELECT * FROM messages WHERE platform IN ('Gmail','LINE') AND excluded_at IS NULL ORDER BY timestamp DESC LIMIT 500"),
      pool.query('SELECT l.* FROM customer_identity_links l ORDER BY l.created_at'),
      pool.query('SELECT l.* FROM case_message_links l ORDER BY l.created_at'),
      pool.query('SELECT * FROM cross_platform_link_history ORDER BY created_at DESC LIMIT 500'),
    ]);
    const linkIds = links.rows.map((row) => String(row.id));
    const reviews = [];
    for (const messageId of [...new Set(links.rows.map((row) => String(row.message_id)))]) {
      reviews.push(...(await findReviewItemsByMessageId(messageId)).filter((review) => review.contextLinkId && linkIds.includes(review.contextLinkId)));
    }
    return {operatorId: operator.id, customers: customers.rows.map(mapCustomer), cases: cases.rows.map(mapCase), messages: messages.rows.map(mapMessage),
      identityLinks: identities.rows.map(identity), caseLinks: links.rows.map(caseLink),
      history: history.rows.map((row) => ({id: row.id, identityLinkId: row.identity_link_id, caseLinkId: row.case_link_id, action: row.action, actor: row.actor, version: row.version, createdAt: iso(row.created_at)!, details: row.details})), reviews};
  }
  const customers = await pool.query('SELECT * FROM customers WHERE id=ANY($1::text[])', [operator.customerIds]);
  const cases = await pool.query('SELECT * FROM cases WHERE id=ANY($1::text[]) AND customer_id=ANY($2::text[])', [operator.caseIds, operator.customerIds]);
  const caseIds = cases.rows.map((row) => row.id);
  const messages = await pool.query(`SELECT * FROM messages WHERE platform IN ('Gmail','LINE') AND
    (case_id=ANY($1::text[]) OR (case_id IS NULL AND id=ANY($2::text[]))) ORDER BY timestamp DESC LIMIT 500`, [caseIds, operator.messageIds]);
  const identities = await pool.query(`SELECT l.* FROM customer_identity_links l JOIN messages m ON m.id=l.source_message_id
    WHERE (m.case_id=ANY($1::text[]) OR (m.case_id IS NULL AND m.id=ANY($2::text[]))) AND l.target_customer_id=ANY($3::text[])
    AND (l.original_customer_id IS NULL OR l.original_customer_id=ANY($3::text[])) ORDER BY l.created_at`, [caseIds, operator.messageIds, operator.customerIds]);
  const links = await pool.query(`SELECT l.* FROM case_message_links l JOIN messages m ON m.id=l.message_id
    WHERE (m.case_id=ANY($1::text[]) OR (m.case_id IS NULL AND m.id=ANY($2::text[]))) AND l.target_case_id=ANY($1::text[]) ORDER BY l.created_at`, [caseIds, operator.messageIds]);
  const messageIds = new Set(messages.rows.map((row) => row.id));
  const missing = [...new Set([...identities.rows.map((row) => row.source_message_id), ...links.rows.map((row) => row.message_id)])].filter((id) => !messageIds.has(id));
  if (missing.length > 0) messages.rows.push(...(await pool.query('SELECT * FROM messages WHERE id=ANY($1::text[])', [missing])).rows);
  const identityIds = identities.rows.map((row) => row.id);
  const linkIds = links.rows.map((row) => row.id);
  const history = await pool.query(`SELECT * FROM cross_platform_link_history WHERE identity_link_id=ANY($1::text[]) OR case_link_id=ANY($2::text[]) ORDER BY created_at DESC LIMIT 500`, [identityIds, linkIds]);
  const reviews = [];
  for (const messageId of [...new Set(links.rows.map((row) => String(row.message_id)))]) {
    reviews.push(...(await findReviewItemsByMessageId(messageId)).filter((review) => review.contextLinkId && linkIds.includes(review.contextLinkId)));
  }
  return {operatorId: operator.id, customers: customers.rows.map(mapCustomer), cases: cases.rows.map(mapCase), messages: messages.rows.map(mapMessage),
    identityLinks: identities.rows.map(identity), caseLinks: links.rows.map(caseLink),
    history: history.rows.map((row) => ({id: row.id, identityLinkId: row.identity_link_id, caseLinkId: row.case_link_id, action: row.action, actor: row.actor, version: row.version, createdAt: iso(row.created_at)!, details: row.details})), reviews};
}
