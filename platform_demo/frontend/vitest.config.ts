import { defineConfig } from 'vitest/config'

export default defineConfig({
  // 漂移守衛要用 ?raw 讀上一層的 ops.yaml，預設只允許 frontend/ 之內
  server: { fs: { allow: ['..'] } },
  test: {
    environment: 'jsdom',
    include: ['**/*.test.{ts,tsx}'],
    // AiHub 掃描在 2 顆 CPU 的容器裡跑測試，但 vitest 會照主機核心數開行程，互搶 CPU 就會偶發逾時而被退件。
    // 所以行程數固定為 2；單條時限放寬，只用來抓卡死，不用來量速度。
    minWorkers: 1,
    maxWorkers: 2,
    testTimeout: 30_000,
  },
})
