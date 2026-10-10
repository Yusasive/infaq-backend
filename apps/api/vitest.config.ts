import { defineConfig } from 'vitest/config';
import { resolve } from 'path';

export default defineConfig({
  test: {
    globals: true,
    environment: 'node',
    coverage: {
      provider: 'v8',
      reporter: ['text', 'json', 'html'],
      exclude: ['node_modules', 'dist', 'prisma', '**/*.spec.ts', '**/*.e2e.ts'],
      thresholds: { lines: 80, functions: 80, branches: 70 },
    },
    alias: {
      '@infaq/types': resolve(__dirname, '../../packages/types/src/index.ts'),
      '@infaq/validators': resolve(__dirname, '../../packages/validators/src'),
    },
  },
  resolve: {
    alias: {
      '@infaq/types': resolve(__dirname, '../../packages/types/src/index.ts'),
      '@infaq/validators': resolve(__dirname, '../../packages/validators/src'),
    },
  },
});
