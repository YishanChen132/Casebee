import type {AiExtraction, CaseRecord, Customer, MessageEvent, Platform, ThreadAwareExtractionResult} from '@casebee/shared';
import {createAiExtraction, markExtractionReviewFailure} from '../repositories/aiExtractionsRepository.js';
import {ReviewConflictError} from '../repositories/aiReviewRepository.js';
import {coordinateMessageReview, protectReviewedFields} from './reviewCoordinationService.js';
import {createCaseFromExtraction, findCaseById, findCaseByIdIncludingExcluded, updateCaseFromThreadExtraction} from '../repositories/casesRepository.js';
import {findOrCreateCustomer} from '../repositories/customersRepository.js';
import {attachMessageToCase, createMessage, findLatestCaseIdByThreadId, findManualNonCaseCaseIdByThreadId, findMessagesByThreadId, markMessageAsManualNonCase, setSystemPendingReplyIfUnset} from '../repositories/messagesRepository.js';
import {findSimilarCases} from './ragService.js';
import {runRules} from './ruleEngine.js';
import {analyzeThreadAwareMessage} from './threadContextService.js';
import {computeStageAwareMissingFields} from './missingFieldService.js';

function caseSafeExtraction(extraction: AiExtraction, existingCase: CaseRecord | null, threadContext: ThreadAwareExtractionResult) {
  if (!existingCase) return extraction;
  const safe = {...extraction, missingFields: [...extraction.missingFields]};
  if (threadContext.conflictingFields.some((conflict) => conflict.field === 'projectItem')) {
    safe.projectItem = existingCase.projectItem === '待釐清需求' ? null : existingCase.projectItem;
  }
  if (threadContext.conflictingFields.some((conflict) => conflict.field === 'quoteAmount')) {
    safe.quoteAmount = existingCase.quoteAmount;
  }
  if (threadContext.conflictingFields.some((conflict) => conflict.field === 'expectedDeadline')) {
    safe.expectedDeadline = existingCase.expectedDeadline;
  }
  if (threadContext.conflictingFields.some((conflict) => conflict.field === 'submissionDeadline')) {
    safe.submissionDeadline = existingCase.submissionDeadline;
  }
  if (threadContext.conflictingFields.some((conflict) => conflict.field === 'publishDeadline')) {
    safe.publishDeadline = existingCase.publishDeadline;
  }
  if (threadContext.conflictingFields.some((conflict) => conflict.field === 'deliverables')) {
    safe.deliverables = existingCase.deliverables;
    safe.deliverablesSource = existingCase.deliverablesSource;
  }
  return safe;
}

export async function importMessage(input: {platform: Platform; senderId?: string; senderName: string; text: string; timestamp?: string; threadId?: string; rawPayload?: unknown; customer?: Customer} & Pick<MessageEvent, 'connectionId' | 'externalMessageId' | 'externalEventId' | 'conversationType' | 'externalConversationId'>) {
  const scope = {connectionId: input.connectionId ?? undefined, platform: input.platform};
  const origin = {connectionId: input.connectionId, externalMessageId: input.externalMessageId, externalEventId: input.externalEventId, conversationType: input.conversationType, externalConversationId: input.externalConversationId};
  const manualNonCaseId = input.threadId ? await findManualNonCaseCaseIdByThreadId(input.threadId, scope) : null;
  if (manualNonCaseId) {
    const [existingCase, threadMessages] = await Promise.all([
      findCaseByIdIncludingExcluded(manualNonCaseId),
      input.threadId ? findMessagesByThreadId(input.threadId, {includeExcluded: true, scope}) : Promise.resolve([]),
    ]);
    if (!existingCase) {
      throw new Error('Manual non-case thread case was not found');
    }
    const rawPayload = input.rawPayload && typeof input.rawPayload === 'object' && !Array.isArray(input.rawPayload) ? input.rawPayload as Record<string, unknown> : {};
    const message = await createMessage({
      ...origin,
      platform: input.platform,
      senderId: input.senderId ?? input.senderName,
      senderName: input.senderName,
      text: input.text,
      timestamp: input.timestamp,
      threadId: input.threadId,
      caseId: existingCase.id,
      rawPayload: {
        ...rawPayload,
        reviewStatus: 'pending',
        reviewReason: `此 ${input.platform} thread 已被使用者歸類為非商業信件；新訊息需人工確認是否重新分類。`,
        manualNonCaseThreadCaseId: existingCase.id,
      },
    });
    const {result: threadContext, modelName, overallConfidence, fieldConfidence, warnings} = await analyzeThreadAwareMessage({senderName: input.senderName, text: input.text, platform: input.platform, receivedAt: message.timestamp, threadMessages, existingCase});
    const extraction = {...threadContext.extraction, missingFields: computeStageAwareMissingFields({extraction: threadContext.extraction, caseRecord: existingCase})};
    await createAiExtraction(message.id, extraction, modelName, {overallConfidence, fieldConfidence, warnings, threadContext});
    const excludedMessage = await markMessageAsManualNonCase(message.id, '已標記非商業 thread 收到新訊息，需人工確認是否重新分類。');
    return {message: excludedMessage ?? message, extraction, case: existingCase, alerts: [], modelName, similarCases: [], threadContext, reviewItems: []};
  }

  const existingCaseId = input.threadId ? await findLatestCaseIdByThreadId(input.threadId, scope) : null;
  const [existingCase, threadMessages] = await Promise.all([
    existingCaseId ? findCaseById(existingCaseId) : Promise.resolve(null),
    input.threadId ? findMessagesByThreadId(input.threadId, {scope}) : Promise.resolve([]),
  ]);
  const message = await createMessage({
    ...origin,
    platform: input.platform,
    senderId: input.senderId ?? input.senderName,
    senderName: input.senderName,
    text: input.text,
    timestamp: input.timestamp,
    threadId: input.threadId,
    rawPayload: input.rawPayload,
  });

  const {result: threadContext, modelName, overallConfidence, fieldConfidence, warnings} = await analyzeThreadAwareMessage({senderName: input.senderName, text: input.text, platform: input.platform, receivedAt: message.timestamp, threadMessages, existingCase});
  if (existingCase) await protectReviewedFields(existingCase, threadContext);
  const extraction = {...threadContext.extraction, missingFields: computeStageAwareMissingFields({extraction: threadContext.extraction, caseRecord: existingCase})};
  const savedExtraction = await createAiExtraction(message.id, extraction, modelName, {overallConfidence, fieldConfidence, warnings, threadContext, eventSource: 'import'});

  const safeExtraction = existingCase ? caseSafeExtraction(extraction, existingCase, threadContext) : extraction;
  safeExtraction.missingFields = computeStageAwareMissingFields({extraction: safeExtraction, caseRecord: existingCase});

  let caseRecord: CaseRecord | null;
  try {
    caseRecord = existingCase
      ? await updateCaseFromThreadExtraction(existingCase.id, safeExtraction, existingCase)
      : await createCaseFromExtraction({
        customer: input.customer ?? await findOrCreateCustomer({
          name: extraction.clientName ?? input.senderName,
          platform: input.platform,
          contactHandle: input.senderId ?? input.senderName,
        }),
        platform: input.platform,
        extraction: safeExtraction,
      });
  } catch (error) {
    await markExtractionReviewFailure(String(savedExtraction.id), error instanceof ReviewConflictError ? 'stale_analysis_baseline' : 'case_update_failed');
    throw error;
  }
  if (!caseRecord) {
    throw new Error('Failed to create or update case from extraction');
  }
  await attachMessageToCase(message.id, caseRecord.id);
  const linkedMessage: MessageEvent = await setSystemPendingReplyIfUnset(message.id) ?? await attachMessageToCase(message.id, caseRecord.id);
  const review = await coordinateMessageReview({messageId: message.id, caseId: caseRecord.id, extractionId: String(savedExtraction.id), eventSource: 'import', threadContext});
  const reviewItems = review.items;
  const alerts = [...review.alerts, ...(await runRules(caseRecord, extraction))];
  const similarCases = await findSimilarCases(extraction);

  return {message: linkedMessage, extraction, case: caseRecord, alerts, modelName, similarCases, threadContext, reviewItems};
}
