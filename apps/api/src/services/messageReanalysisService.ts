import type {Alert, CaseRecord} from '@casebee/shared';
import {createAiExtraction, markExtractionReviewFailure} from '../repositories/aiExtractionsRepository.js';
import {ReviewConflictError} from '../repositories/aiReviewRepository.js';
import {findCaseById, findCaseDetailById, updateCaseFromReanalysis} from '../repositories/casesRepository.js';
import {findMessageById, findMessagesByThreadId} from '../repositories/messagesRepository.js';
import {analyzeThreadAwareMessage} from './threadContextService.js';
import {computeStageAwareMissingFields} from './missingFieldService.js';
import {findSimilarCases} from './ragService.js';
import {runRules} from './ruleEngine.js';
import {coordinateMessageReview, protectReviewedFields} from './reviewCoordinationService.js';

export async function reanalyzeMessage(messageId: string) {
  const message = await findMessageById(messageId);
  if (!message) {
    return null;
  }

  const existingCase = message.caseId ? await findCaseById(message.caseId) : null;
  const threadMessages = message.threadId ? await findMessagesByThreadId(message.threadId, {scope: {connectionId: message.connectionId ?? undefined, platform: message.platform}}) : [];
  const {result: threadContext, modelName, overallConfidence, fieldConfidence, warnings} = await analyzeThreadAwareMessage({senderName: message.senderName, text: message.text, platform: message.platform, receivedAt: message.timestamp, threadMessages, existingCase});
  if (existingCase) await protectReviewedFields(existingCase, threadContext);
  const extraction = {...threadContext.extraction, missingFields: computeStageAwareMissingFields({extraction: threadContext.extraction, caseRecord: existingCase})};
  const savedExtraction = await createAiExtraction(message.id, extraction, modelName, {overallConfidence, fieldConfidence, warnings, threadContext, eventSource: 'reanalysis'});

  let caseRecord: CaseRecord | null = null;
  let alerts: Alert[] = [];
  let reviewItems = [] as Awaited<ReturnType<typeof coordinateMessageReview>>['items'];
  if (message.caseId) {
    try {
      caseRecord = await updateCaseFromReanalysis(message.caseId, extraction, existingCase);
    } catch (error) {
      await markExtractionReviewFailure(String(savedExtraction.id), error instanceof ReviewConflictError ? 'stale_analysis_baseline' : 'case_update_failed');
      throw error;
    }
    if (caseRecord) {
      const review = await coordinateMessageReview({messageId: message.id, caseId: caseRecord.id, extractionId: String(savedExtraction.id), eventSource: 'reanalysis', threadContext});
      reviewItems = review.items;
      alerts = [...review.alerts, ...(await runRules(caseRecord, extraction))];
    }
  }

  const similarCases = await findSimilarCases(extraction);
  const caseDetail = caseRecord ? await findCaseDetailById(caseRecord.id) : null;

  return {message, extraction, case: caseRecord, caseDetail, alerts, modelName, similarCases, threadContext, reviewItems};
}
