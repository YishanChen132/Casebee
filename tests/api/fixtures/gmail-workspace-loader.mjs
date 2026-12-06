import {register} from 'node:module';
import {Server} from 'node:net';
import {isMainThread} from 'node:worker_threads';

if (isMainThread) {
  const listen = Server.prototype.listen;
  Server.prototype.listen = function (port, callback) {
    if (!Number.isInteger(port) || port < 1024) throw new Error('Gmail fixture requires a local test port');
    return listen.call(this, port, '127.0.0.1', callback);
  };
  globalThis.fetch = async (input, init) => {
    const path = new URL(input).href;
    const account = path === 'https://api.line.me/v2/oauth/verify'
      ? /^fixture-line-token-([AB])$/.exec(init.body.get('access_token'))?.[1]
      : /^Bearer fixture-line-token-([AB])$/.exec(init?.headers?.Authorization)?.[1];
    if (path === 'https://api.line.me/v2/oauth/verify' && init.method === 'POST') {
      return account ? Response.json({client_id: account === 'A' ? '10001' : '10002'}) : new Response(null, {status: 400});
    }
    if (path === 'https://api.line.me/v2/bot/info') {
      return account ? Response.json({userId: 'U' + account.toLowerCase().repeat(32)}) : new Response(null, {status: 401});
    }
    throw new Error('Unexpected external request from Workspace fixture');
  };
  register(import.meta.url);
}

export async function resolve(specifier, context, next) {
  if (specifier === 'googleapis') {
    return {url: new URL('./gmail-workspace-provider.mjs', import.meta.url).href, shortCircuit: true};
  }
  return next(specifier, context);
}
