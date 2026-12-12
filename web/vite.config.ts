import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

// Build ra web/dist, máy chủ Hono phục vụ dưới /admin. Khi chạy dev, chuyển /api và /hooks sang máy chủ.
export default defineConfig({
  base: '/admin/',
  plugins: [react()],
  build: { outDir: 'dist', sourcemap: false },
  server: {
    port: 5173,
    proxy: {
      '/api': 'http://127.0.0.1:3410',
      '/hooks': 'http://127.0.0.1:3410',
    },
  },
});
