import { defineConfig } from '@playwright/test'

export default defineConfig({
  testDir: './e2e',
  testMatch: '**/*.spec.js',
  fullyParallel: false,
  workers: 1, // 固定埠 5170–5172，不能平行
  timeout: 120_000,
  expect: { timeout: 10_000 },
  reporter: [['list']],
  use: { headless: true, actionTimeout: 10_000, navigationTimeout: 20_000 },
})
