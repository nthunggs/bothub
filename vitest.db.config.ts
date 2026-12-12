// Kiểm thử cần Postgres thật (tự dựng một bản tạm trong thư mục tạm của hệ điều hành). Chạy: npm run test:db
import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    environment: 'node',
    include: ['test/db/**/*.int.test.ts'],
    setupFiles: ['test/setup.ts'],
    testTimeout: 60_000,
    hookTimeout: 120_000,
    fileParallelism: false,
  },
});
