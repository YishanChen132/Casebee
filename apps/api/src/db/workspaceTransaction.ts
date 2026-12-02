import type {Response} from 'express';
import {runWorkspaceTransaction} from './pool.js';

export function bindWorkspaceRequest(workspaceId: string, response: Response, next: () => void) {
  const completed = new Promise<void>((resolve) => {
    response.once('finish', resolve);
    response.once('close', resolve);
  });
  void runWorkspaceTransaction(workspaceId, () => {
    next();
    return completed;
  }).catch(() => {
    if (!response.headersSent) response.status(503).json({error: {message: 'Workspace transaction unavailable'}});
  });
}
