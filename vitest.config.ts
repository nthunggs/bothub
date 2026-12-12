import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    environment: 'node',
    include: ['test/**/*.test.ts'],
    // Kiểm thử cần Postgres chạy riêng bằng `npm run test:db`
    exclude: ['test/db/**', 'node_modules/**'],
    setupFiles: ['test/setup.ts'],
  },
});
