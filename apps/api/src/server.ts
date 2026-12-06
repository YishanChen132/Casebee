import cors from 'cors';
import express, {type Request} from 'express';
import {existsSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import {normalizeDeliverables} from '@casebee/shared';
import type {CreateRagExampleInput, MessageEvent, Platform, ReplyStatus} from '@casebee/shared';
import './config/env.js';
import {assertGmailOAuthStateSecurity, assertLineWorkspaceSecurity, assertWorkspaceSecurity, checkDatabase, hasPlatformSecurity, hasWorkspaceSecurity, runWorkspaceTransaction} from './db/pool.js';
import {resolveAlert} from './repositories/alertsRepository.js';
import {findAllCases, findCaseById, findCaseDetailById, markCaseAsNonCase, restoreNonCaseCase, updateCaseFields} from './repositories/casesRepository.js';
import {findCustomerDetailById, findCustomerSummaries} from './repositories/customersRepository.js';
import {findGmailSkippedMessages} from './repositories/gmailSkippedMessagesRepository.js';
import {excludeMessage, excludeSenderForMessage, findAllMessages, findReplyStatusHistoryByMessageId, restoreMessage, setReplyStatus} from './repositories/messagesRepository.js';
import {findAllMessageExclusionRules, setMessageExclusionRuleActive} from './repositories/messageExclusionRulesRepository.js';
import {createRagExample, deactivateRagExample, findAllRagExamples} from './repositories/ragExamplesRepository.js';
import {findReviewHistoryByMessageId, findReviewItemsByMessageId, resolveReviewItem, ReviewConflictError} from './repositories/aiReviewRepository.js';
import {importDemoMessages} from './services/demoImportService.js';
import {disconnectGmail, getGmailStatus, GmailOperationInProgress, handleGmailCallback, importSkippedGmailMessage, pollGmailMessages, prepareGmailAuth, runGmailWorkspaceOperation} from './services/gmailService.js';
import {gmailWorkspaceEnabled, isGmailWorkspaceRoute} from './services/gmailWorkspaceAccess.js';
import {classifyGmailSyncError, GmailSyncError} from './services/gmailSyncErrors.js';
import {startGmailPollingScheduler} from './services/gmailPollingScheduler.js';
import {importMessage} from './services/messageImportService.js';
import {reanalyzeMessage} from './services/messageReanalysisService.js';
import {getRuleScheduleStatus, runReplyOverdueRules} from './services/ruleEngine.js';
import {acceptLineWebhook, acceptWorkspaceLineWebhook, disconnectLineConnection, getLineStatus, LineWebhookError, processPendingLineEvents, registerLineConnection, startLinePollingScheduler} from './services/lineService.js';
import {crossPlatformLinkRoutes} from './crossPlatformLinkRoutes.js';
import {authenticateLinkingOperator, LinkingError, sessionLinkingOperator} from './services/linkingAuthorization.js';
import {linkedReviewContextId, resolveLinkedReview} from './services/crossPlatformLinkingService.js';
import {authRequired, beginGoogleLogin, clearAuthCookies, clearOidcCookies, completeGoogleLogin, createCookie, hasValidGoogleAllowlist, loginOnly, oidcConfigured, oidcCookies, parseCookies, privateDataAccessEnabled, publicGoogleLogin, publicUser, sessionCookie} from './services/authService.js';
import {revokeSession} from './repositories/authRepository.js';
import {issueCsrfCookie, requireCsrf, requireSession, loadSession} from './middleware/auth.js';
import {bindWorkspaceRequest} from './db/workspaceTransaction.js';

const app = express();
const port = Number(process.env.API_PORT ?? process.env.PORT ?? 4000);
const serveWeb = process.env.CASEBEE_SERVE_WEB === 'true';
const lineWorkspaceEnabled = process.env.CASEBEE_LINE_WORKSPACE_ENABLED === 'true';
const lineEnabled = !loginOnly && (process.env.CASEBEE_LINE_ENABLED === 'true' ||
  (!serveWeb && process.env.CASEBEE_LINE_ENABLED !== 'false'));
const webDist = fileURLToPath(new URL('../../web/dist/', import.meta.url));
const webIndex = fileURLToPath(new URL('../../web/dist/index.html', import.meta.url));
if (loginOnly) {
  if (!serveWeb) throw new Error('Login-only acceptance requires hosted mode');
  if (!publicGoogleLogin && !hasValidGoogleAllowlist()) {
    throw new Error('Login-only acceptance requires two distinct Google email addresses or explicit public login');
  }
  const configuredDatabase = process.env.DATABASE_URL ?? '';
  const databaseUrl = URL.canParse(configuredDatabase) ? new URL(configuredDatabase) : null;
  const sslModes = databaseUrl?.searchParams.getAll('sslmode');
  if (sslModes?.length !== 1 || sslModes[0] !== 'verify-full' || databaseUrl?.searchParams.has('ssl') ||
    process.env.NODE_TLS_REJECT_UNAUTHORIZED === '0') {
    throw new Error('Login-only acceptance requires DATABASE_URL with sslmode=verify-full');
  }
}
if (serveWeb) {
  if (process.env.NODE_ENV !== 'production' || !authRequired()) {
    throw new Error('CASEBEE_SERVE_WEB requires authenticated production mode');
  }
  if (!process.env.DATABASE_URL || !oidcConfigured()) {
    throw new Error('DATABASE_URL and Google OIDC settings are required for hosted mode');
  }
  const origin = process.env.CASEBEE_WEB_ORIGIN;
  const url = origin && URL.canParse(origin) ? new URL(origin) : null;
  if (!url || url.protocol !== 'https:' || url.origin !== origin || process.env.FRONTEND_URL !== origin ||
    process.env.GOOGLE_OIDC_REDIRECT_URI !== `${origin}/api/auth/google/callback`) {
    throw new Error('Hosted mode requires one HTTPS origin and its exact Google OIDC callback');
  }
  if (!existsSync(webIndex)) throw new Error('The production web build is missing');
  app.disable('x-powered-by');
}
if (gmailWorkspaceEnabled && (!loginOnly || !serveWeb || process.env.CASEBEE_DATA_ACCESS_ENABLED === 'true' ||
  process.env.GMAIL_AUTO_POLL_ENABLED !== 'false' || process.env.CASEBEE_LINE_ENABLED === 'true' ||
  process.env.LINE_WORKER_ENABLED === 'true' || process.env.AI_PROVIDER !== 'rule' ||
  !process.env.GOOGLE_CLIENT_ID || process.env.GOOGLE_CLIENT_ID === process.env.GOOGLE_OIDC_CLIENT_ID ||
  !process.env.GOOGLE_CLIENT_SECRET || !process.env.CASEBEE_TOKEN_ENCRYPTION_KEY ||
  process.env.GOOGLE_REDIRECT_URI !== `${process.env.CASEBEE_WEB_ORIGIN}/api/integrations/gmail/callback`)) {
  throw new Error('Gmail Workspace requires Login-only security, rule extraction, separate Gmail OAuth, token encryption, and disabled background integrations');
}
if (lineWorkspaceEnabled && (!gmailWorkspaceEnabled || process.env.LINE_WORKER_ENABLED !== 'false')) {
  throw new Error('LINE Workspace requires the hosted Gmail Workspace configuration with LINE background processing disabled');
}

function isLineWorkspaceRoute(method: string, path: string) {
  return (method === 'GET' && path === '/integrations/line/status')
    || (method === 'POST' && ['/integrations/line/connections', '/integrations/line/disconnect'].includes(path));
}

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

app.use(cors({origin: process.env.FRONTEND_URL ?? 'http://localhost:5173', credentials: true}));
// LINE signs the exact bytes. This route must precede the general JSON parser.
app.post('/api/webhooks/line', express.raw({type: 'application/json', limit: '1mb', inflate: false}), async (request, response) => {
  try {
    if (!lineWorkspaceEnabled && (!lineEnabled || (authRequired() && (!privateDataAccessEnabled() || !(await hasWorkspaceSecurity()) || !(await hasPlatformSecurity()))))) {
      response.status(503).json({error: {message: 'LINE webhook is not enabled'}});
      return;
    }
    if (!Buffer.isBuffer(request.body)) throw new LineWebhookError(400, 'LINE_RAW_BODY_REQUIRED');
    const receipt = authRequired()
      ? await acceptWorkspaceLineWebhook(request.body, request.header('x-line-signature'))
      : await acceptLineWebhook(request.body, request.header('x-line-signature'));
    response.json({ok: true, ...receipt});
    if (!authRequired() && process.env.LINE_WORKER_ENABLED !== 'false') void processPendingLineEvents().catch(() => console.warn('LINE inbox processing deferred to retry worker'));
  } catch (error) {
    response.status(error instanceof LineWebhookError ? error.statusCode : 503).json({error: {message: error instanceof LineWebhookError ? error.code : 'LINE_INBOX_UNAVAILABLE'}});
  }
});
app.use(express.json());
app.use('/api/rules', (request, response, next) => {
  if (authRequired() && !(gmailWorkspaceEnabled && request.method === 'GET' && request.path === '/status')) {
    response.status(503).json({error: {message: 'Workspace rule execution is not enabled yet'}});
    return;
  }
  next();
});
app.use('/api/demo', (_request, response, next) => {
  if (authRequired()) {
    response.status(503).json({error: {message: 'Demo import is not available in authenticated mode'}});
    return;
  }
  next();
});

app.use('/api/auth', (_request, response, next) => {
  response.setHeader('Cache-Control', 'no-store');
  next();
});

app.get('/api/auth/me', async (request, response) => {
  try {
    const session = await loadSession(request);
    if (!session) {response.status(401).json({error: {message: 'Authentication required'}}); return;}
    response.json({data: publicUser(session)});
  } catch {response.status(503).json({error: {message: 'Authentication unavailable'}});}
});

app.get('/api/auth/csrf', async (request, response) => {
  try {
    const session = await loadSession(request);
    if (authRequired() && !session) {response.status(401).json({error: {message: 'Authentication required'}}); return;}
    response.json({data: {token: issueCsrfCookie(response)}});
  } catch {response.status(503).json({error: {message: 'Authentication unavailable'}});}
});

function authReturnUrl(result?: 'start' | 'error' | 'cancelled') {
  const origin = process.env.CASEBEE_WEB_ORIGIN ?? process.env.FRONTEND_URL ?? 'http://localhost:5173';
  const url = new URL('/', origin);
  if (result) url.searchParams.set('auth', result);
  return url.toString();
}

app.get('/api/auth/google/start', async (request, response) => {
  const wantsJson = request.accepts(['html', 'json']) === 'json';
  response.vary('Accept');
  try {
    const result = await beginGoogleLogin();
    response.setHeader('Set-Cookie', oidcCookies(result.state, result.codeVerifier));
    if (wantsJson) response.json({data: {url: result.url}});
    else response.redirect(result.url);
  } catch {
    if (wantsJson) response.status(503).json({error: {message: 'Google login unavailable'}});
    else response.redirect(authReturnUrl('start'));
  }
});

app.get('/api/auth/google/callback', async (request, response) => {
  try {
    const code = typeof request.query.code === 'string' ? request.query.code : '';
    const state = typeof request.query.state === 'string' ? request.query.state : '';
    const cookies = parseCookies(request.header('cookie'));
    if (state && cookies.casebee_oidc_state === state) response.setHeader('Set-Cookie', clearOidcCookies());
    if (!code || !state || cookies.casebee_oidc_state !== state || !cookies.casebee_oidc_verifier) {
      response.redirect(authReturnUrl(request.query.error === 'access_denied' ? 'cancelled' : 'error'));
      return;
    }
    const result = await completeGoogleLogin({code, state, codeVerifier: cookies.casebee_oidc_verifier});
    response.setHeader('Set-Cookie', [sessionCookie(result.rawSessionId), ...clearAuthCookies().slice(1)]);
    response.redirect(authReturnUrl());
  } catch {
    response.redirect(authReturnUrl('error'));
  }
});

app.post('/api/auth/logout', requireCsrf, async (request, response) => {
  try {
    const raw = parseCookies(request.header('cookie')).casebee_session;
    if (raw) await revokeSession(raw);
    response.setHeader('Set-Cookie', clearAuthCookies());
    response.json({data: {ok: true}});
  } catch {
    response.status(503).json({error: {message: 'Logout unavailable'}});
  }
});

if (loginOnly) {
  // Render's periodic health probes must let the Neon compute suspend.
  app.get('/healthz', (_request, response) => response.status(200).send('ok'));
}

app.get('/api/health', async (_request, response) => {
  try {
    const database = await checkDatabase();
    response.json({status: 'ok', service: 'casebee-api', database, timestamp: new Date().toISOString()});
  } catch (error) {
    response.status(503).json({
      status: 'degraded',
      service: 'casebee-api',
      database: {status: 'disconnected'},
      error: !serveWeb && error instanceof Error ? error.message : 'Database check failed',
      timestamp: new Date().toISOString(),
    });
  }
});

// P0-1 deliberately gates the legacy global API instead of pretending it is tenant-safe.
// Existing isolated acceptance runs keep their explicit test-mode compatibility until P0-2.
app.use('/api', (request, response, next) => authRequired() ? requireSession(request, response, next) : next());
app.use('/api', async (request, response, next) => {
  const workspaceRouteAllowed = gmailWorkspaceEnabled
    ? isGmailWorkspaceRoute(request.method, request.path) || (lineWorkspaceEnabled && isLineWorkspaceRoute(request.method, request.path))
    : privateDataAccessEnabled();
  if (authRequired() && !workspaceRouteAllowed) {
    response.status(503).json({error: {message: 'Private workspace data access is not enabled yet'}});
    return;
  }
  if (authRequired() && !(await hasWorkspaceSecurity())) {
    response.status(503).json({error: {message: 'Workspace data security is not ready'}});
    return;
  }
  next();
});
app.use('/api', (request, response, next) => {
  // These connection handlers commit their own transactions before responding.
  const routeCommitsBeforeResponse = (gmailWorkspaceEnabled && request.path.startsWith('/integrations/gmail/'))
    || isLineWorkspaceRoute(request.method, request.path);
  if (authRequired() && request.auth && !routeCommitsBeforeResponse) bindWorkspaceRequest(request.auth.workspaceId, response, next);
  else next();
});
app.use('/api', (request, response, next) => authRequired() ? requireCsrf(request, response, next) : next());
app.use('/api/linking', (request, response, next) => crossPlatformLinkRoutes(request, response, next));
app.use('/api/integrations', async (_request, response, next) => {
  if (authRequired() && !gmailWorkspaceEnabled && !(await hasPlatformSecurity())) {
    response.status(503).json({error: {message: 'Platform workspace security is not ready'}});
    return;
  }
  next();
});

app.get('/api/integrations/line/status', async (request, response) => {
  try {
    const workspaceId = request.auth?.workspaceId;
    response.json({data: workspaceId
      ? await runWorkspaceTransaction(workspaceId, () => getLineStatus(workspaceId))
      : await getLineStatus()});
  } catch {response.status(503).json({error: {message: 'LINE_STATUS_UNAVAILABLE'}});}
});

app.post('/api/integrations/line/connections', async (request, response) => {
  if (!lineWorkspaceEnabled && !lineEnabled) {response.status(503).json({error: {message: 'LINE connections are not enabled'}}); return;}
  if (!request.auth) {response.status(401).json({error: {message: 'Authentication required'}}); return;}
  const {channelId, channelSecret, accessToken} = request.body ?? {};
  if (typeof channelId !== 'string' || !/^\d{1,32}$/.test(channelId.trim()) ||
    typeof channelSecret !== 'string' || !/^[!-~]{1,256}$/.test(channelSecret.trim()) ||
    typeof accessToken !== 'string' || !/^[!-~]{1,4096}$/.test(accessToken.trim())) {
    response.status(400).json({error: {message: 'LINE_INVALID_CREDENTIALS'}}); return;
  }
  try {
    const connection = await registerLineConnection({workspaceId: request.auth.workspaceId, channelId: channelId.trim(), channelSecret: channelSecret.trim(), accessToken: accessToken.trim()});
    response.status(201).json({data: connection});
  } catch (error) {
    response.status(error instanceof LineWebhookError ? error.statusCode : 503)
      .json({error: {message: error instanceof LineWebhookError ? error.code : 'LINE_CONNECTION_UNAVAILABLE'}});
  }
});

app.post('/api/integrations/line/disconnect', async (request, response) => {
  if (!lineWorkspaceEnabled && !lineEnabled) {response.status(503).json({error: {message: 'LINE connections are not enabled'}}); return;}
  if (!request.auth) {response.status(401).json({error: {message: 'Authentication required'}}); return;}
  try {
    await disconnectLineConnection(request.auth.workspaceId);
    response.json({data: {ok: true}});
  } catch {response.status(503).json({error: {message: 'LINE_DISCONNECT_UNAVAILABLE'}});}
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
    if (gmailWorkspaceEnabled && linkedContext) {
      response.status(404).json({error: {message: 'Pending review item not found'}});
      return;
    }
    const result = linkedContext
      ? await resolveLinkedReview(authRequired() ? (request.auth ? sessionLinkingOperator({id: request.auth.id, workspaceId: request.auth.workspaceId}) : (() => {throw new LinkingError(401, 'Authentication required');})()) : authenticateLinkingOperator(request.header('authorization')), request.params.id, payload.action, payload.value, payload.expectedLinkVersion as number)
      : await resolveReviewItem(request.params.id, payload.action, payload.value, request.auth?.id ?? 'local-user');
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


function gmailRead<T>(request: Request, work: () => Promise<T>) {
  return gmailWorkspaceEnabled && request.auth ? runWorkspaceTransaction(request.auth.workspaceId, work) : work();
}

function gmailWrite<T>(request: Request, work: () => Promise<T>) {
  return gmailWorkspaceEnabled && request.auth ? runGmailWorkspaceOperation(request.auth.workspaceId, work) : work();
}

app.get('/api/integrations/gmail/status', async (request, response) => {
  try {
    response.setHeader('Cache-Control', 'no-store');
    response.json({data: await gmailRead(request, getGmailStatus)});
  } catch {
    response.status(500).json({error: {message: 'Failed to load Gmail status'}});
  }
});

app.route('/api/integrations/gmail/auth').get(async (request, response) => gmailAuth(request, response))
  .post(async (request, response) => gmailAuth(request, response));
async function gmailAuth(request: Request, response: express.Response) {
  try {
    if (!request.auth) {response.status(401).json({error: {message: 'Authentication required'}}); return;}
    const {id: userId, workspaceId} = request.auth;
    const result = await gmailWrite(request, () => prepareGmailAuth({userId, workspaceId}));
    response.setHeader('Cache-Control', 'no-store');
    response.setHeader('Set-Cookie', [createCookie('casebee_gmail_state', result.state, {maxAge: 600, httpOnly: true, sameSite: 'Lax'}), createCookie('casebee_gmail_verifier', result.codeVerifier, {maxAge: 600, httpOnly: true, sameSite: 'Lax'})]);
    response.json({data: {url: result.url}});
  } catch (error) {
    response.status(error instanceof GmailOperationInProgress ? 409 : 500).json({error: {message: 'Failed to create Gmail auth URL'}});
  }
}

const gmailCallbackErrors = {
  callback_mismatch: [400, '找不到相符的 Gmail 授權請求，請從設定重新開始。'],
  invalid_state: [400, 'Gmail 授權請求已過期、已處理，或與目前工作區不符。請從設定重新開始。'],
  invalid_grant: [400, 'Google 已拒絕或撤銷這次授權，請從設定重新開始。'],
  oauth_client_rejected: [503, 'Google 拒絕 Gmail OAuth 用戶端，請通知管理者。'],
  token_exchange_failed: [503, '目前無法完成 Google 授權，請稍後再試。'],
  gmail_scope_missing: [400, '請重新授權並在 Google 同意 Gmail 讀取權限。'],
  access_token_unusable: [400, 'Google 未提供有效的 Gmail 授權，請從設定重新開始。'],
  account_lookup_failed: [503, '無法確認 Gmail 帳號，請重新授權。'],
  connection_storage_failed: [503, '目前無法儲存 Gmail 連線，請通知管理者。'],
  workspace_busy: [409, '此工作區正在處理另一筆 Gmail 操作，請稍後再試。'],
  workspace_transaction_failed: [503, '目前無法驗證 Gmail 工作區，請通知管理者。'],
} as const;

app.get('/api/integrations/gmail/callback', async (request, response) => {
  const code = typeof request.query.code === 'string' ? request.query.code : '';
  const state = typeof request.query.state === 'string' ? request.query.state : '';
  const cookies = parseCookies(request.header('cookie'));
  response.setHeader('Cache-Control', 'no-store');
  response.setHeader('Referrer-Policy', 'no-referrer');
  response.type('text');
  const fail = (reason: keyof typeof gmailCallbackErrors) => {
    const [status, message] = gmailCallbackErrors[reason];
    console.warn('Gmail OAuth callback:', reason);
    response.status(status).send(`${message} (${reason})`);
  };
  const stateMatches = Boolean(state && cookies.casebee_gmail_state === state);
  if (stateMatches) {
    response.setHeader('Set-Cookie', [createCookie('casebee_gmail_state', '', {maxAge: 0, httpOnly: true, sameSite: 'Lax'}), createCookie('casebee_gmail_verifier', '', {maxAge: 0, httpOnly: true, sameSite: 'Lax'})]);
  }
  if (!request.auth || !code || !stateMatches || !cookies.casebee_gmail_verifier) {
    fail('callback_mismatch');
    return;
  }

  try {
    const {id: userId, workspaceId} = request.auth;
    const result = await gmailWrite(request, () => handleGmailCallback({code, state, codeVerifier: cookies.casebee_gmail_verifier, userId, workspaceId}));
    if (result === 'connected') response.send('Gmail 已連接。請關閉此頁並回到 CaseBee。');
    else fail(result);
  } catch (error) {
    fail(error instanceof GmailOperationInProgress ? 'workspace_busy' : 'workspace_transaction_failed');
  }
});

app.post('/api/integrations/gmail/disconnect', async (request, response) => {
  if (!gmailWorkspaceEnabled || !request.auth) {
    response.status(404).json({error: {message: 'Gmail Workspace is not enabled'}});
    return;
  }
  try {
    const {workspaceId} = request.auth;
    await gmailWrite(request, () => disconnectGmail(workspaceId));
    response.json({data: {ok: true}});
  } catch (error) {
    response.status(error instanceof GmailOperationInProgress ? 409 : 503).json({error: {message: 'Gmail disconnect unavailable'}});
  }
});

const gmailSyncErrorMessages: Record<GmailSyncError['code'], string> = {
  not_configured: 'Gmail 尚未完成設定，請通知管理者。',
  not_connected: '請先連接 Gmail。',
  expired_without_refresh: 'Gmail 授權已過期，請重新授權。',
  refresh_rejected: 'Google 拒絕更新 Gmail 授權，請重新授權。',
  authorization_rejected: 'Google 拒絕目前的 Gmail 授權，請重新授權。',
  gmail_api_disabled: 'Google Cloud 專案未啟用 Gmail API，請通知管理者。',
  gmail_api_denied: 'Google 拒絕 Gmail 同步，請通知管理者檢查權限或政策。',
  gmail_rate_limited: 'Gmail 同步已達頻率限制，請稍後重試。',
  gmail_api_unavailable: '目前無法讀取 Gmail，請稍後重試。',
  database_permission: '工作區資料庫拒絕同步寫入或讀取，請通知管理者。',
  database_error: '工作區資料庫暫時無法完成同步，請通知管理者。',
  sync_busy: '此工作區正在同步或連接 Gmail，請稍後再試。',
  sync_error: 'CaseBee 無法完成 Gmail 同步，請通知管理者。',
};

app.post('/api/integrations/gmail/poll', async (request, response) => {
  try {
    const result = await gmailWrite(request, () => pollGmailMessages(undefined, request.body?.continue === true));
    if (gmailWorkspaceEnabled) {
      const {checkedCount, importedCount, skippedCount, emptyCount, failedCount, hasMore, skipped} = result;
      response.json({data: {checkedCount, importedCount, skippedCount, emptyCount, failedCount, hasMore, skipped: skipped.map(({category}) => ({category}))}});
    } else response.json({data: result});
  } catch (error) {
    if (gmailWorkspaceEnabled) {
      const failure = error instanceof GmailOperationInProgress ? new GmailSyncError('sync_busy', 409) : classifyGmailSyncError(error);
      const {code, status, upstreamStatus} = failure;
      console.warn('Gmail manual sync failed', {code, status, upstreamStatus});
      response.status(status).json({error: {message: gmailSyncErrorMessages[code], code}});
      return;
    }
    const message = error instanceof Error ? error.message : 'Failed to poll Gmail';
    const status = message.includes('not connected') || message.includes('not configured') ? 400 : 500;
    response.status(status).json({error: {message}});
  }
});

app.get('/api/integrations/gmail/skipped', async (request, response) => {
  const status = request.query.status === 'restored' || request.query.status === 'all' ? request.query.status : 'pending';
  try {
    response.json({data: await gmailRead(request, () => findGmailSkippedMessages(status))});
  } catch (error) {
    response.status(500).json({error: {message: !gmailWorkspaceEnabled && error instanceof Error ? error.message : 'Failed to load skipped Gmail messages'}});
  }
});

app.post('/api/integrations/gmail/skipped/:id/import', async (request, response) => {
  try {
    const result = await gmailWrite(request, () => importSkippedGmailMessage(request.params.id));
    if (!result) {
      response.status(404).json({error: {message: 'Skipped Gmail message not found'}});
      return;
    }
    response.json({data: result});
  } catch (error) {
    response.status(error instanceof GmailOperationInProgress ? 409 : 500).json({error: {message: gmailWorkspaceEnabled ? 'Failed to import skipped Gmail message' : error instanceof Error ? error.message : 'Failed to import skipped Gmail message'}});
  }
});

if (serveWeb) {
  app.use('/api', (_request, response) => {response.status(404).json({error: {message: 'API route not found'}});});
  app.get('/', (_request, response) => {response.sendFile(webIndex, {headers: {'Cache-Control': 'no-cache'}});});
  app.use(express.static(webDist, {index: false, redirect: false, dotfiles: 'deny'}));
}

if (loginOnly) await assertWorkspaceSecurity();
if (gmailWorkspaceEnabled) await assertGmailOAuthStateSecurity();
if (lineWorkspaceEnabled) await assertLineWorkspaceSecurity();

app.listen(port, () => {
  console.log(`Casebee API listening on http://localhost:${port}`);
  if (authRequired()) {
    if (!privateDataAccessEnabled()) return;
    void Promise.all([hasWorkspaceSecurity(), hasPlatformSecurity()]).then(([workspaceReady, platformReady]) => {
      if (workspaceReady && platformReady) {
        startGmailPollingScheduler();
        if (lineEnabled) startLinePollingScheduler();
      } else console.warn('Platform schedulers disabled until Workspace and integration security checks pass');
    });
  } else {
    startGmailPollingScheduler();
    if (lineEnabled) startLinePollingScheduler();
  }
});
