import { test, expect, START_BALANCE } from './fixtures/base.js'

const TOO_LONG = '這天的內容太長，無法儲存。請刪減內容後再儲存。'

test.describe('A 快速開始（preview）', () => {
  let srv
  test.beforeEach(async ({ app }) => {
    srv = await app.start('preview', 'daily_note')
  })

  test('A1 啟動後印出網址，標題列顯示 daily_note 與預設餘額點數', async ({ page }) => {
    expect(srv.logs()).toContain('http://localhost:5170/')
    await page.goto(srv.url)
    await expect(page.getByRole('heading', { name: 'daily_note' })).toBeVisible()
    await expect(page.getByText(START_BALANCE)).toBeVisible()
  })

  test('A2 輸入筆記按儲存顯示已儲存', async ({ page }) => {
    await page.goto(srv.url)
    const f = page.frameLocator('iframe')
    await f.getByPlaceholder('今天完成了什麼？').fill('今天完成了 e2e 測試')
    await f.getByRole('button', { name: '儲存', exact: true }).click()
    await expect(f.getByText('已儲存')).toBeVisible()
  })

  test('A3 重新整理後讀回當天筆記', async ({ page }) => {
    await page.goto(srv.url)
    const f = page.frameLocator('iframe')
    await f.getByPlaceholder('今天完成了什麼？').fill('重新整理後還在的筆記')
    await f.getByRole('button', { name: '儲存', exact: true }).click()
    await expect(f.getByText('已儲存')).toBeVisible()
    await page.reload()
    await expect(page.frameLocator('iframe').getByPlaceholder('今天完成了什麼？')).toHaveValue('重新整理後還在的筆記')
  })

  test('A4 連點儲存三次只出現一次已儲存且沒有錯誤', async ({ page }) => {
    await page.goto(srv.url)
    const f = page.frameLocator('iframe')
    await f.getByPlaceholder('今天完成了什麼？').fill('連點測試')
    await f.getByRole('button', { name: '儲存', exact: true }).click({ clickCount: 3 })
    await expect(f.getByText('已儲存')).toHaveCount(1)
    await expect(f.getByRole('alert')).toHaveCount(0)
  })

  test('A5 超過上限的內容顯示太長的提示', async ({ page }) => {
    await page.goto(srv.url)
    const f = page.frameLocator('iframe')
    await f.getByPlaceholder('今天完成了什麼？').fill('字'.repeat(100_000)) // 約 300KB
    await f.getByRole('button', { name: '儲存', exact: true }).click()
    await expect(f.getByRole('alert')).toHaveText(TOO_LONG)
  })

  test('A6 錯誤後再成功儲存，舊錯誤訊息消失', async ({ page }) => {
    await page.goto(srv.url)
    const f = page.frameLocator('iframe')
    const box = f.getByPlaceholder('今天完成了什麼？')
    await box.fill('字'.repeat(100_000))
    await f.getByRole('button', { name: '儲存', exact: true }).click()
    await expect(f.getByRole('alert')).toHaveText(TOO_LONG)
    await box.fill('縮短後的內容')
    await f.getByRole('button', { name: '儲存', exact: true }).click()
    await expect(f.getByText('已儲存')).toBeVisible()
    await expect(f.getByRole('alert')).toHaveCount(0)
    await expect(f.getByText(TOO_LONG)).toHaveCount(0)
  })

  test('A7 鎖定狀態開時儲存與整理摘要停用，切回後恢復且文字還在', async ({ page }) => {
    await page.goto(srv.url)
    const f = page.frameLocator('iframe')
    const box = f.getByPlaceholder('今天完成了什麼？')
    const save = f.getByRole('button', { name: '儲存', exact: true })
    const sum = f.getByRole('button', { name: /整理摘要/ })
    await box.fill('鎖定測試的文字')
    // 當天要有儲存的記事，「整理摘要」平常才可按（測案 H14）
    await save.click()
    await expect(f.getByText('已儲存')).toBeVisible()
    await expect(save).toBeEnabled()
    await expect(sum).toBeEnabled()
    await page.getByRole('button', { name: '鎖定狀態：關' }).click()
    await expect(page.getByRole('button', { name: '鎖定狀態：開' })).toBeVisible()
    await expect(save).toBeDisabled()
    await expect(sum).toBeDisabled()
    await page.getByRole('button', { name: '鎖定狀態：開' }).click()
    await expect(save).toBeEnabled()
    await expect(sum).toBeEnabled()
    await expect(box).toHaveValue('鎖定測試的文字')
  })
})
