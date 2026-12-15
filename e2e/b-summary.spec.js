import { test, expect, START_BALANCE } from './fixtures/base.js'

test.describe('B 摘要需要金鑰', () => {
  test('B1 沒有 cap.local.env 時啟動訊息顯示 llm 未設金鑰（回 503），也沒有 env.local 的金鑰提醒', async ({ app }) => {
    const srv = await app.start('preview', 'daily_note')
    expect(srv.logs()).toMatch(/llm＝未設金鑰\(回 503\)/)
    expect(srv.logs()).not.toMatch(/env\.example 列了/)
  })

  test('B2 沒設金鑰按整理摘要，顯示暫時無法使用且點數不變', async ({ app, page }) => {
    const srv = await app.start('preview', 'daily_note')
    await page.goto(srv.url)
    const f = page.frameLocator('iframe')
    // 測案未寫前置：當天沒有記事時產品會先回「這一天還沒有記事」，所以先存一筆
    await f.getByPlaceholder('今天完成了什麼？').fill('要整理的記事')
    await f.getByRole('button', { name: '儲存', exact: true }).click()
    await expect(f.getByText('已儲存')).toBeVisible()
    await f.getByRole('button', { name: /整理摘要/ }).click()
    await f.getByRole('button', { name: '確認送出' }).click()
    await expect(f.getByRole('alert')).toHaveText('摘要服務暫時無法使用，這次不會扣點。請稍後再試。')
    await expect(page.getByText(START_BALANCE)).toBeVisible()
  })

  test('B3 確認框按取消後關閉，沒有送出請求也沒有錯誤', async ({ app, page }) => {
    const srv = await app.start('preview', 'daily_note')
    const summaryRequests = []
    page.on('request', (r) => r.url().includes('/summary') && summaryRequests.push(r.url()))
    await page.goto(srv.url)
    const f = page.frameLocator('iframe')
    await f.getByRole('button', { name: /整理摘要/ }).click()
    await expect(f.getByText(/這次整理會扣點數.*確定要送出嗎？/)).toBeVisible()
    await f.getByRole('button', { name: '取消' }).click()
    await expect(f.getByText(/這次整理會扣點數.*確定要送出嗎？/)).toHaveCount(0)
    await expect(f.getByRole('alert')).toHaveCount(0)
    expect(summaryRequests).toEqual([])
  })
})
