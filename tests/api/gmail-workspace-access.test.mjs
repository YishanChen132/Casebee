import assert from 'node:assert/strict';
import {test} from 'node:test';
import {isGmailWorkspaceRoute} from '../../apps/api/dist/services/gmailWorkspaceAccess.js';

test('Gmail Workspace exposes the Session-scoped Gmail and case workflow', () => {
  for (const [method, path] of [
    ['POST', '/integrations/gmail/auth'], ['GET', '/integrations/gmail/callback'],
    ['POST', '/integrations/gmail/poll'], ['POST', '/integrations/gmail/disconnect'],
    ['GET', '/integrations/gmail/status'], ['GET', '/messages'],
    ['POST', '/messages/message-1/reanalyze'], ['GET', '/messages/message-1/review'],
    ['GET', '/customers/customer-1/details'], ['GET', '/cases/case-1/details'],
    ['PATCH', '/cases/case-1'],
  ]) {
    assert.equal(isGmailWorkspaceRoute(method, path), true, `${method} ${path}`);
  }
});

test('Gmail Workspace rejects unrelated APIs and unsafe OAuth entry points', () => {
  for (const [method, path] of [
    ['GET', '/integrations/gmail/auth'], ['GET', '/integrations/gmail/disconnect'],
    ['POST', '/messages/import'], ['POST', '/demo/import'], ['POST', '/rules/run'],
    ['POST', '/rag/examples'], ['PATCH', '/rag/examples/example-1/deactivate'],
    ['GET', '/linking/cases/case-1'], ['GET', '/integrations/line/status'],
    ['POST', '/integrations/line/connections'], ['POST', '/webhooks/line'],
    ['GET', '/cases/case-1/details/extra'],
  ]) {
    assert.equal(isGmailWorkspaceRoute(method, path), false, `${method} ${path}`);
  }
});
