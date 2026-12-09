import fs from 'node:fs'
import path from 'node:path'
import { test, expect } from './fixtures/base.js'

const HEADING = '步驟一　寫下今天的重點'

test.describe('D 開發模式（dev）', () => {
  test('D1 dev 頁頂端顯示黃色提示且不擋操作', async ({ app, page }) => {
    const srv = await app.start('dev', 'daily_note')
    await page.goto(srv.url)
    await expect(page.getByText(/開發模式：限制較平台寬鬆，上傳前請跑 npm run preview/)).toBeVisible()
    const f = page.frameLocator('iframe')
    await f.getByPlaceholder('今天完成了什麼？').fill('dev 模式下的筆記')
    await f.getByRole('button', { name: '儲存', exact: true }).click()
    await expect(f.getByText('已儲存')).toBeVisible()
  })

  test('D2 改 Page.tsx 標題，不重新整理畫面就更新', async ({ app, page }) => {
    const srv = await app.start('dev', 'daily_note')
    await page.goto(srv.url)
    const f = page.frameLocator('iframe')
    await expect(f.getByRole('heading', { name: HEADING })).toBeVisible()
    // 未儲存的輸入：整頁重載會清空，熱更新（保留元件狀態）則還在
    const box = f.getByPlaceholder('今天完成了什麼？')
    await box.fill('熱更新前輸入、尚未儲存')
    const file = path.join(app.dir, 'daily_note/frontend/Page.tsx')
    fs.writeFileSync(file, fs.readFileSync(file, 'utf8').replace('寫下今天的重點', '記下今天的重點'))
    await expect(f.getByRole('heading', { name: '步驟一　記下今天的重點' })).toBeVisible({ timeout: 20_000 })
    await expect(box).toHaveValue('熱更新前輸入、尚未儲存')
  })

  test('D3 dev 下 Page.tsx 語法錯誤，畫面有提示', async ({ app, page }) => {
    const srv = await app.start('dev', 'daily_note')
    await page.goto(srv.url)
    const f = page.frameLocator('iframe')
    await expect(f.getByRole('heading', { name: HEADING })).toBeVisible()
    const file = path.join(app.dir, 'daily_note/frontend/Page.tsx')
    fs.writeFileSync(file, 'export default function Page( { return <div>\n')
    // 重新整理可能搶在 vite 偵測到改檔之前，重試到畫面真的吃到語法錯誤
    await expect(async () => {
      await page.reload()
      await expect(f.getByRole('heading', { name: HEADING })).toHaveCount(0, { timeout: 2_000 })
    }).toPass({ timeout: 30_000 })
    await expect(page.getByText(/畫面空白時，請看終端機的錯誤訊息/)).toBeVisible()
  })
})
