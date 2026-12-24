import { defineConfig } from 'vite';
import { resolve } from 'node:path';

const isRelease = process.env.VITE_RELEASE_BUILD === 'true';

const input = {
  main: resolve(__dirname, 'index.html'),
  gallery: resolve(__dirname, 'gallery.html'),
  account: resolve(__dirname, 'account.html'),
  devices: resolve(__dirname, 'devices.html'),
  share: resolve(__dirname, 'share.html'),
  cleanup: resolve(__dirname, 'cleanup.html'),
  files: resolve(__dirname, 'files.html'),
  memories: resolve(__dirname, 'memories.html'),
  emergencyKit: resolve(__dirname, 'emergency-kit.html'),
  privacy: resolve(__dirname, 'privacy.html'),
  terms: resolve(__dirname, 'terms.html'),
  contact: resolve(__dirname, 'contact.html'),
  deleteAccount: resolve(__dirname, 'delete-account.html'),
  setupLaptop: resolve(__dirname, 'setup-laptop.html'),
  help: resolve(__dirname, 'help.html'),
  resetPassword: resolve(__dirname, 'reset-password.html'),
};

// Keep internal design/admin pages out of release APKs and production bundles
if (!isRelease) {
  input.design = resolve(__dirname, 'design.html');
  input.admin = resolve(__dirname, 'admin.html');
}

export default defineConfig({
  optimizeDeps: {
    exclude: ['@ffmpeg/ffmpeg', '@ffmpeg/util'],
  },
  build: {
    rollupOptions: {
      input,
    },
  },
});
