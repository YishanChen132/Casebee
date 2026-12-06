type GmailSyncCode = 'not_configured' | 'not_connected' | 'expired_without_refresh' | 'refresh_rejected' | 'authorization_rejected' |
  'gmail_api_disabled' | 'gmail_api_denied' | 'gmail_rate_limited' | 'gmail_api_unavailable' |
  'database_permission' | 'database_error' | 'sync_busy' | 'sync_error';

export class GmailSyncError extends Error {
  constructor(readonly code: GmailSyncCode, readonly status: number, readonly upstreamStatus?: number) {
    super(code);
  }
}

export function classifyGmailRequestError(error: unknown) {
  const response = (error as {response?: {
    status?: unknown;
    data?: {error?: string | {errors?: Array<{reason?: unknown}>; details?: Array<{reason?: unknown}>}};
  }} | null)?.response;
  const status = typeof response?.status === 'number' && Number.isInteger(response.status) &&
    response.status >= 400 && response.status <= 599 ? response.status : undefined;
  const detail = response?.data?.error;
  const reasons = typeof detail === 'object' && detail !== null
    ? [detail.errors, detail.details].flatMap(items => Array.isArray(items) ? items.map(item => item?.reason) : [])
    : [];
  if (detail === 'invalid_grant') return new GmailSyncError('refresh_rejected', 409, status);
  if (status === 401) return new GmailSyncError('authorization_rejected', 409, status);
  if (reasons.includes('SERVICE_DISABLED') || reasons.includes('accessNotConfigured')) return new GmailSyncError('gmail_api_disabled', 503, status);
  if (status === 429 || reasons.some(reason => reason === 'rateLimitExceeded' || reason === 'userRateLimitExceeded')) {
    return new GmailSyncError('gmail_rate_limited', 429, status);
  }
  if (status === 400 || status === 403) return new GmailSyncError('gmail_api_denied', 502, status);
  return new GmailSyncError('gmail_api_unavailable', 502, status);
}

export function classifyGmailSyncError(error: unknown) {
  if (error instanceof GmailSyncError) return error;
  const db = error as {code?: unknown; severity?: unknown} | null;
  if (db?.code === '42501') return new GmailSyncError('database_permission', 503);
  if (typeof db?.severity === 'string') return new GmailSyncError('database_error', 503);
  return new GmailSyncError('sync_error', 500);
}
