import fs from 'node:fs'
import path from 'node:path'
import { test, expect, zipNames } from './fixtures/base.js'

const ITEM = 'drive_folders'
const NEED_GOOGLE = '請先連結 Google'
const zips = (dir) => fs.readdirSync(dir).filter((n) => n.endsWith('.zip'))
const writeLocal = (app, item, obj) => fs.writeFileSync(path.join(app.dir, item, 'aiop.local.json'), JSON.stringify(obj))
const count = (s, sub) => s.split(sub).length - 1

test.describe('J Google 連線範例 drive_folders', () => {
  test.describe('沒有 aiop.local.json 的頁面', () => {
    let srv
    test.beforeEach(async ({ app, page }) => {
      srv = await app.start('preview', ITEM)
      await page.goto(srv.url)
    })

    test('J1 沒有連線設定：頁面結構完整，步驟二顯示請先連結 Google', async ({ page }) => {
      const f = page.frameLocator('iframe')
      await expect(page.getByRole('heading', { name: ITEM })).toBeVisible()
      await expect(f.getByText('步驟一　建立資料夾')).toBeVisible()
      await expect(f.getByLabel('資料夾名稱')).toBeVisible()
      await expect(f.getByRole('button', { name: '建立資料夾' })).toBeVisible()
      await expect(f.getByText('步驟二　已建立的資料夾')).toBeVisible()
      await expect(f.getByRole('button', { name: '重新載入' })).toBeVisible()
      await expect(f.getByText(NEED_GOOGLE)).toBeVisible()
    })

    test('J2 沒連結時按建立資料夾、重新載入：顯示請先連結 Google，終端機只印一次提示', async ({ page }) => {
      const f = page.frameLocator('iframe')
      await f.getByLabel('資料夾名稱').fill('測試資料夾')
      await expect(f.getByText(NEED_GOOGLE)).toHaveCount(1) // 按之前只有步驟二那一處
      await f.getByRole('button', { name: '建立資料夾' }).click()
      await expect(f.getByText(NEED_GOOGLE)).toHaveCount(2) // 步驟一按鈕下方多出一處
      await f.getByRole('button', { name: '重新載入' }).click()
      await expect(f.getByText(NEED_GOOGLE).first()).toBeVisible()
      await expect.poll(() => count(srv.logs(), '提示:')).toBe(1)
      expect(srv.logs()).toContain('aiop.local.json 沒有 conn.google')
    })

    test('J3 資料夾名稱空白或只有空白：建立資料夾按鈕停用', async ({ page }) => {
      const f = page.frameLocator('iframe')
      const create = f.getByRole('button', { name: '建立資料夾' })
      const name = f.getByLabel('資料夾名稱')
      await expect(name).toBeVisible()
      await expect(create).toBeDisabled()
      await name.fill('   ')
      await expect(create).toBeDisabled()
      await name.fill('有字了')
      await expect(create).toBeEnabled() // 正向對照：不是因為頁面沒載入才停用
    })

    test('J4 鎖定狀態開：建立資料夾與重新載入停用，切回後可按且文字還在', async ({ page }) => {
      const f = page.frameLocator('iframe')
      const create = f.getByRole('button', { name: '建立資料夾' })
      const reload = f.getByRole('button', { name: '重新載入' })
      const name = f.getByLabel('資料夾名稱')
      await name.fill('鎖定測試')
      await expect(create).toBeEnabled()
      await expect(reload).toBeEnabled()
      await page.getByRole('button', { name: '鎖定狀態：關' }).click()
      await expect(page.getByRole('button', { name: '鎖定狀態：開' })).toBeVisible()
      await expect(create).toBeDisabled()
      await expect(reload).toBeDisabled()
      await page.getByRole('button', { name: '鎖定狀態：開' }).click()
      await expect(create).toBeEnabled()
      await expect(name).toHaveValue('鎖定測試')
    })
  })

  async function expectRejected(app, item, conf, mustContain, mustNotContain) {
    writeLocal(app, item, conf)
    const r = await app.run(['preview', '--', item], { timeout: 90_000 })
    expect(r.code, r.out).toBe(1)
    for (const s of mustContain) expect(r.out).toContain(s)
    for (const s of mustNotContain) expect(r.out).not.toContain(s)
    expect(r.out).not.toContain('已啟動')
    return r
  }

  test('J5 conn 不是物件：啟動前 exit 1，不回顯值', async ({ app }) => {
    await expectRejected(app, ITEM, { conn: 'tok-should-not-echo-1' }, ['aiop.local.json 的 conn 必須是'], ['tok-should-not-echo-1'])
  })

  test('J6 conn.google 值含空白或為空字串：啟動前 exit 1，不回顯值', async ({ app }) => {
    await expectRejected(app, ITEM, { conn: { google: 'tok should-not-echo-2' } }, ['conn.google 必須是', '可見 ASCII'], ['should-not-echo-2'])
    await expectRejected(app, ITEM, { conn: { google: '' } }, ['conn.google 必須是', '可見 ASCII'], [])
  })

  test('J7 conn 有不認得的鍵：啟動前 exit 1，指出 slack，不回顯 token', async ({ app }) => {
    await expectRejected(app, ITEM, { conn: { google: 'tok-ok-3', slack: 'x' } }, ['conn 有不認得的鍵', 'slack'], ['tok-ok-3'])
  })

  test('J8 aiop.local.json 有 token 時 pack：exit 0、除示範值提醒外無警告，zip 不含 aiop.local.json、輸出不含 token', async ({ app }) => {
    writeLocal(app, ITEM, { conn: { google: 'tok-not-in-zip-4' } })
    const r = await app.run(['pack', '--', ITEM])
    expect(r.code, r.out).toBe(0)
    expect(zips(app.dir), r.out).toEqual([`${ITEM}-1.0.0.zip`])
    expect(r.out.split(/(?=警告:)/).filter((s) => s.startsWith('警告:') && !s.includes('還是示範項目')), r.out).toEqual([])
    expect(r.out).not.toContain('tok-not-in-zip-4')
    const names = zipNames(path.join(app.dir, `${ITEM}-1.0.0.zip`))
    expect(names).toContain('manifest.yaml')
    expect(names.filter((n) => n.endsWith('aiop.local.json'))).toEqual([])
  })

  test('J9 其他項目（daily_note）帶 conn.google 照常使用：已儲存，終端機沒有提示、不含 token', async ({ app, page }) => {
    writeLocal(app, 'daily_note', { conn: { google: 'tok-daily-5' } })
    const srv = await app.start('preview', 'daily_note')
    await page.goto(srv.url)
    const f = page.frameLocator('iframe')
    await f.getByPlaceholder('今天完成了什麼？').fill('J9 筆記')
    await f.getByRole('button', { name: '儲存', exact: true }).click()
    await expect(f.getByText('已儲存')).toBeVisible()
    expect(srv.logs()).toContain('http://localhost:5170/') // 正向：日誌確實有內容
    expect(srv.logs()).not.toContain('提示:')
    expect(srv.logs()).not.toContain('tok-daily-5')
  })
})
