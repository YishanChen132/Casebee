import dotenv from 'dotenv';
import net from 'node:net';
import {syncBuiltinESMExports} from 'node:module';

dotenv.config = () => ({parsed: {}});
dotenv.configDotenv = () => ({parsed: {}});
const local = host => ['localhost', '127.0.0.1', '::1', '[::1]'].includes(host);
const connect = net.Socket.prototype.connect;
net.Socket.prototype.connect = function (...args) {
  const options = net._normalizeArgs(args)[0];
  if (!options.path && !local(options.host ?? 'localhost')) throw new Error('Acceptance blocked nonlocal socket');
  return Reflect.apply(connect, this, args);
};
const listen = net.Server.prototype.listen;
net.Server.prototype.listen = function (...args) {
  if (typeof args[0] === 'number') {
    if (typeof args[1] === 'string') args[1] = '127.0.0.1';
    else args.splice(1, 0, '127.0.0.1');
  } else if (args[0] && typeof args[0] === 'object' && 'port' in args[0]) {
    args[0] = {...args[0], host: '127.0.0.1'};
  }
  return Reflect.apply(listen, this, args);
};
const fetchLocal = globalThis.fetch;
globalThis.fetch = (input, options) => {
  if (!local(new URL(typeof input === 'string' || input instanceof URL ? input : input.url).hostname)) {
    throw new Error('Acceptance blocked nonlocal fetch');
  }
  return fetchLocal(input, options);
};
syncBuiltinESMExports();
