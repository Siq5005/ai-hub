import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import { viteSingleFile } from 'vite-plugin-singlefile';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const apiPort = process.env.AI_HUB_HTTP_PORT || '19889';

export default defineConfig(({ mode }) => {
  const singleFile = mode === 'singlefile' || process.env.AI_HUB_SINGLEFILE === '1';
  return {
    root: __dirname,
    plugins: singleFile ? [react(), tailwindcss(), viteSingleFile()] : [react(), tailwindcss()],
    base: singleFile ? './' : '/',
    build: {
      outDir: path.resolve(__dirname, singleFile ? 'dist-mcp' : 'dist'),
      emptyOutDir: true,
      sourcemap: false,
      target: 'es2022',
      ...(singleFile
        ? {
            cssCodeSplit: false,
            assetsInlineLimit: 100_000_000,
            chunkSizeWarningLimit: 1200,
          }
        : {}),
    },
    server: {
      port: 5173,
      proxy: {
        '/api': `http://127.0.0.1:${apiPort}`,
        '/health': `http://127.0.0.1:${apiPort}`,
      },
    },
  };
});
