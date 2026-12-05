import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

const apiPort = process.env.ARTIFACT_APP_PORT ?? '8800';

// https://vite.dev/config/
export default defineConfig({
  plugins: [react()],
  server: {
    host: '127.0.0.1',
    port: 5173,
    proxy: {
      // The server checks the Host header. changeOrigin sends the server's own host.
      '/api': { target: `http://127.0.0.1:${apiPort}`, changeOrigin: true },
    },
  },
  build: {
    outDir: 'dist',
    emptyOutDir: true,
  },
});
