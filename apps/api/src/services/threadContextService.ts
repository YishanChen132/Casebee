import {normalizeDeliverables} from '@casebee/shared';
import type {AiExtraction, CaseRecord, Deliverable, MessageEvent, Platform, ThreadAwareExtractionResult, ThreadAwareField, ThreadFieldConflict} from '@casebee/shared';
import {analyzeMessage} from './aiService.js';

const comparableFields: ThreadAwareField[] = ['clientName', 'projectItem', 'quoteAmount', 'expectedDeadline', 'submissionDeadline', 'publishDeadline', 'deliverables'];
const criticalFields = new Set<ThreadAwareField>(['projectItem', 'quoteAmount', 'expectedDeadline', 'submissionDeadline', 'publishDeadline', 'deliverables']);

function extractionFromCase(existingCase: CaseRecord): AiExtraction {
  return {
    clientName: existingCase.customerName,
    projectItem: existingCase.projectItem === '待釐清需求' ? null : existingCase.projectItem,
    quoteAmount: existingCase.quoteAmount,
    expectedDeadline: existingCase.expectedDeadline,
    submissionDeadline: existingCase.submissionDeadline,
    publishDeadline: existingCase.publishDeadline,
    deliverables: existingCase.deliverables,
    deliverablesSource: existingCase.deliverablesSource,
    nextAction: existingCase.nextAction,
    nextActionSource: existingCase.nextActionSource,
    requiredMaterials: existingCase.requiredMaterials,
    providedMaterials: existingCase.providedMaterials,
    intent: existingCase.summary,
    caseStatus: existingCase.status,
    missingFields: existingCase.missingFields,
    summary: existingCase.summary,
    suggestedReply: '',
  };
}

function normalize(value: unknown) {
  return typeof value === 'string' ? value.replace(/\s+/g, ' ').trim().toLowerCase() : value;
}

function hasValue(value: unknown) {
  if (Array.isArray(value)) return value.length > 0;
  return value !== null && value !== undefined && value !== '';
}

function deliverableKey(item: Deliverable) {
  return item.name.replace(/\s+/g, '').toLowerCase();
}

function sameDeliverable(a: Deliverable, b: Deliverable) {
  return deliverableKey(a) === deliverableKey(b) && a.quantity === b.quantity && normalize(a.unit) === normalize(b.unit);
}

function mergeDeliverables(existing: Deliverable[] | null, current: Deliverable[] | null) {
  const existingItems = normalizeDeliverables(existing) ?? [];
  const currentItems = normalizeDeliverables(current) ?? [];
  const merged = [...existingItems];
  const changed: Deliverable[] = [];
  const conflicts: ThreadFieldConflict[] = [];

  for (const item of currentItems) {
    const index = merged.findIndex((candidate) => deliverableKey(candidate) === deliverableKey(item));
    if (index === -1) {
      merged.push(item);
      changed.push(item);
      continue;
    }
    if (!sameDeliverable(merged[index], item)) {
      conflicts.push({field: 'deliverables', existing: merged[index], extracted: item, reason: 'Current message changes an existing deliverable quantity or unit.'});
      merged[index] = item;
    }
  }

  return {merged: merged.length > 0 ? merged : null, changed, conflicts};
}

function compatibleValue(field: ThreadAwareField, existing: unknown, current: unknown) {
  if (field === 'deliverables') {
    if (existing === null || current === null) return existing === current;
    const existingItems = normalizeDeliverables(existing) ?? [];
    const currentItems = normalizeDeliverables(current) ?? [];
    return existingItems.length === currentItems.length && existingItems.every((item) => currentItems.some((candidate) => sameDeliverable(item, candidate)));
  }
  if (field !== 'projectItem' || typeof existing !== 'string' || typeof current !== 'string') {
    return normalize(existing) === normalize(current);
  }
  return existing.toLowerCase().includes(current.toLowerCase()) || current.toLowerCase().includes(existing.toLowerCase());
}

function isTerminalStatus(extraction: AiExtraction) {
  return extraction.caseStatus === '已完成' || extraction.caseStatus === '已流失' || extraction.intent === '取消合作';
}

function expectedDeadlineControlledBySubmission(existingExtraction: AiExtraction, currentExtraction: AiExtraction) {
  return hasValue(existingExtraction.submissionDeadline)
    && compatibleValue('submissionDeadline', existingExtraction.submissionDeadline, currentExtraction.submissionDeadline ?? existingExtraction.submissionDeadline)
    && hasValue(currentExtraction.publishDeadline)
    && !compatibleValue('publishDeadline', existingExtraction.publishDeadline, currentExtraction.publishDeadline);
}

function mergeMissingFields(extraction: AiExtraction) {
  const missing = new Set(extraction.missingFields);
  if (extraction.projectItem) missing.delete('project_item');
  if (extraction.quoteAmount) missing.delete('quote_amount');
  if (extraction.expectedDeadline) missing.delete('expected_deadline');
  if (extraction.submissionDeadline) missing.delete('submission_deadline');
  if (extraction.publishDeadline) missing.delete('publish_deadline');
  if ((extraction.deliverables?.length ?? 0) > 0) missing.delete('deliverables');
  if (extraction.nextAction) missing.delete('next_action');
  if (extraction.requiredMaterials.length > 0) missing.delete('required_materials');
  return Array.from(missing);
}

function hasPendingCriticalChange(result: {changedFields: Partial<AiExtraction>; conflictingFields: ThreadFieldConflict[]}) {
  return result.conflictingFields.length > 0;
}

function buildThreadSummary(messages: MessageEvent[], currentText: string) {
  const previous = messages.filter((message) => message.text !== currentText).slice(-3);
  if (previous.length === 0) {
    return null;
  }
  return previous.map((message) => `${message.senderName}: ${message.text.replace(/\s+/g, ' ').slice(0, 120)}`).join(' | ');
}

function buildFieldConfidence(extraction: AiExtraction, result: ThreadAwareExtractionResult) {
  return {
    clientName: extraction.clientName ? 0.9 : 0.35,
    projectItem: result.conflictingFields.some((field) => field.field === 'projectItem') ? 0.45 : extraction.projectItem ? 0.88 : 0.35,
    quoteAmount: result.conflictingFields.some((field) => field.field === 'quoteAmount') ? 0.45 : extraction.quoteAmount ? 0.86 : 0.5,
    expectedDeadline: result.conflictingFields.some((field) => field.field === 'expectedDeadline') ? 0.45 : extraction.expectedDeadline ? 0.86 : 0.5,
    submissionDeadline: result.conflictingFields.some((field) => field.field === 'submissionDeadline') ? 0.45 : extraction.submissionDeadline ? 0.86 : 0.5,
    publishDeadline: result.conflictingFields.some((field) => field.field === 'publishDeadline') ? 0.45 : extraction.publishDeadline ? 0.86 : 0.5,
    deliverables: result.conflictingFields.some((field) => field.field === 'deliverables') ? 0.45 : (extraction.deliverables?.length ?? 0) > 0 ? 0.86 : 0.5,
    nextAction: extraction.nextAction ? 0.78 : 0.5,
    requiredMaterials: extraction.requiredMaterials.length > 0 ? 0.78 : 0.5,
    intent: extraction.intent ? 0.82 : 0.35,
  };
}

export async function analyzeThreadAwareMessage(input: {senderName: string; text: string; platform?: Platform; receivedAt?: string; threadMessages?: MessageEvent[]; existingCase?: CaseRecord | null; ragEnabled?: boolean}): Promise<{result: ThreadAwareExtractionResult; modelName: string; overallConfidence: number; fieldConfidence: Record<string, number>; warnings: string[]}> {
  const {extraction: currentExtraction, modelName, validation} = await analyzeMessage({senderName: input.senderName, text: input.text, receivedAt: input.receivedAt, ragEnabled: input.ragEnabled});
  const existingExtraction = input.existingCase ? extractionFromCase(input.existingCase) : null;
  const finalExtraction: AiExtraction = {...currentExtraction, missingFields: [...currentExtraction.missingFields]};
  const extractedFields: Partial<AiExtraction> = {};
  const inheritedFields: Partial<AiExtraction> = {};
  const changedFields: Partial<AiExtraction> = {};
  const clearedFields: Partial<AiExtraction> = {};
  const conflictingFields: ThreadFieldConflict[] = [];
  const fieldSources: ThreadAwareExtractionResult['fieldSources'] = {};

  for (const field of comparableFields) {
    const currentValue = currentExtraction[field];
    if (hasValue(currentValue)) {
      extractedFields[field] = currentValue as never;
    }

    if (!existingExtraction) {
      continue;
    }

    const existingValue = existingExtraction[field];

    if (field === 'deliverables') {
      const currentDeliverables = normalizeDeliverables(currentValue);
      const existingDeliverables = normalizeDeliverables(existingValue);
      if (currentDeliverables === null || compatibleValue(field, existingDeliverables, currentDeliverables)) {
        finalExtraction.deliverables = existingDeliverables;
        finalExtraction.deliverablesSource = existingExtraction.deliverablesSource;
        if (existingDeliverables !== null || existingExtraction.deliverablesSource === 'user_confirmed') {
          inheritedFields.deliverables = existingDeliverables;
          fieldSources.deliverables = 'inherited';
        }
        continue;
      }
      if (existingExtraction.deliverablesSource === 'user_confirmed') {
        finalExtraction.deliverables = existingDeliverables;
        finalExtraction.deliverablesSource = existingExtraction.deliverablesSource;
        changedFields.deliverables = currentDeliverables;
        fieldSources.deliverables = 'conflict';
        conflictingFields.push({field, existing: existingDeliverables, extracted: currentDeliverables, reason: 'Existing deliverables were user confirmed.'});
        continue;
      }
      if (!hasValue(currentDeliverables) && hasValue(existingDeliverables)) {
        finalExtraction.deliverables = existingDeliverables;
        finalExtraction.deliverablesSource = existingExtraction.deliverablesSource;
        inheritedFields.deliverables = existingDeliverables;
        fieldSources.deliverables = 'inherited';
      } else if (hasValue(currentDeliverables) && !hasValue(existingDeliverables)) {
        changedFields.deliverables = currentDeliverables;
        fieldSources.deliverables = 'changed';
      } else if (hasValue(currentDeliverables) && hasValue(existingDeliverables)) {
        const deliverableMerge = mergeDeliverables(existingDeliverables, currentDeliverables);
        const ambiguous = deliverableMerge.changed.length > 0 && !/另外|新增|追加|加做|再加/.test(input.text);
        if (deliverableMerge.conflicts.length > 0 || ambiguous) {
          finalExtraction.deliverables = existingDeliverables;
          finalExtraction.deliverablesSource = existingExtraction.deliverablesSource;
          changedFields.deliverables = deliverableMerge.merged;
          fieldSources.deliverables = 'conflict';
          conflictingFields.push({field, existing: existingDeliverables, extracted: deliverableMerge.merged, reason: ambiguous ? 'Unclear whether deliverables replace or extend existing scope.' : 'Current message changes deliverable quantity or unit.'});
        } else if (deliverableMerge.changed.length > 0) {
          finalExtraction.deliverables = deliverableMerge.merged;
          finalExtraction.deliverablesSource = currentExtraction.deliverablesSource;
          changedFields.deliverables = deliverableMerge.merged;
          fieldSources.deliverables = 'changed';
        } else {
          finalExtraction.deliverables = existingDeliverables;
          finalExtraction.deliverablesSource = existingExtraction.deliverablesSource;
          inheritedFields.deliverables = existingDeliverables;
          fieldSources.deliverables = 'inherited';
        }
      }
      continue;
    }

    if (!hasValue(currentValue) && hasValue(existingValue)) {
      finalExtraction[field] = existingValue as never;
      inheritedFields[field] = existingValue as never;
      fieldSources[field] = 'inherited';
      continue;
    }

    if (hasValue(currentValue) && !hasValue(existingValue)) {
      changedFields[field] = currentValue as never;
      fieldSources[field] = 'changed';
      continue;
    }

    if (hasValue(currentValue) && hasValue(existingValue) && !compatibleValue(field, existingValue, currentValue)) {
      if (field === 'expectedDeadline' && expectedDeadlineControlledBySubmission(existingExtraction, currentExtraction)) {
        finalExtraction.expectedDeadline = existingExtraction.expectedDeadline;
        inheritedFields.expectedDeadline = existingExtraction.expectedDeadline;
        fieldSources.expectedDeadline = 'inherited';
        continue;
      }

      changedFields[field] = currentValue as never;
      fieldSources[field] = 'changed';
      if (criticalFields.has(field)) {
        conflictingFields.push({field, existing: existingValue, extracted: currentValue, reason: 'Current message conflicts with existing case state.'});
        finalExtraction[field] = existingValue as never;
        fieldSources[field] = 'conflict';
      }
    } else if (hasValue(currentValue) && hasValue(existingValue)) {
      finalExtraction[field] = existingValue as never;
      inheritedFields[field] = existingValue as never;
      fieldSources[field] = 'inherited';
    } else if (hasValue(currentValue)) {
      fieldSources[field] = 'extracted';
    }
  }

  if (existingExtraction) {
    if (!isTerminalStatus(currentExtraction)) {
      finalExtraction.caseStatus = existingExtraction.caseStatus;
      fieldSources.caseStatus = 'inherited';
    } else {
      fieldSources.caseStatus = 'extracted';
    }

    if (isTerminalStatus(currentExtraction) && hasValue(existingExtraction.nextAction)) {
      finalExtraction.nextAction = null;
      finalExtraction.nextActionSource = null;
      clearedFields.nextAction = existingExtraction.nextAction;
      fieldSources.nextAction = 'cleared';
    } else if (!hasValue(currentExtraction.nextAction) && hasValue(existingExtraction.nextAction)) {
      finalExtraction.nextAction = existingExtraction.nextAction;
      finalExtraction.nextActionSource = existingExtraction.nextActionSource;
      inheritedFields.nextAction = existingExtraction.nextAction;
      fieldSources.nextAction = 'inherited';
    } else if (hasValue(currentExtraction.nextAction)) {
      fieldSources.nextAction = compatibleValue('nextAction', existingExtraction.nextAction, currentExtraction.nextAction) ? 'inherited' : 'changed';
    }

    if (isTerminalStatus(currentExtraction) && existingExtraction.requiredMaterials.length > 0) {
      finalExtraction.requiredMaterials = [];
      clearedFields.requiredMaterials = existingExtraction.requiredMaterials;
      fieldSources.requiredMaterials = 'cleared';
    } else if (currentExtraction.requiredMaterials.length === 0 && existingExtraction.requiredMaterials.length > 0) {
      finalExtraction.requiredMaterials = existingExtraction.requiredMaterials;
      inheritedFields.requiredMaterials = existingExtraction.requiredMaterials;
      fieldSources.requiredMaterials = 'inherited';
    } else if (currentExtraction.requiredMaterials.length > 0) {
      fieldSources.requiredMaterials = 'extracted';
    }
  } else {
    for (const field of comparableFields) {
      if (hasValue(currentExtraction[field])) fieldSources[field] = 'extracted';
    }
    if (hasValue(currentExtraction.nextAction)) fieldSources.nextAction = 'extracted';
    if (currentExtraction.requiredMaterials.length > 0) fieldSources.requiredMaterials = 'extracted';
  }

  finalExtraction.missingFields = mergeMissingFields(finalExtraction);
  finalExtraction.summary = input.existingCase
    ? `${currentExtraction.summary} Thread context: ${conflictingFields.length > 0 ? '偵測到與既有案件欄位衝突，需人工確認。' : `已沿用同一 ${input.platform ?? 'Gmail'} thread 的既有案件資料。`}`
    : currentExtraction.summary;

  const result: ThreadAwareExtractionResult = {
      extraction: finalExtraction,
      extractedFields,
      inheritedFields,
      changedFields,
      clearedFields,
      conflictingFields,
      fieldSources,
      needsHumanReview: false,
      threadSummary: buildThreadSummary(input.threadMessages ?? [], input.text),
      existingCaseId: input.existingCase?.id ?? null,
    };
  result.needsHumanReview = hasPendingCriticalChange(result);
  const warnings = [...validation.warnings, ...conflictingFields.map((field) => `thread conflict: ${field.field}`)];
  return {result, modelName, overallConfidence: conflictingFields.length > 0 ? Math.min(validation.confidence, 0.72) : validation.confidence, fieldConfidence: buildFieldConfidence(finalExtraction, result), warnings};
}
