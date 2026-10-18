import type {CaseRecord, ReviewEventSource, ThreadAwareExtractionResult, ThreadAwareField} from '@casebee/shared';
import {canonicalReviewValue, findDecidedReviewFields, reconcileReviewItems} from '../repositories/aiReviewRepository.js';

export async function protectReviewedFields(existingCase: CaseRecord, context: ThreadAwareExtractionResult) {
  for (const field of await findDecidedReviewFields(existingCase.id)) {
    if (!(field in context.extractedFields)) continue;
    const key = field === 'caseStatus' ? 'status' : field;
    const existing = existingCase[key as keyof CaseRecord] ?? null;
    const extracted = context.extractedFields[field as ThreadAwareField];
    if (canonicalReviewValue(existing) === canonicalReviewValue(extracted)) continue;
    context.extraction[field] = existing as never;
    context.changedFields[field] = extracted as never;
    context.fieldSources[field] = 'conflict';
    if (!context.conflictingFields.some((conflict) => conflict.field === field)) context.conflictingFields.push({field, existing, extracted, reason: 'Preserve a previously reviewed field, including explicit null values.'});
  }
}

export async function coordinateMessageReview(input: {messageId: string; caseId: string; extractionId: string; eventSource: ReviewEventSource; threadContext: ThreadAwareExtractionResult}) {
  const review = await reconcileReviewItems({...input, conflicts: input.threadContext.conflictingFields});
  input.threadContext.needsHumanReview = review.needsHumanReview;
  return review;
}
