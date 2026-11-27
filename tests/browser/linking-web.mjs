import {createServer} from 'vite';
import react from '@vitejs/plugin-react';
import {fileURLToPath} from 'node:url';

const server = await createServer({
  root: fileURLToPath(new URL('../../apps/web/', import.meta.url)),
  configFile: false,
  envFile: false,
  plugins: [react()],
  define: {'import.meta.env.VITE_API_BASE_URL': JSON.stringify(process.env.ACCEPTANCE_API_ORIGIN)},
  server: {host: '127.0.0.1', port: Number(process.env.ACCEPTANCE_WEB_PORT), strictPort: true},
});
await server.listen();
console.log('ACCEPTANCE_VITE_READY');
for (const signal of ['SIGTERM', 'SIGINT']) process.once(signal, async () => {await server.close(); process.exit(0);});
