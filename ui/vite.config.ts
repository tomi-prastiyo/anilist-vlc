import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

// https://vitejs.dev/config/
export default defineConfig({
  plugins: [react()],
  base: './', // Important for Electron: use relative paths for assets
  server: {
    fs: {
      allow: ['..'],
    },
  },
});
