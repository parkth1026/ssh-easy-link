import { defineConfig } from '@playwright/test';

export default defineConfig({
  testDir: './e2e/m2',
  timeout: 100_000,
  expect: { timeout: 10_000 },
  workers: 1,
  retries: 0,
  reporter: 'list',
  outputDir: '../artifacts/m2-playwright',
  use: {
    browserName: 'chromium',
    headless: true,
    viewport: { width: 1280, height: 800 },
    screenshot: 'only-on-failure',
    trace: 'retain-on-failure',
  },
});
