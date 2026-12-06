import type {AiExtraction, AiReviewDetail, AiReviewHistoryItem, AiReviewItem, Alert, CaseDetail, CaseRecord, CaseStatus, CreateRagExampleInput, CustomerDetail, CustomerSummary, Deliverable, GmailSkippedMessage, LineIntegrationStatus, MessageEvent, MessageReplyStatusHistoryItem, Platform, RagExample, ReplyStatus, RuleScheduleStatus, ThreadAwareExtractionResult} from '@casebee/shared';
import type {CrossPlatformLinkContext} from '@casebee/shared';

const apiBaseUrl = import.meta.env.VITE_API_BASE_URL ?? (import.meta.env.PROD ? '' : 'http://localhost:4000');
export const isDemoMode = import.meta.env.VITE_DEMO_MODE === 'true';
export const authRequired = import.meta.env.VITE_AUTH_REQUIRED === 'true';
export const privateDataAccessEnabled = import.meta.env.VITE_DATA_ACCESS_ENABLED === 'true';
export const workspacePreviewEnabled = import.meta.env.VITE_WORKSPACE_PREVIEW_ENABLED === 'true';
export const lineWorkspaceEnabled = import.meta.env.VITE_LINE_WORKSPACE_ENABLED === 'true';
export const gmailWorkspaceEnabled = import.meta.env.VITE_GMAIL_WORKSPACE_ENABLED === 'true';
export const usesSyntheticWorkspace = isDemoMode || workspacePreviewEnabled;
export const authExpiredEvent = 'casebee:auth-expired';

let previewSession: symbol | null = null;
let resetPreviewData: (() => void) | undefined;

export function openWorkspacePreview() {
  closeWorkspacePreview();
  previewSession = Symbol();
}

export function closeWorkspacePreview() {
  previewSession = null;
  resetPreviewData?.();
  resetPreviewData = undefined;
}

async function syntheticRequest<T>(request: (fixtures: typeof import('./demoApi')) => T): Promise<T> {
  const session = previewSession;
  const fixtures = await import('./demoApi');
  if (workspacePreviewEnabled) {
    if (!session || session !== previewSession) throw new Error('Workspace preview session is closed');
    if (!resetPreviewData) {
      fixtures.resetDemoState();
      resetPreviewData = fixtures.resetDemoState;
    }
  }
  return request(fixtures);
}

export interface AuthUser {
  id: string;
  email: string | null;
  displayName: string;
  workspaceId: string;
  provider: string;
  expiresAt: string | null;
}

function csrfToken() {
  const item = document.cookie.split('; ').find((entry) => entry.startsWith('casebee_csrf='));
  return item ? decodeURIComponent(item.slice('casebee_csrf='.length)) : '';
}

export async function getAuthUser() {
  const response = await fetch(`${apiBaseUrl}/api/auth/me`, authRequestOptions());
  if (response.status === 401) return null;
  if (!response.ok) throw new Error(`Authentication unavailable (${response.status})`);
  const payload = await response.json() as {data?: AuthUser};
  if (!payload.data?.id || !payload.data.workspaceId) throw new Error('Invalid Session response');
  return payload.data;
}

export async function initializeCsrf() {
  const response = await fetch(`${apiBaseUrl}/api/auth/csrf`, authRequestOptions());
  if (response.status === 401) return false;
  if (!response.ok) throw new Error(`CSRF initialization failed (${response.status})`);
  const payload = await response.json() as {data?: {token?: string}};
  if (!payload.data?.token || csrfToken() !== payload.data.token) throw new Error('CSRF cookie is unavailable');
  return true;
}

function authRequestOptions(): RequestInit {
  return {credentials: 'include', cache: 'no-store', redirect: 'error', signal: AbortSignal.timeout(12_000)};
}

export async function startGoogleLogin() {
  const response = await fetch(`${apiBaseUrl}/api/auth/google/start`, {
    ...authRequestOptions(), headers: {Accept: 'application/json'},
  });
  if (!response.ok) throw new Error('Google login unavailable');
  const payload = await response.json() as {data?: {url?: string}};
  if (typeof payload.data?.url !== 'string' || !payload.data.url) throw new Error('Invalid Google login response');
  return payload.data.url;
}

export async function logout() {
  const response = await fetch(`${apiBaseUrl}/api/auth/logout`, {
    ...authRequestOptions(), method: 'POST', headers: {'X-CSRF-Token': csrfToken()},
  });
  if (!response.ok) throw new Error(`Logout failed (${response.status})`);
  const payload = await response.json() as {data?: {ok?: boolean}};
  if (payload.data?.ok !== true) throw new Error('Invalid logout response');
}

function requestHeaders(body?: unknown) {
  const token = csrfToken();
  return { ...(body === undefined ? {} : {'Content-Type': 'application/json'}), ...(token ? {'X-CSRF-Token': token} : {}) };
}

function notifyAuthExpired(response: Response) {
  if (response.status === 401) {
    window.dispatchEvent(new Event(authExpiredEvent));
  }
}

// Linking credentials are scoped to these requests, never to the existing API client.
async function linkingRequest<T>(token: string | undefined, path: string, body?: unknown): Promise<T> {
  if (!isDemoMode && !authRequired && !token?.trim()) throw new Error('An operator token is required.');
  if (usesSyntheticWorkspace) return syntheticRequest((fixtures) => fixtures.demoLinkingRequest<T>(path, body));
  const response = await fetch(`${apiBaseUrl}/api/linking${path}`, {
    method: body === undefined ? 'GET' : 'POST',
     headers: {...(token ? {Authorization: `Bearer ${token}`} : {}), ...requestHeaders(body)},
    body: body === undefined ? undefined : JSON.stringify(body),
    cache: 'no-store',
    credentials: 'include',
    redirect: 'error',
  });
  const payload: unknown = await response.json().catch(() => null);
  notifyAuthExpired(response);
  if (!response.ok) {
    const detail = payload && typeof payload === 'object' && 'error' in payload ? payload.error : null;
    const message = detail && typeof detail === 'object' && 'message' in detail && typeof detail.message === 'string'
      ? detail.message : `Linking unavailable (${response.status}). Server configuration and operator authorization are required.`;
     throw new Error(token ? message.replaceAll(token, '[redacted]') : message);
  }
  if (!payload || typeof payload !== 'object' || !('data' in payload)) throw new Error('Invalid linking response.');
  return payload.data as T;
}

export const linkingApi = {
  context: (token?: string) => linkingRequest<CrossPlatformLinkContext>(token, '/context'),
  linkIdentity: (token: string | undefined, input: {sourceMessageId: string; targetCustomerId: string; expectedSourceCaseId: string | null; expectedLinkVersion?: number; confirmed: true}) =>
    linkingRequest<unknown>(token, '/identity-links', input),
  unlinkIdentity: (token: string | undefined, id: string, expectedVersion: number) =>
    linkingRequest<unknown>(token, `/identity-links/${encodeURIComponent(id)}/unlink`, {expectedVersion, confirmed: true}),
  linkCase: (token: string | undefined, input: {messageId: string; targetCaseId: string; expectedSourceCaseId: string | null; expectedLinkVersion?: number; confirmed: true}) =>
    linkingRequest<unknown>(token, '/case-links', input),
  unlinkCase: (token: string | undefined, id: string, expectedVersion: number) =>
    linkingRequest<unknown>(token, `/case-links/${encodeURIComponent(id)}/unlink`, {expectedVersion, confirmed: true}),
  propose: (token: string | undefined, id: string, expectedVersion: number) =>
    linkingRequest<unknown>(token, `/case-links/${encodeURIComponent(id)}/propose`, {expectedVersion, confirmed: true}),
  resolve: (token: string | undefined, id: string, action: 'apply' | 'keep' | 'edit', expectedLinkVersion: number, value?: unknown) =>
    linkingRequest<{item: AiReviewItem; history: AiReviewHistoryItem}>(token, `/reviews/${encodeURIComponent(id)}/resolve`, {action, expectedLinkVersion, ...(action === 'edit' ? {value} : {})}),
};

interface ApiResponse<T> {
  data: T;
}

async function request<T>(path: string): Promise<T> {
  if (usesSyntheticWorkspace) return syntheticRequest((fixtures) => fixtures.demoRequest<T>(path));
  const response = await fetch(`${apiBaseUrl}${path}`, {credentials: 'include', cache: 'no-store'});

  notifyAuthExpired(response);
  if (!response.ok) {
    throw new Error(`API request failed: ${response.status}`);
  }

  const payload = (await response.json()) as ApiResponse<T>;
  return payload.data;
}

async function post<T>(path: string, body: unknown, readError?: (response: Response) => Promise<Error>): Promise<T> {
  if (usesSyntheticWorkspace) return syntheticRequest((fixtures) => fixtures.demoPost<T>(path, body));
  const response = await fetch(`${apiBaseUrl}${path}`, {
    method: 'POST',
    headers: requestHeaders(body),
    credentials: 'include',
    body: JSON.stringify(body),
  });

  notifyAuthExpired(response);
  if (!response.ok) {
    if (readError) throw await readError(response);
    throw new Error(`API request failed: ${response.status}`);
  }

  const payload = (await response.json()) as ApiResponse<T>;
  return payload.data;
}

async function patch<T>(path: string, body: unknown): Promise<T> {
  if (usesSyntheticWorkspace) return syntheticRequest((fixtures) => fixtures.demoPatch<T>(path, body));
  const response = await fetch(`${apiBaseUrl}${path}`, {
    method: 'PATCH',
    headers: requestHeaders(body),
    credentials: 'include',
    body: JSON.stringify(body),
  });

  notifyAuthExpired(response);
  if (!response.ok) {
    throw new Error(`API request failed: ${response.status}`);
  }

  const payload = (await response.json()) as ApiResponse<T>;
  return payload.data;
}

export function getCases() {
  return request<CaseRecord[]>('/api/cases');
}

export function getCustomers() {
  return request<CustomerSummary[]>('/api/customers');
}

export function getCustomerDetail(id: string) {
  return request<CustomerDetail>(`/api/customers/${id}/details`);
}

export function getCaseDetail(id: string, options: {includeExcluded?: boolean} = {}) {
  return request<CaseDetail>(`/api/cases/${id}/details${options.includeExcluded ? '?includeExcluded=true' : ''}`);
}

export function updateCaseStatus(id: string, status: CaseStatus) {
  return patch<CaseRecord>(`/api/cases/${id}`, {status});
}

export function updateCase(id: string, input: {status?: CaseStatus; quoteAmount?: number | null; expectedDeadline?: string | null; deliverables?: Deliverable[] | null; summary?: string}) {
  return patch<CaseRecord>(`/api/cases/${id}`, input);
}

export function markCaseNonCase(id: string, reason: string) {
  return post<{case: CaseRecord; caseDetail: CaseDetail | null}>(`/api/cases/${id}/mark-non-case`, {reason});
}

export function restoreCase(id: string) {
  return post<{case: CaseRecord; caseDetail: CaseDetail | null}>(`/api/cases/${id}/restore`, {});
}

export function resolveAlert(id: string) {
  return patch<Alert>(`/api/alerts/${id}/resolve`, {});
}

export interface MessageExclusionRule {
  id: string;
  platform: Platform;
  matchType: 'sender_email';
  matchValue: string;
  reason: string;
  sourceMessageId: string | null;
  isActive: boolean;
  createdAt: string;
  updatedAt: string;
}

export function getMessages(visibility: 'active' | 'excluded' | 'all' = 'active') {
  return request<MessageEvent[]>(`/api/messages?visibility=${visibility}`);
}

export function excludeMessage(id: string, reason: string) {
  return post<{message: MessageEvent; excludedCaseId: string | null; learnedRule: unknown | null}>(`/api/messages/${id}/exclude`, {reason});
}

export function excludeSenderForMessage(id: string, reason: string) {
  return post<{message: MessageEvent; excludedCaseId: string | null; learnedRule: MessageExclusionRule | null}>(`/api/messages/${id}/exclude-sender`, {reason});
}

export function restoreMessage(id: string) {
  return post<{message: MessageEvent; restoredCaseId: string | null}>(`/api/messages/${id}/restore`, {});
}

export function getMessageExclusionRules() {
  return request<MessageExclusionRule[]>('/api/message-exclusion-rules');
}

export function updateMessageExclusionRule(id: string, isActive: boolean) {
  return patch<MessageExclusionRule>(`/api/message-exclusion-rules/${id}`, {isActive});
}

export function updateMessageReplyStatus(id: string, replyStatus: ReplyStatus) {
  return patch<MessageEvent>(`/api/messages/${id}/reply-status`, {replyStatus});
}

export function getMessageReplyStatusHistory(id: string) {
  return request<MessageReplyStatusHistoryItem[]>(`/api/messages/${id}/reply-status-history`);
}

export function reanalyzeMessage(id: string) {
  return post<ImportPipelineResult & {caseDetail: CaseDetail | null}>(`/api/messages/${id}/reanalyze`, {});
}

export function getMessageReview(id: string) {
  return request<AiReviewDetail>(`/api/messages/${id}/review`);
}

export function resolveReview(id: string, input: {action: 'apply' | 'keep' | 'edit'; value?: unknown}) {
  return post<{item: AiReviewItem; history: AiReviewHistoryItem}>(`/api/reviews/${id}/resolve`, input);
}

export interface ImportPipelineResult {
  message: MessageEvent;
  extraction: AiExtraction;
  case: CaseRecord;
  alerts: Alert[];
  modelName: string;
  similarCases: RagExample[];
  threadContext?: ThreadAwareExtractionResult;
  reviewItems?: AiReviewItem[];
}

export function importMessage(input: {platform: Platform; senderName: string; text: string}) {
  return post<ImportPipelineResult>('/api/messages/import', input);
}

export function getGmailAuthUrl() {
  if (gmailWorkspaceEnabled) return post<{url: string}>('/api/integrations/gmail/auth', {});
  return request<{url: string}>('/api/integrations/gmail/auth');
}

export function disconnectGmail() {
  return post<{ok: boolean}>('/api/integrations/gmail/disconnect', {});
}

export function getGmailStatus() {
  return request<{configured: boolean; connected: boolean; connectionId?: string | null; lastError?: string | null; accountEmail: string | null; lastSyncedAt: string | null; redirectUri: string; autoPollEnabled: boolean; autoPollIntervalSeconds: number; hasMore?: boolean}>('/api/integrations/gmail/status');
}

export function getLineStatus() {
  return request<LineIntegrationStatus>('/api/integrations/line/status');
}

export function connectLine(input: {channelId: string; channelSecret: string; accessToken: string}) {
  return post<{id: string; channelId: string}>('/api/integrations/line/connections', input, async (response) => {
    const payload = await response.json().catch(() => null);
    return new Error(typeof payload?.error?.message === 'string' ? payload.error.message : 'LINE_CONNECTION_UNAVAILABLE');
  });
}

export function disconnectLine() {
  return post<{ok: boolean}>('/api/integrations/line/disconnect', {});
}

async function readGmailSyncError(response: Response) {
  const payload = await response.json().catch(() => null) as {error?: {code?: unknown; message?: unknown}} | null;
  const {code, message} = payload?.error ?? {};
  if (typeof code === 'string' && /^[a-z_]{1,32}$/.test(code) && typeof message === 'string') {
    return new Error(`${message} (${code})`);
  }
  return new Error('Gmail 同步失敗。請重新檢查連線後重試。');
}

export function pollGmail(continuePrevious = false) {
  return post<{
    checkedCount: number;
    importedCount: number;
    skippedCount: number;
    emptyCount: number;
    failedCount: number;
    hasMore?: boolean;
    skipped: Array<{category: string}>;
  }>('/api/integrations/gmail/poll', continuePrevious ? {continue: true} : {}, readGmailSyncError);
}

export function getSkippedGmailMessages(status: 'pending' | 'restored' | 'all' = 'pending') {
  return request<GmailSkippedMessage[]>(`/api/integrations/gmail/skipped?status=${status}`);
}

export function importSkippedGmailMessage(id: string) {
  return post<{skipped: GmailSkippedMessage; result: ImportPipelineResult | null; existingMessage: MessageEvent | null; alreadyRestored: boolean}>(`/api/integrations/gmail/skipped/${id}/import`, {});
}

export function importDemoMessages() {
  return post<{
    importedCount: number;
    skippedCount: number;
    imported: ImportPipelineResult[];
    skipped: Array<{demoMessageId: string; messageId: string}>;
  }>('/api/demo/import', {});
}

export function runRules() {
  return post<{checkedCount: number; createdCount: number; thresholdHours: number; alerts: Alert[]}>('/api/rules/run', {});
}

export function getRuleStatus() {
  return request<RuleScheduleStatus>('/api/rules/status');
}

export function getRagExamples() {
  return request<RagExample[]>('/api/rag/examples');
}

export function createRagExample(input: CreateRagExampleInput) {
  return post<RagExample>('/api/rag/examples', input);
}

export function deactivateRagExample(id: string) {
  return patch<RagExample>(`/api/rag/examples/${id}/deactivate`, {});
}
