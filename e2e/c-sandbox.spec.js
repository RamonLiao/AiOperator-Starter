import { test, expect } from './fixtures/base.js'

// C 區：必須在項目 iframe 內執行程式碼，才能驗證沙箱隔離
test.describe('C 沙箱隔離', () => {
  let frame
  test.beforeEach(async ({ app, page }) => {
    const srv = await app.start('preview', 'daily_note')
    await page.goto(srv.url)
    await expect(page.frameLocator('iframe').getByPlaceholder('今天完成了什麼？')).toBeVisible()
    frame = page.frames().find((f) => f.url().includes('/vendor-pages/'))
    expect(frame).toBeTruthy()
  })

  const attempt = `(url) => fetch(url).then((r) => ({ ok: true, status: r.status }), (e) => ({ ok: false, err: String(e) }))`

  test('C1 iframe 內 fetch /v1/runs 失敗', async () => {
    // e2e-allow: 沙箱隔離測試必須在 iframe 內執行程式碼
    const r = await frame.evaluate(`(${attempt})('/v1/runs')`)
    expect(r.ok).toBe(false)
  })

  test('C2 iframe 內 fetch 外部網址失敗', async () => {
    // e2e-allow: 沙箱隔離測試必須在 iframe 內執行程式碼
    const r = await frame.evaluate(`(${attempt})('https://example.com')`)
    expect(r.ok).toBe(false)
  })

  test('C3 iframe 內讀 parent.document 與 document.cookie 都丟例外', async () => {
    // e2e-allow: 沙箱隔離測試必須在 iframe 內執行程式碼
    const r = await frame.evaluate(() => {
      const t = (fn) => { try { fn(); return 'no-throw' } catch (e) { return 'throw' } }
      return { parent: t(() => parent.document.title), cookie: t(() => document.cookie) }
    })
    expect(r).toEqual({ parent: 'throw', cookie: 'throw' })
  })

  test('C4 iframe 內 fetch 別的項目的路徑失敗或 4xx', async () => {
    // e2e-allow: 沙箱隔離測試必須在 iframe 內執行程式碼
    const r = await frame.evaluate(`(${attempt})('/v1/vendor/other_item/x')`)
    expect(r.ok === false || (r.status >= 400 && r.status < 500)).toBe(true)
  })
})
