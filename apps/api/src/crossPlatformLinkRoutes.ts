import {Router} from 'express';
import {getCrossPlatformLinkContext, linkCustomerIdentity, linkMessageToCase, unlinkCrossPlatformLink} from './repositories/crossPlatformLinksRepository.js';
import {proposeLinkedMessage, resolveLinkedReview} from './services/crossPlatformLinkingService.js';
import {authenticateLinkingOperator, LinkingError, sessionLinkingOperator} from './services/linkingAuthorization.js';
import {authRequired} from './services/authService.js';
import {ReviewConflictError} from './repositories/aiReviewRepository.js';

export const crossPlatformLinkRoutes = Router();
const id = (value: unknown): value is string => typeof value === 'string' && value.length > 0 && value.length < 1024 && !value.includes('\u0000');

crossPlatformLinkRoutes.use(async (request, response) => {
  try {
    const operator = authRequired()
      ? request.auth ? sessionLinkingOperator({id: request.auth.id, workspaceId: request.auth.workspaceId}) : (() => {throw new LinkingError(401, 'Authentication required');})()
      : authenticateLinkingOperator(request.header('authorization'));
    const parts = request.path.split('/').filter(Boolean);
    if (request.method === 'GET' && request.path === '/context') {response.json({data: await getCrossPlatformLinkContext(operator)}); return;}
    const body = request.body;
    if (request.method !== 'POST' || !body || body.confirmed !== true && parts[0] !== 'reviews') throw new LinkingError(400, 'Explicit confirmation is required');
    let data;
    if (parts.length === 1 && ['identity-links', 'case-links'].includes(parts[0])) {
      if (body.expectedLinkVersion !== undefined && (!Number.isSafeInteger(body.expectedLinkVersion) || body.expectedLinkVersion < 1)) throw new LinkingError(400, 'Invalid observed link version');
      if (body.expectedSourceCaseId !== null && !id(body.expectedSourceCaseId)) throw new LinkingError(400, 'Original Case snapshot is required');
      if (parts[0] === 'identity-links') {
        if (!id(body.sourceMessageId) || !id(body.targetCustomerId)) throw new LinkingError(400, 'Invalid identity link payload');
        data = await linkCustomerIdentity(operator, body);
      } else {
        if (!id(body.messageId) || !id(body.targetCaseId)) throw new LinkingError(400, 'Invalid Case link payload');
        data = await linkMessageToCase(operator, body);
      }
    } else if (parts.length === 3 && id(parts[1]) && parts[2] === 'unlink' && ['identity-links', 'case-links'].includes(parts[0])) {
      if (!Number.isSafeInteger(body.expectedVersion) || body.expectedVersion < 1) throw new LinkingError(400, 'Invalid link version');
      data = await unlinkCrossPlatformLink(operator, parts[0] === 'identity-links' ? 'identity' : 'case', parts[1], body.expectedVersion);
    } else if (parts.length === 3 && parts[0] === 'case-links' && id(parts[1]) && parts[2] === 'propose') {
      if (!Number.isSafeInteger(body.expectedVersion) || body.expectedVersion < 1) throw new LinkingError(400, 'Invalid link version');
      data = await proposeLinkedMessage(operator, parts[1], body.expectedVersion);
    } else if (parts.length === 3 && parts[0] === 'reviews' && id(parts[1]) && parts[2] === 'resolve') {
      if (!['apply', 'keep', 'edit'].includes(body.action)) throw new LinkingError(400, 'Invalid review action');
      data = await resolveLinkedReview(operator, parts[1], body.action, body.value, body.expectedLinkVersion);
    } else throw new LinkingError(404, 'Linking endpoint not found');
    response.json({data});
  } catch (error) {
    const status = error instanceof LinkingError ? error.statusCode : error instanceof ReviewConflictError ? 409 : 500;
    response.status(status).json({error: {message: error instanceof LinkingError || error instanceof ReviewConflictError ? error.message : 'Linking operation failed'}});
  }
});
