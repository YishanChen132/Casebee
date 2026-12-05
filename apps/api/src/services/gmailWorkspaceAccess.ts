export const gmailWorkspaceEnabled = process.env.CASEBEE_GMAIL_WORKSPACE_ENABLED === 'true';

const allowedRoutes: ReadonlyArray<[string, RegExp]> = [
  ['GET', /^\/integrations\/gmail\/(status|callback|skipped)$/],
  ['POST', /^\/integrations\/gmail\/(auth|poll|disconnect|skipped\/[^/]+\/import)$/],
  ['GET', /^\/cases(?:\/[^/]+(?:\/details)?)?$/],
  ['PATCH', /^\/cases\/[^/]+$/],
  ['POST', /^\/cases\/[^/]+\/(?:mark-non-case|restore)$/],
  ['GET', /^\/customers(?:\/[^/]+\/details)?$/],
  ['PATCH', /^\/alerts\/[^/]+\/resolve$/],
  ['GET', /^\/messages(?:\/[^/]+\/(?:review|reply-status-history))?$/],
  ['POST', /^\/messages\/[^/]+\/(?:reanalyze|exclude|exclude-sender|restore)$/],
  ['PATCH', /^\/messages\/[^/]+\/reply-status$/],
  ['POST', /^\/reviews\/[^/]+\/resolve$/],
  ['GET', /^\/message-exclusion-rules$/],
  ['PATCH', /^\/message-exclusion-rules\/[^/]+$/],
  ['GET', /^\/rag\/examples$/],
  ['GET', /^\/rules\/status$/],
];

export function isGmailWorkspaceRoute(method: string, path: string) {
  return allowedRoutes.some(([verb, route]) => method === verb && route.test(path));
}
