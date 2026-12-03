import type {CaseStatus, Platform, ReplyStatus} from '@casebee/shared';
import {demoExcludeMessage, demoGetCaseDetail, demoGetCaseReview, demoGetCases, demoGetCustomerDetail, demoGetCustomers, demoGetExclusionRules, demoGetGmailStatus, demoGetLineStatus, demoGetMessages, demoGetRagExamples, demoGetReplyHistory, demoGetRuleStatus, demoGetSkipped, demoImportMessage, demoLink, demoMarkCaseNonCase, demoReanalyze, demoResolveAlert, demoResolveReview, demoRestoreCase, demoRestoreMessage, demoUpdateCase, demoUpdateCaseStatus, demoUpdateReplyStatus} from './demoStore';

export {resetDemoState} from './demoStore';

export function demoRequest<T>(path: string): T {
  const [rawPath, query] = path.split('?');
  if (rawPath === '/api/cases') return demoGetCases() as T;
  if (rawPath === '/api/customers') return demoGetCustomers() as T;
  if (rawPath.startsWith('/api/customers/') && rawPath.endsWith('/details')) return demoGetCustomerDetail(rawPath.split('/')[3]) as T;
  if (rawPath.startsWith('/api/cases/') && rawPath.endsWith('/details')) return demoGetCaseDetail(rawPath.split('/')[3], query === 'includeExcluded=true') as T;
  if (rawPath === '/api/messages') return demoGetMessages(new URLSearchParams(query).get('visibility') as 'active' | 'excluded' | 'all' || 'active') as T;
  if (rawPath.startsWith('/api/messages/') && rawPath.endsWith('/review')) return demoGetCaseReview(rawPath.split('/')[3]) as T;
  if (rawPath.startsWith('/api/messages/') && rawPath.endsWith('/reply-status-history')) return demoGetReplyHistory(rawPath.split('/')[3]) as T;
  if (rawPath === '/api/integrations/gmail/status') return demoGetGmailStatus() as T;
  if (rawPath === '/api/integrations/line/status') return demoGetLineStatus() as T;
  if (rawPath === '/api/integrations/gmail/skipped') return demoGetSkipped() as T;
  if (rawPath === '/api/rules/status') return demoGetRuleStatus() as T;
  if (rawPath === '/api/rag/examples') return demoGetRagExamples() as T;
  if (rawPath === '/api/message-exclusion-rules') return demoGetExclusionRules() as T;
  throw new Error(`Demo GET not supported: ${path}`);
}

export function demoPost<T>(path: string, body: any): T {
  if (path === '/api/messages/import') return demoImportMessage(body) as T;
  if (path === '/api/demo/import') return {importedCount: 0, skippedCount: 0, imported: [], skipped: []} as T;
  if (path === '/api/rules/run') return {checkedCount: 0, createdCount: 0, thresholdHours: 24, alerts: []} as T;
  if (path.endsWith('/exclude')) return demoExcludeMessage(path.split('/')[3], body.reason) as T;
  if (path.endsWith('/exclude-sender')) return demoExcludeMessage(path.split('/')[3], body.reason) as T;
  if (path.endsWith('/restore')) return path.startsWith('/api/cases/') ? demoRestoreCase(path.split('/')[3]) as T : demoRestoreMessage(path.split('/')[3]) as T;
  if (path.endsWith('/reanalyze')) return demoReanalyze(path.split('/')[3]) as T;
  if (path.startsWith('/api/reviews/')) return demoResolveReview(path.split('/')[3], body.action, body.value) as T;
  throw new Error(`Demo POST not supported: ${path}`);
}

export function demoPatch<T>(path: string, body: any): T {
  if (path.startsWith('/api/cases/') && !path.includes('/')) return demoUpdateCase(path.split('/')[3], body) as T;
  if (path.match(/^\/api\/cases\/[^/]+$/)) return demoUpdateCase(path.split('/')[3], body) as T;
  if (path.startsWith('/api/alerts/')) return demoResolveAlert(path.split('/')[3]) as T;
  if (path.endsWith('/reply-status')) return demoUpdateReplyStatus(path.split('/')[3], body.replyStatus as ReplyStatus) as T;
  if (path.startsWith('/api/message-exclusion-rules/')) return {id: path.split('/')[3], isActive: body.isActive} as T;
  if (path.startsWith('/api/rag/examples/')) return demoGetRagExamples().find((item) => item.id === path.split('/')[4]) as T;
  throw new Error(`Demo PATCH not supported: ${path}`);
}

export function demoLinkingRequest<T>(path: string, body?: unknown): T { return demoLink(path, body) as T; }
