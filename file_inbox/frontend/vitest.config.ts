import { defineConfig } from 'vitest/config'

export default defineConfig({
  // 漂移守衛要用 ?raw 讀上一層的 ops.yaml，預設只允許 frontend/ 之內
  server: { fs: { allow: ['..'] } },
  test: {
    environment: 'jsdom',
    // 檔名用 .spec：.test.ts 會被 node --test 的預設樣式撿去當 node:test 跑
    include: ['**/*.spec.{ts,tsx}'],
  },
})
