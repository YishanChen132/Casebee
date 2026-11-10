import type {AiExtraction, ThreadAwareField, ThreadFieldConflict} from '@casebee/shared';
import {pool} from '../db/pool.js';
import {createAiExtraction} from '../repositories/aiExtractionsRepository.js';
import {canonicalReviewValue, resolveReviewItem} from '../repositories/aiReviewRepository.js';
import {recordLinkProposal, withLockedCaseLink} from '../repositories/crossPlatformLinksRepository.js';
import {mapCase} from '../repositories/mappers.js';
import {LinkingError, type LinkingOperator} from './linkingAuthorization.js';
import {analyzeThreadAwareMessage} from './threadContextService.js';
import {coordinateMessageReview, protectReviewedFields} from './reviewCoordinationService.js';

export async function proposeLinkedMessage(operator: LinkingOperator, linkId: string, expectedVersion: number) {
  return withLockedCaseLink(operator, linkId, expectedVersion, async (link, message, row) => {
    const target = mapCase(row);
    const analysis = await analyzeThreadAwareMessage({senderName: message.sender_name, text: message.text, receivedAt: new Date(message.timestamp).toISOString(), platform: message.platform, existingCase: target});
    await protectReviewedFields(target, analysis.result);
    const context = analysis.result;
    const proposals: ThreadFieldConflict[] = [];
    const fields: ThreadAwareField[] = ['projectItem', 'quoteAmount', 'expectedDeadline', 'submissionDeadline', 'publishDeadline', 'deliverables'];
    if (context.extraction.nextActionSource === 'extracted') {
      fields.push('nextAction');
      context.extractedFields.nextAction = context.extraction.nextAction;
    }
    for (const field of fields) {
      const raw = context.extractedFields[field];
      if (raw === undefined || raw === null || raw === '' || (Array.isArray(raw) && raw.length === 0)) continue;
      const existing = target[field as keyof typeof target] ?? null;
      const suggestion = context.conflictingFields.find((item) => item.field === field)?.extracted ?? context.changedFields[field] ?? raw;
      if (canonicalReviewValue(existing) !== canonicalReviewValue(suggestion)) proposals.push({field, existing, extracted: suggestion, reason: 'Explicitly submitted cross-platform linked-message evidence; human decision required.'});
      context.extraction[field as keyof AiExtraction] = existing as never;
    }
    context.conflictingFields = proposals;
    context.changedFields = Object.fromEntries(proposals.map((proposal) => [proposal.field, proposal.extracted]));
    for (const proposal of proposals) context.fieldSources[proposal.field] = 'conflict';
    const saved = await createAiExtraction(message.id, context.extraction, analysis.modelName, {threadContext: context, eventSource: 'import', warnings: analysis.warnings, overallConfidence: analysis.overallConfidence, fieldConfidence: analysis.fieldConfidence});
    await pool.query('UPDATE ai_extractions SET analysis_case_id=$2,case_message_link_id=$3 WHERE id=$1', [saved.id, target.id, linkId]);
    const rebased = [];
    const pending = await pool.query("SELECT * FROM ai_review_items WHERE case_id=$1 AND message_id=$2 AND context_link_id=$3 AND status='pending' FOR UPDATE", [target.id, message.id, linkId]);
    for (const proposal of proposals) {
      const old = pending.rows.find((item) => item.field === proposal.field && canonicalReviewValue(item.suggested_value) === canonicalReviewValue(proposal.extracted));
      if (old && canonicalReviewValue(old.existing_value) !== canonicalReviewValue(proposal.existing)) {
        rebased.push({reviewId: old.id, previousBaseline: old.existing_value, baseline: proposal.existing, suggestedValue: old.suggested_value, creatingExtractionId: old.extraction_id});
        await pool.query('UPDATE ai_review_items SET existing_value=$2::jsonb WHERE id=$1', [old.id, JSON.stringify(proposal.existing)]);
      }
    }
    if (rebased.length > 0) {
      // Explicit resubmission, not background reanalysis: archive the old baseline and invalidate old confirmations.
      const updated = await pool.query('UPDATE case_message_links SET version=version+1 WHERE id=$1 RETURNING version', [linkId]);
      link.version = updated.rows[0].version;
    }
    // This explicit action imports evidence into a new Case context, not an automatic old-mail reanalysis.
    const review = await coordinateMessageReview({messageId: message.id, caseId: target.id, extractionId: String(saved.id), eventSource: 'import', threadContext: context});
    await pool.query('UPDATE ai_extractions SET review_reason=$2 WHERE id=$1', [saved.id, `manual_link_proposal:${review.reason}`]);
    await recordLinkProposal(operator, link.id, link.version, {extractionId: saved.id, rebased});
    return {extractionId: String(saved.id), reviewItems: review.items, needsHumanReview: review.needsHumanReview};
  });
}

export async function linkedReviewContextId(reviewId: string): Promise<string | null> {
  const found = await pool.query("SELECT to_jsonb(r)->>'context_link_id' AS link_id FROM ai_review_items r WHERE r.id=$1", [reviewId]);
  return found.rows[0]?.link_id ?? null;
}

export async function resolveLinkedReview(operator: LinkingOperator, reviewId: string, action: 'apply' | 'keep' | 'edit', value: unknown, expectedLinkVersion: number) {
  if (!Number.isSafeInteger(expectedLinkVersion) || expectedLinkVersion < 1) throw new LinkingError(400, 'Observed link version is required for this review');
  const linkId = await linkedReviewContextId(reviewId);
  if (!linkId) throw new LinkingError(404, 'Linked review not found');
  return withLockedCaseLink(operator, linkId, expectedLinkVersion, async () => resolveReviewItem(reviewId, action, value, operator.id));
}
