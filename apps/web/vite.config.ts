import {defineConfig} from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig(({mode}) => ({
  plugins: [react()],
  define: {
    'import.meta.env.VITE_DEMO_MODE': JSON.stringify(mode === 'demo' ? 'true' : 'false'),
    'import.meta.env.VITE_AUTH_REQUIRED': JSON.stringify(mode !== 'demo' && (mode === 'production' || process.env.VITE_AUTH_REQUIRED === 'true') ? 'true' : 'false'),
    'import.meta.env.VITE_DATA_ACCESS_ENABLED': JSON.stringify(mode !== 'demo' && process.env.VITE_DATA_ACCESS_ENABLED === 'true' ? 'true' : 'false'),
  },
  server: {
    port: 5173,
  },
}));
