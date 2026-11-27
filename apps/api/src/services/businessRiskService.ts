import {randomUUID} from 'node:crypto';
import type {BusinessProfile, BusinessRiskScore, BusinessVerificationAttempt, BusinessVerificationRequest, BusinessVerificationResult} from '@casebee/shared';
import {pool, withDatabaseTransaction} from '../db/pool.js';
import {findMockBusinessProfile} from '../data/mockBusinessRegistry.js';
import {createBusinessRiskScore, findLatestBusinessProfileByCustomerId, getBusinessRiskSummary, getBusinessVerification, saveBusinessVerificationAttempt, upsertBusinessProfile} from '../repositories/businessRepository.js';
import {findGcisBusinessProfile, GcisConfigurationError} from './gcisBusinessRegistryProvider.js';

export class BusinessVerificationInputError extends Error {}

// Registry facts cannot establish the sender's identity or predict cooperation/payment safety.
export function calculateBusinessRisk(profile: BusinessProfile): Omit<BusinessRiskScore, 'id' | 'calculatedAt'> {
  return {
    customerId: profile.customerId, businessProfileId: profile.id, score: 0, riskLevel: 'unverified',
    positiveFactors: [],
    negativeFactors: [{type: 'registry_only', label: '登記資料不代表寄件者身分或合作安全；Mock 為模擬資料', scoreDelta: 0}],
  };
}

export async function enrichBusinessRisk(input: BusinessVerificationRequest): Promise<BusinessVerificationResult> {
  if (!input || typeof input.customerId !== 'string' || !input.customerId.trim()
    || typeof input.taxId !== 'string' || !/^\d{8}$/.test(input.taxId) || input.confirmed !== true
    || (input.context !== undefined && (!input.context || typeof input.context !== 'object'
      || Array.isArray(input.context)
      || (input.context.messageId !== undefined && typeof input.context.messageId !== 'string')
      || (input.context.caseId !== undefined && typeof input.context.caseId !== 'string')))) {
    throw new BusinessVerificationInputError('An existing customerId, eight-digit taxId and explicit confirmation are required');
  }
  return withDatabaseTransaction(async () => {
    // Serialize checks for one owner, including the provider call, so an older response cannot win a race.
    const customer = await pool.query('SELECT id, name FROM customers WHERE id=$1 FOR UPDATE', [input.customerId]);
    if (!customer.rows[0]) throw new BusinessVerificationInputError('Customer not found');
    const context = input.context ?? {};
    if (context.caseId !== undefined) {
      const owner = await pool.query('SELECT customer_id FROM cases WHERE id=$1 FOR SHARE', [context.caseId]);
      if (owner.rows[0]?.customer_id !== input.customerId) throw new BusinessVerificationInputError('Case does not belong to the confirmed Customer');
    }
    if (context.messageId !== undefined) {
      const owner = await pool.query(`SELECT m.case_id, c.customer_id FROM messages m
        LEFT JOIN cases c ON c.id=m.case_id WHERE m.id=$1 FOR SHARE OF m`, [context.messageId]);
      if (owner.rows[0]?.customer_id !== input.customerId
        || (context.caseId !== undefined && owner.rows[0]?.case_id !== context.caseId)) {
        throw new BusinessVerificationInputError('Message must belong to the confirmed original Customer and Case');
      }
    }
    const configuredProvider = process.env.BUSINESS_REGISTRY_PROVIDER;
    const requestedProvider = configuredProvider === 'mock' ? 'mock' : 'gcis';
    const startedAt = new Date().toISOString();
    let outcome: BusinessVerificationAttempt['outcome'] = 'not_queried';
    let errorCode: string | null = null;
    let requestOccurred = false;
    let record: Awaited<ReturnType<typeof findGcisBusinessProfile>> | ReturnType<typeof findMockBusinessProfile> = null;
    if (configuredProvider === 'mock') {
      record = findMockBusinessProfile({name: customer.rows[0].name, taxId: input.taxId});
      outcome = 'mock';
      if (!record) errorCode = 'mock_not_found';
    } else if (configuredProvider === 'gcis') {
      try {
        requestOccurred = true;
        record = await findGcisBusinessProfile({taxId: input.taxId});
        outcome = record ? 'success' : 'not_found';
      } catch (error) {
        outcome = error instanceof GcisConfigurationError ? 'not_queried' : 'error';
        if (error instanceof GcisConfigurationError) requestOccurred = false;
        const name = error instanceof Error ? error.name : '';
        const message = error instanceof Error ? error.message : '';
        errorCode = error instanceof GcisConfigurationError ? 'invalid_endpoint'
          : name === 'TimeoutError' || name === 'AbortError' ? 'timeout'
          : /^http_\d{3}$/.test(message) ? message
          : message === 'invalid_response' || error instanceof SyntaxError ? 'invalid_response' : 'network_error';
      }
    } else {
      errorCode = 'provider_not_configured';
    }
    let profile = await findLatestBusinessProfileByCustomerId(input.customerId);
    const retained = Boolean(profile && (!record || (profile.source === 'gcis' && record.source === 'mock')));
    let riskScore: BusinessRiskScore | null = null;
    if (record && !retained) {
      profile = await upsertBusinessProfile({...record, customerId: input.customerId, rawPayload: 'rawPayload' in record ? record.rawPayload : record});
      riskScore = await createBusinessRiskScore(calculateBusinessRisk(profile));
    }
    const attempt: BusinessVerificationAttempt = {
      id: `business-attempt-${randomUUID()}`, customerId: input.customerId, taxId: input.taxId,
      requestedProvider, outcome, errorCode, requestOccurred, startedAt, completedAt: new Date().toISOString(),
      profile, retained,
    };
    await saveBusinessVerificationAttempt(attempt, context, riskScore);
    return {profile, riskScore, attempt};
  });
}

export {getBusinessRiskSummary, getBusinessVerification};
