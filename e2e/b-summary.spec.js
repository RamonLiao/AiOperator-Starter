import { test, expect, START_BALANCE } from './fixtures/base.js'
import { chargeDialog, confirmCharge, cancelCharge, settleLines } from './fixtures/charge.js'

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
    await f.getByPlaceholder('今天完成了什麼？').fill('要整理的記事')
    await f.getByRole('button', { name: '儲存', exact: true }).click()
    await expect(f.getByText('已儲存')).toBeVisible()
    await f.getByRole('button', { name: /整理摘要/ }).click()
    await confirmCharge(page)
    await expect(f.getByRole('alert')).toHaveText('摘要服務暫時無法使用，這次不會扣點。請稍後再試。')
    await expect(page.getByText(START_BALANCE)).toBeVisible()
  })

  test('B3 外框確認扣點框按取消：框關閉、按鈕恢復可按、沒有錯誤訊息、餘額不變', async ({ app, page }) => {
    const srv = await app.start('preview', 'daily_note')
    await page.goto(srv.url)
    const f = page.frameLocator('iframe')
    await f.getByPlaceholder('今天完成了什麼？').fill('要整理的記事')
    await f.getByRole('button', { name: '儲存', exact: true }).click()
    await expect(f.getByText('已儲存')).toBeVisible()
    await f.getByRole('button', { name: /整理摘要/ }).click()
    await expect(chargeDialog(page)).toBeVisible()
    await cancelCharge(page)
    await expect(f.getByRole('button', { name: /整理摘要/ })).toBeEnabled()
    await expect(f.getByRole('alert')).toHaveCount(0)
    await expect(page.getByText(START_BALANCE)).toBeVisible()
    expect(settleLines(srv)).toEqual([])
  })
})
