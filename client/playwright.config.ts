import { defineConfig } from '@playwright/test';

export default defineConfig({
  testDir: './e2e',
  testMatch: '**/*.e2e.ts',
  timeout: 30_000,
  fullyParallel: false,
  reporter: 'list',
  outputDir: './test-results',
  use: {
    baseURL: 'http://localhost:5173',
    headless: true,
    trace: 'off',
  },
});
