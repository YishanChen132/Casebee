import assert from 'node:assert/strict';

const readScope = 'https://www.googleapis.com/auth/gmail.readonly';
const emailScope = 'https://www.googleapis.com/auth/userinfo.email';
const messageText = '您好，我們想詢問品牌形象短片製作的報價。預算 NT$30,000，請提供拍攝及剪輯交付方案。';

class FixtureOAuthClient {
  constructor(clientId, _secret, redirectUri) {
    this.clientId = clientId;
    this.redirectUri = redirectUri;
  }

  generateAuthUrl(options) {
    assert.equal(options.code_challenge_method, 'S256');
    const url = new URL(this.redirectUri);
    url.searchParams.set('state', options.state);
    url.searchParams.set('scope', options.scope.join(' '));
    if (options.nonce) url.searchParams.set('nonce', options.nonce);
    return url.href;
  }

  async getToken({code, codeVerifier}) {
    assert.match(codeVerifier, /^[A-Za-z0-9_-]{43}$/);
    if (this.clientId === 'fixture-login') return {tokens: {id_token: code}};
    if (code === 'denied') throw Object.assign(new Error('synthetic provider error marker'), {response: {data: {error: 'invalid_grant'}}});
    if (code === 'client-rejected') throw Object.assign(new Error('synthetic provider error marker'), {response: {data: {error: 'invalid_client'}}});
    return {tokens: {
      access_token: `fixture-access-${code}`,
      refresh_token: code === 'A' || code.startsWith('access-only-') ? undefined : `fixture-refresh-${code}`,
      expiry_date: Date.now() + 3_600_000,
      scope: code === 'scope-denied' ? emailScope : [readScope, emailScope].join(' '),
    }};
  }

  async verifyIdToken({idToken}) {
    const [sub, nonce] = idToken.split(':');
    return {getPayload: () => ({sub, nonce, email: `${sub}@example.test`, email_verified: true, hd: 'example.test'})};
  }

  setCredentials(tokens) {
    this.tokens = tokens;
  }
}

function mailboxAccount(auth) {
  return auth.tokens.access_token.split('-').at(-1);
}

export const google = {
  auth: {OAuth2: FixtureOAuthClient},
  oauth2({auth}) {
    const id = mailboxAccount(auth);
    return {userinfo: {get: async () => ({data: {id, email: `${id}@example.test`}})}};
  },
  gmail({auth}) {
    const account = mailboxAccount(auth);
    const nextPageToken = `fixture-page-2-${account}`;
    return {users: {messages: {
      async list({userId, pageToken}) {
        assert.equal(userId, 'me');
        if (auth.tokens.access_token.includes('api-disabled')) {
          throw Object.assign(new Error('synthetic provider error marker'), {response: {
            status: 403, data: {error: {errors: [{reason: 'accessNotConfigured'}]}},
          }});
        }
        if (auth.tokens.access_token.includes('refresh-rejected')) {
          throw Object.assign(new Error('synthetic provider error marker'), {response: {
            status: 400, data: {error: 'invalid_grant'},
          }});
        }
        if (pageToken) {
          assert.equal(pageToken, nextPageToken);
          return {data: {messages: [{id: 'message-2'}]}};
        }
        return {data: {messages: [{id: 'message-1'}, {id: 'newsletter-1'}], nextPageToken}};
      },
      async get({userId, id}) {
        assert.equal(userId, 'me');
        assert.match(id, /^(message-[12]|newsletter-1)$/);
        return {data: {
          threadId: 'thread-1',
          internalDate: String(Date.now()),
          payload: {
            mimeType: 'text/plain',
            body: {data: Buffer.from(messageText).toString('base64url')},
            headers: [{name: 'From', value: `${account} Studio <studio@example.test>`},
              {name: 'Subject', value: id === 'newsletter-1' ? 'newsletter' : '品牌短片製作報價'}],
          },
        }};
      },
    }}};
  },
};
