import {defineConfig} from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig(({mode}) => {
  const preview = mode === 'production' && process.env.VITE_WORKSPACE_PREVIEW_ENABLED === 'true';
  const gmailWorkspace = mode === 'production' && process.env.VITE_GMAIL_WORKSPACE_ENABLED === 'true';
  const lineWorkspace = mode === 'production' && process.env.VITE_LINE_WORKSPACE_ENABLED === 'true';
  if (lineWorkspace && !gmailWorkspace) throw new Error('LINE Workspace requires the limited Workspace build');
  if (preview && (process.env.VITE_DATA_ACCESS_ENABLED === 'true' || process.env.VITE_API_BASE_URL)) {
    throw new Error('Workspace preview requires same-origin auth and disabled private data');
  }
  if (gmailWorkspace && (preview || process.env.VITE_DATA_ACCESS_ENABLED === 'true' || process.env.VITE_API_BASE_URL)) {
    throw new Error('Gmail Workspace requires same-origin auth and exclusive use of the limited data API');
  }
  return {
    plugins: [react()],
    define: {
      'import.meta.env.VITE_DEMO_MODE': JSON.stringify(mode === 'demo' ? 'true' : 'false'),
      'import.meta.env.VITE_AUTH_REQUIRED': JSON.stringify(mode !== 'demo' && (mode === 'production' || process.env.VITE_AUTH_REQUIRED === 'true') ? 'true' : 'false'),
      'import.meta.env.VITE_DATA_ACCESS_ENABLED': JSON.stringify(mode !== 'demo' && process.env.VITE_DATA_ACCESS_ENABLED === 'true' ? 'true' : 'false'),
      'import.meta.env.VITE_WORKSPACE_PREVIEW_ENABLED': JSON.stringify(preview ? 'true' : 'false'),
      'import.meta.env.VITE_GMAIL_WORKSPACE_ENABLED': JSON.stringify(gmailWorkspace ? 'true' : 'false'),
      'import.meta.env.VITE_LINE_WORKSPACE_ENABLED': JSON.stringify(lineWorkspace ? 'true' : 'false'),
      ...((preview || gmailWorkspace) && {'import.meta.env.VITE_API_BASE_URL': JSON.stringify('')}),
    },
    server: {
      port: 5173,
    },
  };
});
