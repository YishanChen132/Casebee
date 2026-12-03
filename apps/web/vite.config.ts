import {defineConfig} from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig(({mode}) => {
  const preview = mode === 'production' && process.env.VITE_WORKSPACE_PREVIEW_ENABLED === 'true';
  if (preview && (process.env.VITE_DATA_ACCESS_ENABLED === 'true' || process.env.VITE_API_BASE_URL)) {
    throw new Error('Workspace preview requires same-origin auth and disabled private data');
  }
  return {
    plugins: [react()],
    define: {
      'import.meta.env.VITE_DEMO_MODE': JSON.stringify(mode === 'demo' ? 'true' : 'false'),
      'import.meta.env.VITE_AUTH_REQUIRED': JSON.stringify(mode !== 'demo' && (mode === 'production' || process.env.VITE_AUTH_REQUIRED === 'true') ? 'true' : 'false'),
      'import.meta.env.VITE_DATA_ACCESS_ENABLED': JSON.stringify(mode !== 'demo' && process.env.VITE_DATA_ACCESS_ENABLED === 'true' ? 'true' : 'false'),
      'import.meta.env.VITE_WORKSPACE_PREVIEW_ENABLED': JSON.stringify(preview ? 'true' : 'false'),
      ...(preview && {'import.meta.env.VITE_API_BASE_URL': JSON.stringify('')}),
    },
    server: {
      port: 5173,
    },
  };
});
