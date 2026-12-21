import { defineConfig } from 'vite';
import { resolve } from 'node:path';

export default defineConfig({
  optimizeDeps: {
    exclude: ['@ffmpeg/ffmpeg', '@ffmpeg/util'],
  },
  build: {
    rollupOptions: {
      input: {
        main: resolve(__dirname, 'index.html'),
        gallery: resolve(__dirname, 'gallery.html'),
        account: resolve(__dirname, 'account.html'),
        devices: resolve(__dirname, 'devices.html'),
        design: resolve(__dirname, 'design.html'),
        share: resolve(__dirname, 'share.html'),
        cleanup: resolve(__dirname, 'cleanup.html'),
        files: resolve(__dirname, 'files.html'),
        memories: resolve(__dirname, 'memories.html'),
        emergencyKit: resolve(__dirname, 'emergency-kit.html'),
        privacy: resolve(__dirname, 'privacy.html'),
        terms: resolve(__dirname, 'terms.html'),
        contact: resolve(__dirname, 'contact.html'),
        admin: resolve(__dirname, 'admin.html'),
      },
    },
  },
});
