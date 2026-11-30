import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { resolve } from 'node:path';

export default defineConfig({
  root: resolve(__dirname, 'src/renderer'),
  base: './',
  plugins: [react()],
  build: {
    outDir: resolve(__dirname, 'dist/renderer'),
    emptyOutDir: true,
    chunkSizeWarningLimit: 1200,
    rollupOptions: {
      input: {
        overlay: resolve(__dirname, 'src/renderer/overlay.html'),
        panel: resolve(__dirname, 'src/renderer/panel.html'),
        mobile: resolve(__dirname, 'src/renderer/index.html'),
      },
    },
  },
});
