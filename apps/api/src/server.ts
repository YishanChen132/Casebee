import cors from 'cors';
import express from 'express';
import {normalizeDeliverables} from '@casebee/shared';
import type {BusinessVerificationRequest, CreateRagExampleInput, MessageEvent, Platform, ReplyStatus} from '@casebee/shared';
import './config/env.js';
import {checkDatabase} from './db/pool.js';
import {resolveAlert} from './repositories/alertsRepository.js';
import {findAllCases, findCaseById, findCaseDetailById, markCaseAsNonCase, restoreNonCaseCase, updateCaseFields} from './repositories/casesRepository.js';
import {findCustomerDetailById, findCustomerSummaries} from './repositories/customersRepository.js';
import {findGmailSkippedMessages} from './repositories/gmailSkippedMessagesRepository.js';
import {excludeMessage, excludeSenderForMessage, findAllMessages, findReplyStatusHistoryByMessageId, restoreMessage, setReplyStatus} from './repositories/messagesRepository.js';
import {findAllMessageExclusionRules, setMessageExclusionRuleActive} from './repositories/messageExclusionRulesRepository.js';
import {createRagExample, deactivateRagExample, findAllRagExamples} from './repositories/ragExamplesRepository.js';
import {findReviewHistoryByMessageId, findReviewItemsByMessageId, resolveReviewItem, ReviewConflictError} from './repositories/aiReviewRepository.js';
import {BusinessVerificationInputError, enrichBusinessRisk, getBusinessRiskSummary, getBusinessVerification} from './services/businessRiskService.js';
import {importDemoMessages} from './services/demoImportService.js';
import {createGmailAuthUrl, getGmailStatus, handleGmailCallback, importSkippedGmailMessage, pollGmailMessages} from './services/gmailService.js';
import {startGmailPollingScheduler} from './services/gmailPollingScheduler.js';
import {importMessage} from './services/messageImportService.js';
import {reanalyzeMessage} from './services/messageReanalysisService.js';
import {getRuleScheduleStatus, runReplyOverdueRules} from './services/ruleEngine.js';
import {acceptLineWebhook, getLineStatus, LineWebhookError, processPendingLineEvents, startLinePollingScheduler} from './services/lineService.js';
import {crossPlatformLinkRoutes} from './crossPlatformLinkRoutes.js';
import {authenticateLinkingOperator, LinkingError} from './services/linkingAuthorization.js';
import {linkedReviewContextId, resolveLinkedReview} from './services/crossPlatformLinkingService.js';

const app = express();
const port = Number(process.env.API_PORT ?? 4000);
const platforms: Platform[] = ['LINE', 'Gmail', 'Instagram', 'Manual'];
const replyStatuses: ReplyStatus[] = ['pending_reply', 'replied', 'no_reply_needed'];

function isCreateRagExampleInput(payload: Partial<CreateRagExampleInput>): payload is CreateRagExampleInput {
  return typeof payload.title === 'string'
    && platforms.includes(payload.platform as Platform)
    && typeof payload.projectItem === 'string'
    && (payload.quoteAmount === null || typeof payload.quoteAmount === 'number')
    && typeof payload.outcome === 'string'
    && typeof payload.summary === 'string'
    && typeof payload.replyExample === 'string'
    && (payload.caseType === undefined || payload.caseType === null || typeof payload.caseType === 'string')
    && (payload.projectAliases === undefined || (Array.isArray(payload.projectAliases) && payload.projectAliases.every((item) => typeof item === 'string')))
    && (payload.typicalMissingFields === undefined || (Array.isArray(payload.typicalMissingFields) && payload.typicalMissingFields.every((item) => typeof item === 'string')))
    && (payload.quoteRangeMin === undefined || payload.quoteRangeMin === null || typeof payload.quoteRangeMin === 'number')
    && (payload.quoteRangeMax === undefined || payload.quoteRangeMax === null || typeof payload.quoteRangeMax === 'number')
    && (payload.successPattern === undefined || payload.successPattern === null || typeof payload.successPattern === 'string');
}

app.use(cors({origin: process.env.FRONTEND_URL ?? 'http://localhost:5173'}));
// LINE signs the exact bytes. This route must precede the general JSON parser.
app.post('/api/webhooks/line', express.raw({type: 'application/json', limit: '1mb'}), async (request, response) => {
  try {
    if (!Buffer.isBuffer(request.body)) throw new LineWebhookError(400, 'LINE_RAW_BODY_REQUIRED');
    const receipt = await acceptLineWebhook(request.body, request.header('x-line-signature'));
    response.json({ok: true, ...receipt});
    if (process.env.LINE_WORKER_ENABLED !== 'false') void processPendingLineEvents().catch(() => console.warn('LINE inbox processing deferred to retry worker'));
  } catch (error) {
    response.status(error instanceof LineWebhookError ? error.statusCode : 503).json({error: {message: error instanceof LineWebhookError ? error.code : 'LINE_INBOX_UNAVAILABLE'}});
  }
});
app.use(express.json());
app.use('/api/linking', crossPlatformLinkRoutes);

app.get('/api/integrations/line/status', async (_request, response) => {
  try {response.json({data: await getLineStatus()});}
  catch {response.status(503).json({error: {message: 'LINE_STATUS_UNAVAILABLE'}});}
});

app.get('/api/health', async (_request, response) => {
  try {
    const database = await checkDatabase();
    response.json({status: 'ok', service: 'casebee-api', database, timestamp: new Date().toISOString()});
  } catch (error) {
    response.status(503).json({
      status: 'degraded',
      service: 'casebee-api',
      database: {status: 'disconnected'},
      error: error instanceof Error ? error.message : 'Database check failed',
      timestamp: new Date().toISOString(),
    });
  }
});

app.get('/api/cases', async (_request, response) => {
  try {
    response.json({data: await findAllCases()});
  } catch (error) {
    response.status(500).json({error: {message: error instanceof Error ? error.message : 'Failed to load cases'}});
  }
});

app.get('/api/customers', async (_request, response) => {
  try {
    response.json({data: await findCustomerSummaries()});
  } catch (error) {
    response.status(500).json({error: {message: error instanceof Error ? error.message : 'Failed to load customers'}});
  }
});

app.get('/api/customers/:id/details', async (request, response) => {
  try {
    const item = await findCustomerDetailById(request.params.id);
    if (!item) {
      response.status(404).json({error: {message: 'Customer not found'}});
      return;
    }
    response.json({data: item});
  } catch (error) {
    response.status(500).json({error: {message: error instanceof Error ? error.message : 'Failed to load customer detail'}});
  }
});

app.get('/api/cases/:id', async (request, response) => {
  let item;

  try {
    item = await findCaseById(request.params.id);
  } catch (error) {
    response.status(500).json({error: {message: error instanceof Error ? error.message : 'Failed to load case'}});
    return;
  }

  if (!item) {
    response.status(404).json({error: {message: 'Case not found'}});
    return;
  }

  response.json({data: item});
});

app.get('/api/cases/:id/details', async (request, response) => {
  try {
    const item = await findCaseDetailById(request.params.id, {includeExcluded: request.query.includeExcluded === 'true'});
    if (!item) {
      response.status(404).json({error: {message: 'Case not found'}});
      return;
    }

    response.json({data: item});
  } catch (error) {
    response.status(500).json({error: {message: error instanceof Error ? error.message : 'Failed to load case detail'}});
  }
});

app.post('/api/cases/:id/mark-non-case', async (request, response) => {
  const payload = request.body as {reason?: unknown};
  const reason = typeof payload.reason === 'string' && payload.reason.trim() ? payload.reason.trim() : '使用者手動歸類為非商業信件';

  try {
    const item = await markCaseAsNonCase(request.params.id, reason);
    if (!item) {
      response.status(404).json({error: {message: 'Case not found'}});
      return;
    }
    const detail = await findCaseDetailById(item.id, {includeExcluded: true});
    response.json({data: {case: item, caseDetail: detail}});
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Failed to mark case as non-case';
    response.status(message.includes('another source') ? 409 : 500).json({error: {message}});
  }
});

app.post('/api/cases/:id/restore', async (request, response) => {
  try {
    const item = await restoreNonCaseCase(request.params.id);
    if (!item) {
      response.status(404).json({error: {message: 'Case not found'}});
      return;
    }
    const detail = await findCaseDetailById(item.id, {includeExcluded: true});
    response.json({data: {case: item, caseDetail: detail}});
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Failed to restore case';
    response.status(message.includes('another source') ? 409 : 500).json({error: {message}});
  }
});

app.patch('/api/cases/:id', async (request, response) => {
  const payload = request.body as {status?: unknown; quoteAmount?: unknown; expectedDeadline?: unknown; deliverables?: unknown; summary?: unknown};
  const normalizedDeliverables = payload.deliverables === undefined ? undefined : normalizeDeliverables(payload.deliverables);
  const hasInvalidPayload =
    (payload.status !== undefined && typeof payload.status !== 'string')
    || (payload.quoteAmount !== undefined && payload.quoteAmount !== null && typeof payload.quoteAmount !== 'number')
    || (payload.expectedDeadline !== undefined && payload.expectedDeadline !== null && typeof payload.expectedDeadline !== 'string')
    || (payload.deliverables !== undefined && payload.deliverables !== null && normalizedDeliverables === null)
    || (payload.summary !== undefined && typeof payload.summary !== 'string');

  if (hasInvalidPayload) {
    response.status(400).json({error: {message: 'Invalid case update payload'}});
    return;
  }

  try {
    const item = await updateCaseFields(request.params.id, {
      status: payload.status as never,
      quoteAmount: payload.quoteAmount as number | null | undefined,
      expectedDeadline: payload.expectedDeadline as string | null | undefined,
      deliverables: payload.deliverables === undefined ? undefined : normalizedDeliverables,
      summary: payload.summary as string | undefined,
    });
    if (!item) {
      response.status(404).json({error: {message: 'Case not found'}});
      return;
    }

    response.json({data: item});
  } catch (error) {
    response.status(400).json({error: {message: error instanceof Error ? error.message : 'Failed to update case'}});
  }
});

app.patch('/api/alerts/:id/resolve', async (request, response) => {
  try {
    const item = await resolveAlert(request.params.id);
    if (!item) {
      response.status(404).json({error: {message: 'Alert not found'}});
      return;
    }

    response.json({data: item});
  } catch (error) {
    response.status(500).json({error: {message: error instanceof Error ? error.message : 'Failed to resolve alert'}});
  }
});

app.get('/api/messages', async (request, response) => {
  try {
    const visibility = request.query.visibility === 'excluded' || request.query.visibility === 'all' ? request.query.visibility : 'active';
    response.json({data: await findAllMessages(visibility)});
  } catch (error) {
    response.status(500).json({error: {message: error instanceof Error ? error.message : 'Failed to load messages'}});
  }
});

app.post('/api/messages/:id/exclude', async (request, response) => {
  const payload = request.body as {reason?: unknown};
  const reason = typeof payload.reason === 'string' && payload.reason.trim() ? payload.reason.trim() : '使用者排除不相關郵件';

  try {
    const result = await excludeMessage(request.params.id, reason);
    if (!result) {
      response.status(404).json({error: {message: 'Message not found'}});
      return;
    }

    response.json({data: result});
  } catch (error) {
    response.status(500).json({error: {message: error instanceof Error ? error.message : 'Failed to exclude message'}});
  }
});

app.post('/api/messages/:id/exclude-sender', async (request, response) => {
  const payload = request.body as {reason?: unknown};
  const reason = typeof payload.reason === 'string' && payload.reason.trim() ? payload.reason.trim() : '使用者排除寄件者';

  try {
    const result = await excludeSenderForMessage(request.params.id, reason);
    if (!result) {
      response.status(404).json({error: {message: 'Message not found'}});
      return;
    }

    response.json({data: result});
  } catch (error) {
    response.status(500).json({error: {message: error instanceof Error ? error.message : 'Failed to exclude sender'}});
  }
});

app.post('/api/messages/:id/restore', async (request, response) => {
  try {
    const result = await restoreMessage(request.params.id);
    if (!result) {
      response.status(404).json({error: {message: 'Message not found'}});
      return;
    }

    response.json({data: result});
  } catch (error) {
    response.status(500).json({error: {message: error instanceof Error ? error.message : 'Failed to restore message'}});
  }
});

app.get('/api/message-exclusion-rules', async (_request, response) => {
  try {
    response.json({data: await findAllMessageExclusionRules()});
  } catch (error) {
    response.status(500).json({error: {message: error instanceof Error ? error.message : 'Failed to load exclusion rules'}});
  }
});

app.patch('/api/message-exclusion-rules/:id', async (request, response) => {
  const payload = request.body as {isActive?: unknown};
  if (typeof payload.isActive !== 'boolean') {
    response.status(400).json({error: {message: 'isActive boolean is required'}});
    return;
  }

  try {
    const rule = await setMessageExclusionRuleActive(request.params.id, payload.isActive);
    if (!rule) {
      response.status(404).json({error: {message: 'Exclusion rule not found'}});
      return;
    }
    response.json({data: rule});
  } catch (error) {
    response.status(500).json({error: {message: error instanceof Error ? error.message : 'Failed to update exclusion rule'}});
  }
});

app.post('/api/messages/:id/reanalyze', async (request, response) => {
  try {
    const result = await reanalyzeMessage(request.params.id);
    if (!result) {
      response.status(404).json({error: {message: 'Message not found'}});
      return;
    }

    response.json({data: result});
  } catch (error) {
    response.status(error instanceof ReviewConflictError ? 409 : 500).json({error: {message: error instanceof Error ? error.message : 'Failed to reanalyze message'}});
  }
});

app.patch('/api/messages/:id/reply-status', async (request, response) => {
  const payload = request.body as {replyStatus?: unknown};
  if (!replyStatuses.includes(payload.replyStatus as ReplyStatus)) {
    response.status(400).json({error: {message: 'Invalid reply status'}});
    return;
  }

  try {
    const message = await setReplyStatus(request.params.id, payload.replyStatus as ReplyStatus, 'user');
    if (!message) {
      response.status(404).json({error: {message: 'Message not found'}});
      return;
    }
    response.json({data: message});
  } catch (error) {
    response.status(500).json({error: {message: error instanceof Error ? error.message : 'Failed to update reply status'}});
  }
});

app.get('/api/messages/:id/reply-status-history', async (request, response) => {
  try {
    response.json({data: await findReplyStatusHistoryByMessageId(request.params.id)});
  } catch (error) {
    response.status(500).json({error: {message: error instanceof Error ? error.message : 'Failed to load reply status history'}});
  }
});

app.get('/api/messages/:id/review', async (request, response) => {
  try {
    const [items, history] = await Promise.all([
      findReviewItemsByMessageId(request.params.id),
      findReviewHistoryByMessageId(request.params.id),
    ]);
    const originItems = items.filter((item) => !item.contextLinkId);
    const originIds = new Set(originItems.map((item) => item.id));
    // Linked-target review data/actions are available only through the authorized linking panel.
    response.json({data: {items: originItems, history: history.filter((entry) => originIds.has(entry.reviewItemId))}});
  } catch (error) {
    response.status(500).json({error: {message: error instanceof Error ? error.message : 'Failed to load AI review detail'}});
  }
});

app.post('/api/reviews/:id/resolve', async (request, response) => {
  const payload = request.body as {action?: unknown; value?: unknown; expectedLinkVersion?: unknown};
  if (payload.action !== 'apply' && payload.action !== 'keep' && payload.action !== 'edit') {
    response.status(400).json({error: {message: 'Invalid review action'}});
    return;
  }

  try {
    const linkedContext = await linkedReviewContextId(request.params.id);
    const result = linkedContext
      ? await resolveLinkedReview(authenticateLinkingOperator(request.header('authorization')), request.params.id, payload.action, payload.value, payload.expectedLinkVersion as number)
      : await resolveReviewItem(request.params.id, payload.action, payload.value);
    if (!result) {
      response.status(404).json({error: {message: 'Pending review item not found'}});
      return;
    }
    response.json({data: result});
  } catch (error) {
    response.status(error instanceof LinkingError ? error.statusCode : error instanceof ReviewConflictError ? 409 : 400).json({error: {message: error instanceof Error ? error.message : 'Failed to resolve review item'}});
  }
});

app.post('/api/messages/import', async (request, response) => {
  const payload = request.body as Partial<MessageEvent>;

  if (!payload.text || !payload.senderName || !payload.platform) {
    response.status(400).json({error: {message: 'platform, senderName, and text are required'}});
    return;
  }

  try {
    const result = await importMessage({
      platform: payload.platform as Platform,
      senderId: payload.senderId,
      senderName: payload.senderName,
      text: payload.text,
      timestamp: payload.timestamp,
      threadId: payload.threadId,
      rawPayload: payload,
    });
    response.status(201).json({data: result});
  } catch (error) {
    response.status(error instanceof ReviewConflictError ? 409 : 500).json({error: {message: error instanceof Error ? error.message : 'Failed to import message'}});
  }
});

app.post('/api/demo/import', async (_request, response) => {
  try {
    response.status(201).json({data: await importDemoMessages()});
  } catch (error) {
    response.status(500).json({error: {message: error instanceof Error ? error.message : 'Failed to import demo messages'}});
  }
});

app.post('/api/rules/run', async (_request, response) => {
  try {
    response.json({data: await runReplyOverdueRules()});
  } catch (error) {
    response.status(500).json({error: {message: error instanceof Error ? error.message : 'Failed to run rules'}});
  }
});

app.get('/api/rules/status', (_request, response) => {
  response.json({data: getRuleScheduleStatus()});
});

app.get('/api/rag/examples', async (_request, response) => {
  try {
    response.json({data: await findAllRagExamples()});
  } catch (error) {
    response.status(500).json({error: {message: error instanceof Error ? error.message : 'Failed to load RAG examples'}});
  }
});

app.post('/api/rag/examples', async (request, response) => {
  const payload = request.body as Partial<CreateRagExampleInput>;

  if (!isCreateRagExampleInput(payload)) {
    response.status(400).json({error: {message: 'Invalid RAG example payload'}});
    return;
  }

  try {
    response.status(201).json({data: await createRagExample(payload)});
  } catch (error) {
    response.status(500).json({error: {message: error instanceof Error ? error.message : 'Failed to create RAG example'}});
  }
});

app.patch('/api/rag/examples/:id/deactivate', async (request, response) => {
  try {
    const item = await deactivateRagExample(request.params.id);
    if (!item) {
      response.status(404).json({error: {message: 'RAG example not found'}});
      return;
    }

    response.json({data: item});
  } catch (error) {
    response.status(500).json({error: {message: error instanceof Error ? error.message : 'Failed to deactivate RAG example'}});
  }
});

app.get('/api/business/risk-summary', async (_request, response) => {
  try {
    response.json({data: await getBusinessRiskSummary()});
  } catch (error) {
    response.status(500).json({error: {message: error instanceof Error ? error.message : 'Failed to load business risk summary'}});
  }
});

app.post('/api/business/enrich', async (request, response) => {
  try {
    response.status(201).json({data: await enrichBusinessRisk(request.body as BusinessVerificationRequest)});
  } catch (error) {
    response.status(error instanceof BusinessVerificationInputError ? 400 : 500).json({error: {message: error instanceof Error ? error.message : 'Failed to enrich business risk'}});
  }
});

app.get('/api/business/verification', async (request, response) => {
  if (typeof request.query.customerId !== 'string' || !request.query.customerId) {
    response.status(400).json({error: {message: 'customerId is required'}});
    return;
  }
  try {
    response.json({data: await getBusinessVerification(request.query.customerId)});
  } catch {
    response.status(500).json({error: {message: 'Failed to load business verification'}});
  }
});

app.get('/api/integrations/gmail/status', async (_request, response) => {
  try {
    response.json({data: await getGmailStatus()});
  } catch (error) {
    response.status(500).json({error: {message: error instanceof Error ? error.message : 'Failed to load Gmail status'}});
  }
});

app.get('/api/integrations/gmail/auth', (_request, response) => {
  try {
    response.json({data: {url: createGmailAuthUrl()}});
  } catch (error) {
    response.status(500).json({error: {message: error instanceof Error ? error.message : 'Failed to create Gmail auth URL'}});
  }
});

app.get('/api/integrations/gmail/callback', async (request, response) => {
  const code = typeof request.query.code === 'string' ? request.query.code : '';
  if (!code) {
    response.status(400).send('Missing Gmail authorization code');
    return;
  }

  try {
    const connection = await handleGmailCallback(code);
    response.send(`Gmail connected for ${connection.accountEmail ?? 'unknown account'}. You can close this page.`);
  } catch (error) {
    response.status(500).send(error instanceof Error ? error.message : 'Failed to connect Gmail');
  }
});

app.post('/api/integrations/gmail/poll', async (_request, response) => {
  try {
    response.json({data: await pollGmailMessages()});
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Failed to poll Gmail';
    const status = message.includes('not connected') || message.includes('not configured') ? 400 : 500;
    response.status(status).json({error: {message}});
  }
});

app.get('/api/integrations/gmail/skipped', async (request, response) => {
  const status = request.query.status === 'restored' || request.query.status === 'all' ? request.query.status : 'pending';
  try {
    response.json({data: await findGmailSkippedMessages(status)});
  } catch (error) {
    response.status(500).json({error: {message: error instanceof Error ? error.message : 'Failed to load skipped Gmail messages'}});
  }
});

app.post('/api/integrations/gmail/skipped/:id/import', async (request, response) => {
  try {
    const result = await importSkippedGmailMessage(request.params.id);
    if (!result) {
      response.status(404).json({error: {message: 'Skipped Gmail message not found'}});
      return;
    }
    response.json({data: result});
  } catch (error) {
    response.status(500).json({error: {message: error instanceof Error ? error.message : 'Failed to import skipped Gmail message'}});
  }
});

app.listen(port, () => {
  console.log(`Casebee API listening on http://localhost:${port}`);
  startGmailPollingScheduler();
  startLinePollingScheduler();
});
