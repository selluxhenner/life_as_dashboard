import { defineConfig } from 'vite';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('.', import.meta.url));

export default defineConfig({
  base: './',
  clearScreen: false,
  server: {
    port: Number(process.env.PORT) || 5500,
    strictPort: !!process.env.PORT,
    proxy: { '/api': 'http://127.0.0.1:8787' }
  },
  build: {
    outDir: 'www',
    emptyOutDir: true,
    target: 'es2022',
    chunkSizeWarningLimit: 900,
    rollupOptions: { input: { main: resolve(root, 'index.html'), ptt: resolve(root, 'ptt.html') } }
  },
  test: {
    environment: 'node',
    include: ['tests/**/*.test.js']
  }
});
