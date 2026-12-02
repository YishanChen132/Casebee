import {createHash, timingSafeEqual} from 'node:crypto';

export interface LinkingOperator {id: string; customerIds: string[]; caseIds: string[]; messageIds: string[]; workspaceId?: string}
export class LinkingError extends Error {
  constructor(public statusCode: number, message: string) {super(message);}
}

export function authenticateLinkingOperator(authorization: string | undefined): LinkingOperator {
  const raw = process.env.CROSS_PLATFORM_LINK_OPERATORS;
  if (!raw) throw new LinkingError(503, 'Cross-platform linking is disabled');
  let entries: Array<LinkingOperator & {token: string}>;
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed) || parsed.length === 0 || parsed.length > 100) throw new Error();
    const ids = new Set<string>();
    const tokens = new Set<string>();
    const scope = (value: unknown) => {
      if (!Array.isArray(value) || value.length > 1000 || !value.every((id) => typeof id === 'string' && id.length > 0 && id.length < 1024 && id !== '*' && !id.includes('\u0000'))) throw new Error();
      return [...new Set(value)] as string[];
    };
    entries = parsed.map((entry) => {
      if (!entry || typeof entry.id !== 'string' || !entry.id.trim() || entry.id.length > 100 || entry.id.includes('\u0000')
        || typeof entry.token !== 'string' || !/^[!-~]{24,512}$/.test(entry.token) || ids.has(entry.id) || tokens.has(entry.token)) throw new Error();
      ids.add(entry.id); tokens.add(entry.token);
      return {id: entry.id, token: entry.token, customerIds: scope(entry.customerIds), caseIds: scope(entry.caseIds), messageIds: scope(entry.messageIds ?? [])};
    });
  } catch {throw new LinkingError(503, 'Cross-platform operator configuration is invalid');}
  const supplied = /^Bearer ([!-~]{24,512})$/.exec(authorization ?? '')?.[1];
  if (!supplied) throw new LinkingError(401, 'Linking authorization required');
  const hash = createHash('sha256').update(supplied).digest();
  let matched: LinkingOperator | undefined;
  for (const entry of entries) {
    if (timingSafeEqual(hash, createHash('sha256').update(entry.token).digest())) matched = {id: entry.id, customerIds: entry.customerIds, caseIds: entry.caseIds, messageIds: entry.messageIds};
  }
  if (!matched) throw new LinkingError(401, 'Invalid linking authorization');
  return matched;
}

export function sessionLinkingOperator(input: {id: string; workspaceId: string}): LinkingOperator {
  return {id: input.id, workspaceId: input.workspaceId, customerIds: [], caseIds: [], messageIds: []};
}
