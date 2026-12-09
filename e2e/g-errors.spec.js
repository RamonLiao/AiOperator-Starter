import { test, expect, occupyPort, expectPortsFree, portsFree } from './fixtures/base.js'

test.describe('G 錯誤情境', () => {
  test('G1 5170 被占用時在建置前報錯並提示 AIOP_PORT，無殘留', async ({ app }) => {
    const occ = await occupyPort(5170)
    try {
      const r = await app.run(['preview', '--', 'daily_note'], { timeout: 60_000 })
      expect(r.code, r.out).not.toBe(0)
      expect(r.code).not.toBe('timeout')
      expect(r.out).toContain('AIOP_PORT')
      expect(r.out).not.toMatch(/vite v\d|building|已啟動/)
      expect(await portsFree([5171, 5172])).toBe(true)
    } finally {
      await occ.close()
    }
    await expectPortsFree()
  })

  test('G2 後端埠 5172 被占用時不印已啟動、報錯結束、5170 不殘留', async ({ app }) => {
    const occ = await occupyPort(5172)
    try {
      const r = await app.run(['preview', '--', 'daily_note'], { timeout: 60_000 })
      expect(r.code, r.out).not.toBe(0)
      expect(r.code).not.toBe('timeout')
      expect(r.out).not.toMatch(/已啟動/)
      expect(await portsFree([5170, 5171])).toBe(true)
    } finally {
      await occ.close()
    }
    await expectPortsFree()
  })

  test('G3 啟動後按 Ctrl-C，5170–5172 全部釋放', async ({ app }) => {
    const srv = await app.start('preview', 'daily_note')
    expect(await portsFree([5170, 5172])).toBe(false)
    srv.interrupt()
    await Promise.race([srv.done, new Promise((r) => setTimeout(r, 20_000))])
    expect(srv.exited()).toBe(true)
    await expectPortsFree()
  })
})
