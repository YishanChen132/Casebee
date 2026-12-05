import {register} from 'node:module';
import {Server} from 'node:net';
import {isMainThread} from 'node:worker_threads';

if (isMainThread) {
  const listen = Server.prototype.listen;
  Server.prototype.listen = function (port, callback) {
    if (!Number.isInteger(port) || port < 1024) throw new Error('Gmail fixture requires a local test port');
    return listen.call(this, port, '127.0.0.1', callback);
  };
  register(import.meta.url);
}

export async function resolve(specifier, context, next) {
  if (specifier === 'googleapis') {
    return {url: new URL('./gmail-workspace-provider.mjs', import.meta.url).href, shortCircuit: true};
  }
  return next(specifier, context);
}
