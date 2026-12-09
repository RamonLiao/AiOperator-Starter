import http from 'node:http'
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

  // no-cors：沒有 CSP 擋時請求會成功（opaque 回應，ok:true）；有 connect-src 'none' 才會 reject。
  // 預設 cors 的 fetch 在沙箱（null origin）本來就會因缺 CORS 標頭 reject，拿掉 CSP 也照綠，驗不出 connect-src。
  const attempt = `(url) => fetch(url, { mode: 'no-cors' }).then((r) => ({ ok: true, status: r.status }), (e) => ({ ok: false, err: String(e) }))`

  test('C1 iframe 內 fetch /v1/runs 失敗', async () => {
    // e2e-allow: 沙箱隔離測試必須在 iframe 內執行程式碼
    const r = await frame.evaluate(`(${attempt})('/v1/runs')`)
    expect(r.ok).toBe(false)
  })

  test('C2 iframe 內 fetch 外部網址失敗', async () => {
    // 外部網址用本機另開的一個埠（不同 origin，沒有 CSP 擋就一定連得到；不依賴對外網路，否則斷網時拿掉 CSP 也會「失敗」而照綠）
    const ext = http.createServer((q, r) => { r.end('ok') })
    await new Promise((res) => ext.listen(0, '127.0.0.1', res))
    try {
      // e2e-allow: 沙箱隔離測試必須在 iframe 內執行程式碼
      const r = await frame.evaluate(`(${attempt})('http://127.0.0.1:${ext.address().port}/')`)
      expect(r.ok).toBe(false)
    } finally {
      await new Promise((res) => ext.close(res))
    }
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
