import { defineConfig, loadEnv } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig(({ mode }) => {
  // API_PORT comes from the repo-root .env shared with the API.
  const env = loadEnv(mode, '../..', '');
  return {
    plugins: [react()],
    server: {
      // Fixed port, clear of Vite's default (5173).
      port: 5180,
      strictPort: true,
      // Mirrors the reverse proxy in production: /api goes to the Fastify API.
      proxy: {
        '/api': `http://127.0.0.1:${env.API_PORT || 3100}`,
      },
    },
  };
});
