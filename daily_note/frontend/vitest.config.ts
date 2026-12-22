import { defineConfig } from 'vitest/config'

export default defineConfig({
  // 漂移守衛要用 ?raw 讀上一層的 ops.yaml，預設只允許 frontend/ 之內
  server: { fs: { allow: ['..'] } },
  test: {
    environment: 'jsdom',
    include: ['**/*.test.{ts,tsx}'],
    minWorkers: 1,
    maxWorkers: 2,
    testTimeout: 30_000,
  },
})
