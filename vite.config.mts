import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { resolve } from 'node:path';

export default defineConfig({
  root: resolve(import.meta.dirname, 'src/renderer'),
  base: './',
  plugins: [react()],
  build: {
    outDir: resolve(import.meta.dirname, 'dist/renderer'),
    emptyOutDir: true,
    chunkSizeWarningLimit: 1200,
    rollupOptions: {
      input: {
        overlay: resolve(import.meta.dirname, 'src/renderer/overlay.html'),
        panel: resolve(import.meta.dirname, 'src/renderer/panel.html'),
        mobile: resolve(import.meta.dirname, 'src/renderer/index.html'),
      },
    },
  },
});
