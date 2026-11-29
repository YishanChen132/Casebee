import type {AiExtraction, AiReviewDetail, AiReviewHistoryItem, AiReviewItem, Alert, CaseDetail, CaseRecord, CaseStatus, CrossPlatformLinkContext, Customer, CustomerDetail, CustomerSummary, Deliverable, GmailSkippedMessage, MessageEvent, MessageReplyStatusHistoryItem, Platform, RagExample, ReplyStatus, RuleScheduleStatus} from '@casebee/shared';

const now = '2026-11-29T09:00:00.000Z';

const customers: Customer[] = [
  {id: 'demo-customer-sunny-gmail', name: '晴天行銷工作室', platform: 'Gmail', contactHandle: 'hello@sunny-demo.example', lastContactAt: now},
  {id: 'demo-customer-sunny-line', name: '晴天行銷工作室', platform: 'LINE', contactHandle: 'LINE: sunny-demo', lastContactAt: now, connectionId: 'demo-line-connection', externalSenderId: 'line-sunny-demo'},
  {id: 'demo-customer-forest', name: '森木科技', platform: 'Gmail', contactHandle: 'contact@forest-demo.example', lastContactAt: '2026-11-27T03:00:00.000Z'},
  {id: 'demo-customer-island', name: '小島咖啡', platform: 'LINE', contactHandle: 'LINE: island-demo', lastContactAt: '2026-11-26T06:30:00.000Z', connectionId: 'demo-line-connection', externalSenderId: 'line-island-demo'},
];

const cases: CaseRecord[] = [
  {
    id: 'demo-case-sunny-reels', code: '#DEMO-001', customerId: 'demo-customer-sunny-gmail', customerName: '晴天行銷工作室', title: 'Reels 影片企劃與製作', platform: 'Gmail', status: '已報價', caseStage: 'quotation', projectItem: 'Reels 影片製作', quoteAmount: 18000, expectedDeadline: '下週五', submissionDeadline: '下週五', publishDeadline: null, deliverables: [{name: 'Reels 短影音', quantity: 3, unit: '支'}], deliverablesSource: 'extracted', nextAction: '等待客戶確認報價', nextActionSource: 'inferred', requiredMaterials: ['品牌素材'], providedMaterials: ['品牌素材'], summary: '晴天行銷希望製作三支 Reels，已確認預算與初版期限，等待客戶回覆報價。', riskLevel: 'warning', missingFields: ['required_materials'], createdAt: '2026-11-27T02:00:00.000Z', updatedAt: now,
  },
  {
    id: 'demo-case-forest-site', code: '#DEMO-002', customerId: 'demo-customer-forest', customerName: '森木科技', title: '企業官網重新設計', platform: 'Gmail', status: '進行中', caseStage: 'execution', projectItem: '企業官網設計', quoteAmount: 98000, expectedDeadline: '2026-12-18', submissionDeadline: '2026-12-10', publishDeadline: '2026-12-18', deliverables: [{name: '網站首頁與內頁', quantity: 1, unit: '式'}], deliverablesSource: 'extracted', nextAction: '等待客戶提供產品素材', nextActionSource: 'inferred', requiredMaterials: ['產品照片'], providedMaterials: [], summary: '森木科技已確認合作，現階段等待產品素材後進入網站視覺設計。', riskLevel: 'normal', missingFields: ['required_materials'], createdAt: '2026-11-24T02:00:00.000Z', updatedAt: '2026-11-28T05:00:00.000Z',
  },
  {
    id: 'demo-case-island-posts', code: '#DEMO-003', customerId: 'demo-customer-island', customerName: '小島咖啡', title: '社群貼文視覺設計', platform: 'LINE', status: '等待回覆', caseStage: 'quotation', projectItem: 'IG 貼文設計', quoteAmount: 8000, expectedDeadline: '本週五', submissionDeadline: null, publishDeadline: null, deliverables: [{name: 'IG 貼文', quantity: 3, unit: '張'}], deliverablesSource: 'extracted', nextAction: '確認追加張數與報價', nextActionSource: 'inferred', requiredMaterials: [], providedMaterials: [], summary: '小島咖啡詢問三張 IG 貼文設計，後續提出追加需求，等待確認新範圍。', riskLevel: 'danger', missingFields: ['scope'], createdAt: '2026-11-25T06:00:00.000Z', updatedAt: '2026-11-28T08:00:00.000Z',
  },
];

const messages: MessageEvent[] = [
  {id: 'demo-message-sunny-gmail', platform: 'Gmail', senderId: 'sunny-gmail-sender', senderName: '晴天行銷工作室', text: 'Subject: Reels 影片報價詢問\n\n我們想製作三支 Reels 短影音，預算約 18000，希望下週五前看到初版，請提供報價與合作方式。', timestamp: '2026-11-27T02:00:00.000Z', threadId: 'demo-thread-sunny', caseId: 'demo-case-sunny-reels', reviewStatus: 'pending', needsHumanReview: true, replyStatus: 'pending_reply', replyStatusUpdatedAt: now, replyStatusSource: 'system'},
  {id: 'demo-message-sunny-line', platform: 'LINE', senderId: 'line-sunny-demo', senderName: '晴天行銷工作室', text: '補充一下，品牌素材晚點會從 LINE 傳過去，三支影片都要放直式字幕。', timestamp: '2026-11-27T04:00:00.000Z', threadId: 'demo-thread-sunny-line', connectionId: 'demo-line-connection', externalMessageId: 'demo-line-message-sunny', externalEventId: 'demo-line-event-sunny', conversationType: 'user', externalConversationId: 'line-sunny-demo', replyStatus: 'pending_reply', replyStatusUpdatedAt: now, replyStatusSource: 'system'},
  {id: 'demo-message-forest', platform: 'Gmail', senderId: 'forest-gmail-sender', senderName: '森木科技', text: 'Subject: 官網專案進度\n\n產品素材預計週三提供，收到後請先製作首頁視覺方向。', timestamp: '2026-11-28T05:00:00.000Z', threadId: 'demo-thread-forest', caseId: 'demo-case-forest-site', replyStatus: 'replied', replyStatusUpdatedAt: '2026-11-28T06:00:00.000Z', replyStatusSource: 'user'},
  {id: 'demo-message-island', platform: 'LINE', senderId: 'line-island-demo', senderName: '小島咖啡', text: 'IG 貼文設計那 3 張可以順便幫我改成 5 張嗎？本週想先看到方向。', timestamp: '2026-11-28T08:00:00.000Z', threadId: 'demo-thread-island', connectionId: 'demo-line-connection', externalMessageId: 'demo-line-message-island', externalEventId: 'demo-line-event-island', conversationType: 'user', externalConversationId: 'line-island-demo', caseId: 'demo-case-island-posts', replyStatus: 'pending_reply', replyStatusUpdatedAt: now, replyStatusSource: 'system'},
  {id: 'demo-message-newsletter', platform: 'Gmail', senderId: 'newsletter@demo.example', senderName: 'Demo 訊息通知', text: 'Subject: 本月產品更新電子報\n\n這是一封合成的非商業通知，不應建立案件。', timestamp: '2026-11-29T01:00:00.000Z', threadId: 'demo-thread-newsletter', replyStatus: 'no_reply_needed', replyStatusUpdatedAt: now, replyStatusSource: 'system', excludedAt: now, excludedReason: '合成電子報通知，不建立案件', exclusionSource: 'system_auto_case'},
];

const extraction: AiExtraction = {
  clientName: '晴天行銷工作室', projectItem: 'Reels 影片製作', quoteAmount: 18000, expectedDeadline: '下週五', submissionDeadline: '下週五', publishDeadline: null, deliverables: [{name: 'Reels 短影音', quantity: 3, unit: '支'}], deliverablesSource: 'extracted', nextAction: '等待客戶確認報價', nextActionSource: 'inferred', requiredMaterials: ['品牌素材', '產品照片'], providedMaterials: ['品牌素材'], intent: '詢問 Reels 短影音製作報價', caseStatus: '已報價', missingFields: ['required_materials'], summary: '客戶已提供預算與初版期限，尚缺完整產品素材，適合先回覆報價與合作流程。', suggestedReply: '您好，三支 Reels 短影音的初步報價為 NT$18,000，包含腳本整理、剪輯與直式字幕。若下週五提供初版，請再補充產品照片與品牌素材，我們就能安排製作。',
};

const alerts: Alert[] = [
  {id: 'demo-alert-sunny-material', caseId: 'demo-case-sunny-reels', type: 'missing_fields', title: '仍缺少必要素材', message: 'required_materials 尚未完整確認，報價前請確認客戶提供產品照片。', severity: 'warning', resolvedAt: null, createdAt: now},
  {id: 'demo-alert-island-scope', caseId: 'demo-case-island-posts', type: 'scope_change', title: '需求範圍可能變更', message: '客戶從 3 張增加到 5 張，請重新確認報價與交期。', severity: 'danger', resolvedAt: null, createdAt: now},
];

const similarCases: RagExample[] = [{id: 'demo-rag-reels', title: '短影音報價案例', platform: 'Gmail', projectItem: 'Reels 影片製作', quoteAmount: 16000, outcome: '成交', summary: '先確認影片數量、字幕與素材責任，再提供分段報價。', replyExample: '可先提供報價範圍與素材清單。', isActive: true, caseType: 'quote_inquiry', projectAliases: ['短影音'], typicalMissingFields: ['required_materials'], quoteRangeMin: 12000, quoteRangeMax: 24000, successPattern: '先確認素材與交期', score: 92}];

const review: AiReviewItem = {id: 'demo-review-linked-budget', messageId: 'demo-message-sunny-line', caseId: 'demo-case-sunny-reels', alertId: null, extractionId: 'demo-extraction-linked', dedupKey: 'demo-review-linked-budget', isStale: false, contextLinkId: 'demo-case-link-sunny', field: 'requiredMaterials', existingValue: ['品牌素材'], suggestedValue: ['品牌素材', '產品照片'], source: 'changed', isConflict: true, status: 'pending', resolvedAt: null, createdAt: now};

interface DemoState {
  customers: Customer[];
  cases: CaseRecord[];
  messages: MessageEvent[];
  alerts: Alert[];
  reviews: AiReviewItem[];
  reviewHistory: AiReviewHistoryItem[];
  replyHistory: MessageReplyStatusHistoryItem[];
  identityLinks: CrossPlatformLinkContext['identityLinks'];
  caseLinks: CrossPlatformLinkContext['caseLinks'];
  linkHistory: CrossPlatformLinkContext['history'];
  skipped: GmailSkippedMessage[];
  ragExamples: RagExample[];
  nextSequence: number;
}

function clone<T>(value: T): T {
  return structuredClone(value);
}

function createInitialState(): DemoState {
  return {customers: clone(customers), cases: clone(cases), messages: clone(messages), alerts: clone(alerts), reviews: [clone(review)], reviewHistory: [], replyHistory: [], identityLinks: [], caseLinks: [{id: 'demo-case-link-sunny', messageId: 'demo-message-sunny-line', originalCaseId: null, targetCaseId: 'demo-case-sunny-reels', active: true, version: 1, createdBy: 'Demo Operator', createdAt: now, activatedBy: 'Demo Operator', activatedAt: now, revokedBy: null, revokedAt: null}], linkHistory: [{id: 'demo-link-history-1', identityLinkId: null, caseLinkId: 'demo-case-link-sunny', action: 'linked', actor: 'Demo Operator', version: 1, createdAt: now, details: {source: 'synthetic demo fixture'}}], skipped: [], ragExamples: clone(similarCases), nextSequence: 1};
}

let state = createInitialState();

export function demoGetCases() { return clone(state.cases.filter((item) => !item.excludedAt)); }
export function demoGetCustomers(): CustomerSummary[] {
  return state.customers.map((customer) => {
    const customerCases = state.cases.filter((item) => item.customerId === customer.id && !item.excludedAt);
    return {...clone(customer), caseCount: customerCases.length, activeCaseCount: customerCases.filter((item) => item.status !== '已完成' && item.status !== '已流失').length, riskCaseCount: customerCases.filter((item) => item.riskLevel !== 'normal').length, latestCaseUpdatedAt: customerCases.map((item) => item.updatedAt).sort().at(-1) ?? null};
  });
}
export function demoGetCustomerDetail(id: string): CustomerDetail | null {
  const customer = demoGetCustomers().find((item) => item.id === id);
  if (!customer) return null;
  return {customer, cases: clone(state.cases.filter((item) => item.customerId === id)), messages: clone(state.messages.filter((item) => item.senderName === customer.name && item.platform === customer.platform)), businessProfile: null, businessRiskScore: null};
}

function extractionForCase(caseId: string): AiExtraction {
  if (caseId === 'demo-case-sunny-reels') return clone(extraction);
  const item = state.cases.find((candidate) => candidate.id === caseId)!;
  return {...clone(extraction), clientName: item.customerName, projectItem: item.projectItem, quoteAmount: item.quoteAmount, expectedDeadline: item.expectedDeadline, deliverables: clone(item.deliverables), caseStatus: item.status, summary: item.summary, suggestedReply: `您好，已收到「${item.title}」的最新進度，我們會依目前確認的範圍安排下一步。`};
}
function detailForCase(caseId: string, includeExcluded = false): CaseDetail | null {
  const item = state.cases.find((candidate) => candidate.id === caseId);
  if (!item || (!includeExcluded && item.excludedAt)) return null;
  return {case: clone(item), messages: clone(state.messages.filter((message) => message.caseId === caseId)), alerts: clone(state.alerts.filter((alert) => alert.caseId === caseId)), aiExtractions: [extractionForCase(caseId)], businessProfile: null, businessRiskScore: null, similarCases: clone(state.ragExamples)};
}
export function demoGetCaseDetail(id: string, includeExcluded = false) { return detailForCase(id, includeExcluded); }
export function demoGetMessages(visibility: 'active' | 'excluded' | 'all' = 'active') { return clone(state.messages.filter((item) => visibility === 'all' || (visibility === 'excluded' ? item.excludedAt : !item.excludedAt))); }

function updatedCase(item: CaseRecord, input: Partial<CaseRecord>) { Object.assign(item, input, {updatedAt: now}); return clone(item); }
export function demoUpdateCaseStatus(id: string, status: CaseStatus) { const item = state.cases.find((candidate) => candidate.id === id); return item ? updatedCase(item, {status}) : null; }
export function demoUpdateCase(id: string, input: {status?: CaseStatus; quoteAmount?: number | null; expectedDeadline?: string | null; deliverables?: Deliverable[] | null; summary?: string}) { const item = state.cases.find((candidate) => candidate.id === id); return item ? updatedCase(item, input) : null; }
export function demoResolveAlert(id: string) { const item = state.alerts.find((candidate) => candidate.id === id); if (!item) return null; item.resolvedAt = now; return clone(item); }

export function demoGetCaseReview(id: string): AiReviewDetail { return {items: clone(state.reviews.filter((item) => item.messageId === id)), history: clone(state.reviewHistory.filter((item) => item.messageId === id))}; }
export function demoGetReplyHistory(id: string) { return clone(state.replyHistory.filter((item) => item.messageId === id)); }
export function demoUpdateReplyStatus(id: string, replyStatus: ReplyStatus) { const message = state.messages.find((item) => item.id === id); if (!message) return null; const previousStatus = message.replyStatus; message.replyStatus = replyStatus; message.replyStatusSource = 'user'; message.replyStatusUpdatedAt = now; state.replyHistory.push({id: `demo-reply-history-${state.nextSequence++}`, messageId: id, previousStatus, newStatus: replyStatus, source: 'user', changedAt: now}); return clone(message); }
export function demoResolveReview(id: string, action: 'apply' | 'keep' | 'edit', value?: unknown) { const item = state.reviews.find((candidate) => candidate.id === id); if (!item) return null; const finalValue = action === 'apply' ? item.suggestedValue : action === 'edit' ? value : item.existingValue; item.status = action === 'apply' ? 'applied' : action === 'keep' ? 'kept' : 'edited'; item.resolvedAt = now; const target = state.cases.find((candidate) => candidate.id === item.caseId); if (target && action !== 'keep' && item.field === 'requiredMaterials' && Array.isArray(finalValue)) { target.requiredMaterials = finalValue.filter((entry): entry is string => typeof entry === 'string'); target.missingFields = target.missingFields.filter((field) => field !== 'required_materials'); } const history: AiReviewHistoryItem = {id: `demo-review-history-${state.nextSequence++}`, reviewItemId: item.id, messageId: item.messageId, caseId: item.caseId, field: item.field, action, previousValue: clone(item.existingValue), suggestedValue: clone(item.suggestedValue), finalValue: clone(finalValue), actor: 'Demo visitor', createdAt: now}; state.reviewHistory.push(history); return {item: clone(item), history: clone(history)}; }

export function demoExcludeMessage(id: string, reason: string) { const message = state.messages.find((item) => item.id === id); if (!message) return null; message.excludedAt = now; message.excludedReason = reason; message.exclusionSource = 'manual_message'; const linkedCase = state.cases.find((item) => item.id === message.caseId); if (linkedCase) linkedCase.excludedAt = now; return {message: clone(message), excludedCaseId: linkedCase?.id ?? null, learnedRule: null}; }
export function demoRestoreMessage(id: string) { const message = state.messages.find((item) => item.id === id); if (!message) return null; message.excludedAt = null; message.excludedReason = null; message.exclusionSource = null; const linkedCase = state.cases.find((item) => item.id === message.caseId); if (linkedCase) linkedCase.excludedAt = null; return {message: clone(message), restoredCaseId: linkedCase?.id ?? null}; }
export function demoMarkCaseNonCase(id: string) { const item = state.cases.find((candidate) => candidate.id === id); if (!item) return null; item.excludedAt = now; item.exclusionSource = 'manual_non_case'; state.messages.filter((message) => message.caseId === id).forEach((message) => {message.excludedAt = now; message.exclusionSource = 'manual_non_case';}); return {case: clone(item), caseDetail: detailForCase(id, true)}; }
export function demoRestoreCase(id: string) { const item = state.cases.find((candidate) => candidate.id === id); if (!item) return null; item.excludedAt = null; item.exclusionSource = null; state.messages.filter((message) => message.caseId === id).forEach((message) => {message.excludedAt = null; message.exclusionSource = null;}); return {case: clone(item), caseDetail: detailForCase(id, true)}; }

export function demoImportMessage(input: {platform: Platform; senderName: string; text: string}) {
  const id = `demo-message-created-${state.nextSequence++}`;
  const caseId = `demo-case-created-${state.nextSequence++}`;
  const message: MessageEvent = {id, platform: input.platform, senderId: id, senderName: input.senderName, text: input.text, timestamp: now, threadId: `demo-thread-created-${id}`, caseId, replyStatus: 'pending_reply', replyStatusUpdatedAt: now, replyStatusSource: 'system'};
  const item: CaseRecord = {id: caseId, code: `#DEMO-${String(state.nextSequence).padStart(3, '0')}`, customerId: `demo-customer-created-${state.nextSequence}`, customerName: input.senderName, title: input.text.slice(0, 28), platform: input.platform, status: '潛在詢問', caseStage: 'inquiry', projectItem: input.text.slice(0, 24), quoteAmount: null, expectedDeadline: null, submissionDeadline: null, publishDeadline: null, deliverables: null, deliverablesSource: null, nextAction: '確認需求', nextActionSource: 'inferred', requiredMaterials: [], providedMaterials: [], summary: '此案件由公開 Demo 的合成匯入情境建立。', riskLevel: 'warning', missingFields: ['quote_amount', 'expected_deadline'], createdAt: now, updatedAt: now};
  state.customers.push({id: item.customerId, name: input.senderName, platform: input.platform, contactHandle: `demo:${id}`, lastContactAt: now}); state.cases.push(item); state.messages.push(message);
  return {message: clone(message), extraction: extractionForCase(caseId), case: clone(item), alerts: [], modelName: 'pre-generated-demo', similarCases: clone(state.ragExamples), reviewItems: []};
}

export function demoReanalyze(id: string) { const message = state.messages.find((item) => item.id === id); if (!message || !message.caseId) return null; const detail = detailForCase(message.caseId, true); return detail ? {message: clone(message), extraction: detail.aiExtractions[0], case: detail.case, alerts: detail.alerts, modelName: 'pre-generated-demo', similarCases: detail.similarCases, caseDetail: detail, reviewItems: state.reviews.filter((item) => item.messageId === id).map(clone)} : null; }
export function demoGetGmailStatus() { return {configured: false, connected: false, accountEmail: null, lastSyncedAt: null, redirectUri: 'Demo mode: external Gmail disabled', autoPollEnabled: false, autoPollIntervalSeconds: 0}; }
export function demoGetLineStatus() { return {configured: false, channelId: null, connectionId: null, profileLookupConfigured: false, lastProcessedAt: null, pendingCount: 0, failedCount: 0}; }
export function demoGetSkipped() { return clone(state.skipped); }
export function demoGetRuleStatus(): RuleScheduleStatus { return {thresholdHours: 24, mode: 'manual', nextRunAt: null, description: '公開 Demo 使用預先生成提醒，不連線規則排程。'}; }
export function demoGetRagExamples() { return clone(state.ragExamples); }
export function demoGetExclusionRules() { return []; }
export function demoLinkContext(): CrossPlatformLinkContext { return {operatorId: 'Demo visitor', customers: clone(state.customers), cases: clone(state.cases), messages: clone(state.messages), identityLinks: clone(state.identityLinks), caseLinks: clone(state.caseLinks), history: clone(state.linkHistory), reviews: clone(state.reviews)}; }
export function demoLink(path: string, body: any) {
  if (path === '/context') return demoLinkContext();
  if (path === '/identity-links') {
    const source = state.messages.find((item) => item.id === body.sourceMessageId); const target = state.customers.find((item) => item.id === body.targetCustomerId); if (!source || !target) throw new Error('Demo link target not found');
    const sourceCustomer = state.customers.find((candidate) => candidate.platform === source.platform && (candidate.externalSenderId === source.senderId || candidate.name === source.senderName));
    const link = {id: `demo-identity-link-${state.nextSequence++}`, sourceMessageId: source.id, platform: source.platform, connectionId: source.connectionId ?? null, senderId: source.senderId, originalCustomerId: sourceCustomer?.id ?? null, targetCustomerId: target.id, active: true, version: 1, createdBy: 'Demo visitor', createdAt: now, activatedBy: 'Demo visitor', activatedAt: now, revokedBy: null, revokedAt: null}; state.identityLinks.push(link); state.linkHistory.push({id: `demo-link-history-${state.nextSequence++}`, identityLinkId: link.id, caseLinkId: null, action: 'linked', actor: 'Demo visitor', version: 1, createdAt: now}); return clone(link);
  }
  const caseMatch = path.match(/^\/case-links(?:\/([^/]+)\/([^/]+))?$/);
  if (caseMatch?.[1] && caseMatch[2] === 'unlink') { const link = state.caseLinks.find((item) => item.id === caseMatch[1]); if (!link) throw new Error('Demo case link not found'); link.active = false; link.version += 1; link.revokedBy = 'Demo visitor'; link.revokedAt = now; return clone(link); }
  if (caseMatch?.[1] && caseMatch[2] === 'propose') { const link = state.caseLinks.find((item) => item.id === caseMatch[1]); if (!link) throw new Error('Demo case link not found'); const item = state.reviews.find((candidate) => candidate.contextLinkId === link.id); if (item) {item.status = 'pending'; item.isStale = false; item.resolvedAt = null;} return clone(link); }
  if (path === '/case-links') { const link = {id: `demo-case-link-${state.nextSequence++}`, messageId: body.messageId, originalCaseId: body.expectedSourceCaseId ?? null, targetCaseId: body.targetCaseId, active: true, version: 1, createdBy: 'Demo visitor', createdAt: now, activatedBy: 'Demo visitor', activatedAt: now, revokedBy: null, revokedAt: null}; state.caseLinks.push(link); state.linkHistory.push({id: `demo-link-history-${state.nextSequence++}`, identityLinkId: null, caseLinkId: link.id, action: 'linked', actor: 'Demo visitor', version: 1, createdAt: now}); return clone(link); }
  const identityMatch = path.match(/^\/identity-links\/([^/]+)\/unlink$/); if (identityMatch) { const link = state.identityLinks.find((item) => item.id === identityMatch[1]); if (!link) throw new Error('Demo identity link not found'); link.active = false; link.version += 1; link.revokedBy = 'Demo visitor'; link.revokedAt = now; return clone(link); }
  const reviewMatch = path.match(/^\/reviews\/([^/]+)\/resolve$/); if (reviewMatch) return demoResolveReview(reviewMatch[1], body.action, body.value);
  throw new Error('Demo linking action not supported');
}

export function resetDemoState() { state = createInitialState(); }
