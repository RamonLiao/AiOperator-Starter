// 平台能力示範（platform_demo）端對端測試。測案：e2e/scenarios/platform-demo.md（一列一個 test，標題以編號開頭）。
//
// 怎麼跑：在 Starter 根目錄執行（`platform_demo` 含 LINE 的完整版，15 種能力）：
//   npm install → npm run e2e -- e2e/m-platform-demo.spec.js
// 本機預覽，不填任何金鑰、不連真的 Google；固定埠 5170–5172、單一 worker。
// 不看應用程式碼；找元素只用畫面上的角色與文字。畫面與測案不符時是產品問題，測試保留正確斷言（會紅）。
import fs from 'node:fs'
import path from 'node:path'
import { test, expect, START_BALANCE } from './fixtures/base.js'
import { sha256, writeRandomFile, tmpDir, startThrottleProxy } from './fixtures/upload.js'

const ITEM = 'platform_demo'
const APP_URL = 'http://localhost:5170/'
const MIB = 1024 * 1024
const CAP_RE = /\/v1\/vendor\/platform_demo\/(fetch|llm|ocr|places|search)$/

// ---- 共用操作（全部走使用者看得到的畫面）----
const fr = (page) => page.frameLocator('iframe')
const tab = (F, name) => F.getByRole('tab', { name, exact: true })
const panel = (F, name) => F.getByRole('tabpanel', { name })
const balance = (page) => page.getByText(/可用餘額 US\$[\d.]+/)

async function openApp(page, url = APP_URL) {
  await page.goto(url)
  const F = fr(page)
  await expect(tab(F, '資料存放')).toHaveAttribute('aria-selected', 'true')
  return F
}
async function gotoTab(F, name) {
  await tab(F, name).click()
  await expect(tab(F, name)).toHaveAttribute('aria-selected', 'true')
  return panel(F, name)
}

// 記錄五種平台能力的送出請求（method=POST）
function trackCap(page) {
  const reqs = []
  page.on('request', (r) => {
    if (r.method() === 'POST' && CAP_RE.test(new URL(r.url()).pathname)) reqs.push(r)
  })
  return reqs
}

// ---- 測試資料（測試自己產生）----
// 瀏覽器產生 JPEG：w×h，左半紅右半藍；noise=true 時鋪隨機雜訊讓檔案變大
async function makeJpegB64(page, w, h, { noise = false, quality = 0.92 } = {}) {
  // e2e-allow: 測試圖片必須由瀏覽器的 canvas 產生（node 端沒有圖片編碼器），不碰應用內部狀態
  return page.evaluate(
    async ({ w, h, noise, quality }) => {
      const c = document.createElement('canvas')
      c.width = w
      c.height = h
      const x = c.getContext('2d')
      x.fillStyle = 'red'
      x.fillRect(0, 0, w / 2, h)
      x.fillStyle = 'blue'
      x.fillRect(w / 2, 0, w / 2, h)
      if (noise) {
        const row = x.createImageData(w, 1)
        for (let y = 0; y < h; y++) {
          for (let o = 0; o < row.data.length; o += 65536) crypto.getRandomValues(row.data.subarray(o, Math.min(o + 65536, row.data.length)))
          for (let i = 3; i < row.data.length; i += 4) row.data[i] = 255
          x.putImageData(row, 0, y)
        }
      }
      const b = await new Promise((r) => c.toBlob(r, 'image/jpeg', quality))
      const u8 = new Uint8Array(await b.arrayBuffer())
      let s = ''
      for (let i = 0; i < u8.length; i += 0x8000) s += String.fromCharCode(...u8.subarray(i, i + 0x8000))
      return btoa(s)
    },
    { w, h, noise, quality },
  )
}

// 在 JPEG 的 SOI 後插入只含「方向」的 EXIF（APP1）
function withExifOrientation(jpeg, orientation) {
  const tiff = Buffer.alloc(8 + 2 + 12 + 4)
  tiff.write('II', 0, 'latin1')
  tiff.writeUInt16LE(42, 2)
  tiff.writeUInt32LE(8, 4)
  tiff.writeUInt16LE(1, 8)
  tiff.writeUInt16LE(0x0112, 10)
  tiff.writeUInt16LE(3, 12)
  tiff.writeUInt32LE(1, 14)
  tiff.writeUInt16LE(orientation, 18)
  const payload = Buffer.concat([Buffer.from('Exif\0\0', 'latin1'), tiff])
  const seg = Buffer.alloc(4)
  seg.writeUInt16BE(0xffe1, 0)
  seg.writeUInt16BE(payload.length + 2, 2)
  return Buffer.concat([jpeg.subarray(0, 2), seg, payload, jpeg.subarray(2)])
}

// 解 JPEG：回傳 { width, height, orientation }（orientation 沒有 EXIF 時為 1）
function jpegInfo(buf) {
  expect(buf[0] === 0xff && buf[1] === 0xd8, '送出的圖片應為 JPEG').toBe(true)
  let i = 2
  let orientation = 1
  while (i < buf.length) {
    expect(buf[i]).toBe(0xff)
    const m = buf[i + 1]
    const len = buf.readUInt16BE(i + 2)
    if (m === 0xe1 && buf.toString('latin1', i + 4, i + 8) === 'Exif') {
      const t = i + 10
      const le = buf.toString('latin1', t, t + 2) === 'II'
      const r16 = (o) => (le ? buf.readUInt16LE(o) : buf.readUInt16BE(o))
      const r32 = (o) => (le ? buf.readUInt32LE(o) : buf.readUInt32BE(o))
      const ifd = t + r32(t + 4)
      for (let k = 0; k < r16(ifd); k++) if (r16(ifd + 2 + k * 12) === 0x0112) orientation = r16(ifd + 2 + k * 12 + 8)
    }
    if (m >= 0xc0 && m <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(m)) return { height: buf.readUInt16BE(i + 5), width: buf.readUInt16BE(i + 7), orientation }
    i += 2 + len
  }
  throw new Error('找不到 JPEG 尺寸')
}

// ---- 五種平台能力的操作（輸入 → 按鈕 → 確認框）----
const CAPS = {
  fetch: {
    button: '抓取網頁（會收項目費）',
    fill: (p) => p.getByRole('textbox', { name: '網址（以 http:// 或 https:// 開頭）' }).fill('https://example.com/'),
    confirm: /只收項目費 US\$0\.01/,
  },
  llm: {
    button: '送出給模型（會扣點）',
    fill: (p) => p.getByRole('textbox', { name: '要問的內容' }).fill('你好'),
    confirm: /這次會扣點數/,
  },
  ocr: {
    button: '辨識文字（會扣點）',
    fill: async (p, ctx) => {
      const b64 = await makeJpegB64(ctx.page, 120, 60)
      await p.locator('input[type=file]').setInputFiles({ name: 'small.jpg', mimeType: 'image/jpeg', buffer: Buffer.from(b64, 'base64') })
      await expect(p.getByText('圖片已準備好。')).toBeVisible()
    },
    confirm: /這次會扣點數/,
  },
  places: {
    button: '搜尋地點（會扣點）',
    fill: async (p) => {
      await p.getByRole('textbox', { name: '要找的地點（例如咖啡店）' }).fill('咖啡店')
      await p.getByRole('textbox', { name: /^地區/ }).fill('台北市大安區')
    },
    confirm: /這次會扣點數/,
  },
  search: {
    button: '搜尋（會扣點）',
    fill: (p) => p.getByRole('textbox', { name: '搜尋關鍵字' }).fill('咖啡'),
    confirm: /這次會扣點數/,
  },
}

let tmp
test.beforeEach(async () => {
  tmp = tmpDir()
})
test.afterEach(async () => {
  fs.rmSync(tmp, { recursive: true, force: true })
})

test.describe('M 平台能力示範（platform_demo 完整版）', () => {
  test.describe('M1 資料存放', () => {
    test.beforeEach(async ({ app }) => {
      await app.start('preview', ITEM)
    })
    const personal = (F) => F.getByRole('textbox', { name: '輸入想記住的設定，例如偏好或備忘' })
    const saveSetting = (F) => F.getByRole('button', { name: '儲存設定' })

    test('M1-1 個人設定含 <b>、引號、表情符號、=1+1：儲存後顯示「已儲存。」，重新整理原樣還在', async ({ page }) => {
      const F = await openApp(page)
      const text = '<b>粗體</b> "雙引號" \'單引號\' 😀 =1+1'
      await expect(personal(F)).toBeVisible()
      await personal(F).fill(text)
      await saveSetting(F).click()
      await expect(F.getByText('已儲存。')).toBeVisible()
      await page.reload()
      await expect(personal(F)).toHaveValue(text)
    })

    test('M1-2 個人設定清空後儲存：可存空白，重新整理後是空的', async ({ page }) => {
      const F = await openApp(page)
      await personal(F).fill('先存一些內容')
      await saveSetting(F).click()
      await expect(F.getByText('已儲存。')).toBeVisible()
      await page.reload()
      await expect(personal(F)).toHaveValue('先存一些內容')
      await personal(F).fill('')
      await expect(saveSetting(F)).toBeEnabled()
      await saveSetting(F).click()
      await expect(F.getByText('已儲存。')).toBeVisible()
      await page.reload()
      await expect(F.getByRole('heading', { name: '公司公告（全公司看到同一份）' })).toBeVisible()
      await expect(personal(F)).toHaveValue('')
      await expect(F.getByText('0 / 500 字')).toBeVisible()
    })

    test('M1-3 個人設定超過 500 字：儲存鈕停用並說明太長；刪到 500 字可儲存', async ({ page }) => {
      const F = await openApp(page)
      await personal(F).fill('字'.repeat(501))
      await expect(F.getByText('501 / 500 字，太長了，請縮短後再儲存')).toBeVisible()
      await expect(saveSetting(F)).toBeDisabled()
      await personal(F).fill('字'.repeat(500))
      await expect(F.getByText('500 / 500 字')).toBeVisible()
      await expect(saveSetting(F)).toBeEnabled()
      await saveSetting(F).click()
      await expect(F.getByText('已儲存。')).toBeVisible()
    })

    test('M1-4 刪除設定：Esc 關閉、焦點回到「刪除設定」、資料還在；再按並確認後刪除，重新整理為空', async ({ page }) => {
      const F = await openApp(page)
      await personal(F).fill('要刪的設定')
      await saveSetting(F).click()
      await expect(F.getByText('已儲存。')).toBeVisible()
      await page.reload()
      await expect(personal(F)).toHaveValue('要刪的設定')
      await F.getByRole('button', { name: '刪除設定' }).click()
      await expect(F.getByText('會刪除你的個人設定，刪除後無法復原。')).toBeVisible()
      await page.keyboard.press('Escape')
      await expect(F.getByText('會刪除你的個人設定，刪除後無法復原。')).toHaveCount(0)
      await expect(F.getByRole('button', { name: '刪除設定' })).toBeFocused()
      await expect(personal(F)).toHaveValue('要刪的設定')
      await page.reload()
      await expect(personal(F)).toHaveValue('要刪的設定')
      await F.getByRole('button', { name: '刪除設定' }).click()
      await F.getByRole('button', { name: '確認送出' }).click()
      await expect(F.getByRole('button', { name: '確認送出' })).toHaveCount(0)
      await expect(personal(F)).toHaveValue('')
      await page.reload()
      await expect(F.getByRole('heading', { name: '公司公告（全公司看到同一份）' })).toBeVisible()
      await expect(personal(F)).toHaveValue('')
    })

    test('M1-5 非管理員看公司公告：只有文字與唯讀說明，沒有輸入框與儲存鈕', async ({ page }) => {
      const F = await openApp(page)
      await expect(F.getByText('目前沒有公告。')).toBeVisible()
      await expect(F.getByText('只有公司管理員可以修改公告')).toBeVisible()
      await expect(F.getByRole('button', { name: '儲存公告' })).toHaveCount(0)
      await expect(panel(F, '資料存放').getByRole('textbox')).toHaveCount(1) // 只剩個人設定那一個
      await expect(F.getByRole('textbox', { name: /公告/ })).toHaveCount(0)
    })

    test('M1-7 個人設定儲存回應很慢：完成前文字框與「刪除設定」都停用；完成後顯示「已儲存。」、可再編輯，焦點回到儲存鈕', async ({ page }) => {
      let release
      const gate = new Promise((r) => (release = r))
      // e2e-allow: 只讓儲存的回應變慢（放行後原樣交還），不改內容
      await page.route(/\/v1\/vendor\/platform_demo\/setting$/, async (route) => {
        if (route.request().method() === 'GET') return route.continue()
        const resp = await route.fetch()
        await gate
        await route.fulfill({ response: resp })
      })
      const F = await openApp(page)
      await personal(F).fill('慢慢存的內容')
      await saveSetting(F).click()
      await expect(F.getByRole('status').filter({ hasText: '處理中' })).toBeVisible()
      await expect(personal(F)).toBeDisabled()
      await expect(F.getByRole('button', { name: '刪除設定' })).toBeDisabled()
      await expect(F.getByText('已儲存。')).toHaveCount(0)
      release()
      await expect(F.getByText('已儲存。')).toBeVisible()
      await expect(personal(F)).toBeEnabled()
      await expect(F.getByRole('button', { name: '刪除設定' })).toBeEnabled()
      await expect(saveSetting(F)).toBeFocused()
      await personal(F).fill('慢慢存的內容，再補一句')
      await expect(personal(F)).toHaveValue('慢慢存的內容，再補一句')
    })
  })

  // 兩個管理員：身分照 README 的 aiop.local.json 寫在測試用副本（預覽啟動前），測完清掉
  test('M1-6 兩個管理員畫面：乙先存、甲後存 → 甲看到「已被別人更新」且輸入還在；載入最新內容看到乙的，再存成功', async ({ app, browser }) => {
    const localJson = path.join(app.dir, ITEM, 'aiop.local.json')
    fs.writeFileSync(localJson, JSON.stringify({ companyAdmin: true }))
    const ctxs = []
    try {
      await app.start('preview', ITEM)
      const open = async () => {
        const c = await browser.newContext()
        ctxs.push(c)
        // 自己開的 context 不會經過 base.js 的 page fixture，E2E_OVERLAY_MUTATION=1 時要自己鋪同樣的透明遮罩
        if (process.env.E2E_OVERLAY_MUTATION === '1') {
          await c.addInitScript(() => {
            const add = () => {
              const d = document.createElement('div')
              d.style.cssText = 'position:fixed;inset:0;z-index:2147483647;background:transparent'
              document.documentElement.appendChild(d)
            }
            if (document.documentElement) add()
            else new MutationObserver((_, ob) => document.documentElement && (ob.disconnect(), add())).observe(document, { childList: true })
          })
        }
        const p = await c.newPage()
        const F = await openApp(p)
        return F
      }
      const A = await open() // 甲
      const B = await open() // 乙
      const boxA = A.getByRole('textbox', { name: '你是公司管理員，可以修改公告' })
      const boxB = B.getByRole('textbox', { name: '你是公司管理員，可以修改公告' })
      await boxA.fill('甲想存的公告')
      await boxB.fill('乙存的公告')
      await B.getByRole('button', { name: '儲存公告' }).click()
      await expect(B.getByText('已儲存。')).toBeVisible()
      await A.getByRole('button', { name: '儲存公告' }).click()
      await expect(A.getByRole('alert').filter({ hasText: '已被別人更新' })).toBeVisible()
      await expect(boxA).toHaveValue('甲想存的公告')
      await A.getByRole('button', { name: '載入最新內容' }).click()
      await expect(A.getByText('乙存的公告')).toBeVisible()
      await expect(boxA).toHaveValue('甲想存的公告')
      await A.getByRole('button', { name: '儲存公告' }).click()
      await expect(A.getByText('已儲存。')).toBeVisible()
      await expect(A.getByRole('alert').filter({ hasText: '已被別人更新' })).toHaveCount(0)
    } finally {
      for (const c of ctxs) await c.close()
      fs.rmSync(localJson, { force: true })
    }
    expect(fs.existsSync(localJson)).toBe(false)
  })

  test.describe('M2 平台能力（扣點）', () => {
    test.beforeEach(async ({ app }) => {
      await app.start('preview', ITEM)
    })
    const caps = Object.keys(CAPS)

    test('M2-1 五種能力各按一次送出：先出現確認框並寫明扣點；確認前沒有請求、餘額不變', async ({ page }) => {
      const reqs = trackCap(page)
      const F = await openApp(page)
      const P = await gotoTab(F, '平台能力')
      for (const k of caps) {
        const c = CAPS[k]
        await c.fill(P, { page })
        await P.getByRole('button', { name: c.button }).click()
        await expect(P.getByRole('button', { name: '確認送出' })).toBeVisible()
        await expect(P.getByText(c.confirm)).toBeVisible()
        expect(reqs, `${k} 確認前不該有請求`).toHaveLength(0)
        await expect(page.getByText(START_BALANCE)).toBeVisible()
        await P.getByRole('button', { name: '取消' }).click()
        await expect(P.getByRole('button', { name: '確認送出' })).toHaveCount(0)
      }
    })

    test('M2-2 五種能力的確認框按「取消」：確認框關閉、沒有請求、餘額不變', async ({ page }) => {
      const reqs = trackCap(page)
      const F = await openApp(page)
      const P = await gotoTab(F, '平台能力')
      for (const k of caps) {
        const c = CAPS[k]
        await c.fill(P, { page })
        await P.getByRole('button', { name: c.button }).click()
        await P.getByRole('button', { name: '取消' }).click()
        await expect(P.getByRole('button', { name: '確認送出' })).toHaveCount(0)
        await expect(P.getByRole('button', { name: '取消' })).toHaveCount(0)
        await expect(P.getByRole('alert')).toHaveCount(0)
        expect(reqs, `${k} 取消後不該有請求`).toHaveLength(0)
        await expect(page.getByText(START_BALANCE)).toBeVisible()
      }
    })

    test('M2-3 網頁搜尋確認送出時連點兩次：只送一個請求、只扣一次，出現 5 筆模擬結果', async ({ page }) => {
      const reqs = trackCap(page)
      const F = await openApp(page)
      const P = await gotoTab(F, '平台能力')
      await CAPS.search.fill(P)
      await P.getByRole('button', { name: CAPS.search.button }).click()
      await P.getByRole('button', { name: '確認送出' }).click({ clickCount: 2 })
      await expect(P.getByRole('link', { name: /^模擬搜尋結果/ })).toHaveCount(5)
      await expect(page.getByText('可用餘額 US$9.985')).toBeVisible()
      expect(reqs).toHaveLength(1)
    })

    test('M2-4 網頁搜尋回應很慢時切到別的分頁再切回：仍顯示處理中；回來後只有一次結果、只扣一次', async ({ page }) => {
      const reqs = trackCap(page)
      let release
      const gate = new Promise((r) => (release = r))
      // e2e-allow: 只讓搜尋回應變慢（放行後原樣交還），不改內容
      await page.route(CAP_RE, async (route) => {
        const resp = await route.fetch()
        await gate
        await route.fulfill({ response: resp })
      })
      const F = await openApp(page)
      const P = await gotoTab(F, '平台能力')
      await CAPS.search.fill(P)
      await P.getByRole('button', { name: CAPS.search.button }).click()
      await P.getByRole('button', { name: '確認送出' }).click()
      await expect(P.getByRole('status').filter({ hasText: '搜尋中…' })).toBeVisible()
      await gotoTab(F, '外部服務')
      const P2 = await gotoTab(F, '平台能力')
      await expect(P2.getByRole('status').filter({ hasText: '搜尋中…' })).toBeVisible()
      await expect(P2.getByRole('link', { name: /^模擬搜尋結果/ })).toHaveCount(0)
      release()
      await expect(P2.getByRole('link', { name: /^模擬搜尋結果/ })).toHaveCount(5)
      await expect(P2.getByRole('status').filter({ hasText: '搜尋中…' })).toHaveCount(0)
      await expect(page.getByText('可用餘額 US$9.985')).toBeVisible()
      expect(reqs).toHaveLength(1)
    })

    test('M2-5 文字生成（沒設金鑰）確認送出：說明暫時無法使用、這次不會扣點；餘額不變', async ({ page }) => {
      const F = await openApp(page)
      const P = await gotoTab(F, '平台能力')
      await CAPS.llm.fill(P)
      await P.getByRole('button', { name: CAPS.llm.button }).click()
      await P.getByRole('button', { name: '確認送出' }).click()
      await expect(P.getByRole('alert').filter({ hasText: '暫時無法使用' })).toContainText('這次不會扣點')
      await expect(page.getByText(START_BALANCE)).toBeVisible()
    })

    test('M2-6 網頁抓取輸入 http://127.0.0.1/ 並確認：說明這個網址不能抓取、不會扣點；餘額不變', async ({ page }) => {
      const F = await openApp(page)
      const P = await gotoTab(F, '平台能力')
      await P.getByRole('textbox', { name: '網址（以 http:// 或 https:// 開頭）' }).fill('http://127.0.0.1/')
      await P.getByRole('button', { name: CAPS.fetch.button }).click()
      await P.getByRole('button', { name: '確認送出' }).click()
      await expect(P.getByRole('alert').filter({ hasText: '這個網址不能抓取' })).toContainText('這次不會扣點')
      await expect(page.getByText(START_BALANCE)).toBeVisible()
    })

    test('M2-7 接 M2-6，改輸入另一個網址：舊錯誤訊息立刻消失', async ({ page }) => {
      const F = await openApp(page)
      const P = await gotoTab(F, '平台能力')
      const url = P.getByRole('textbox', { name: '網址（以 http:// 或 https:// 開頭）' })
      await url.fill('http://127.0.0.1/')
      await P.getByRole('button', { name: CAPS.fetch.button }).click()
      await P.getByRole('button', { name: '確認送出' }).click()
      await expect(P.getByRole('alert').filter({ hasText: '這個網址不能抓取' })).toBeVisible()
      await url.fill('https://example.com/')
      await expect(P.getByText('這個網址不能抓取')).toHaveCount(0, { timeout: 1000 })
      await expect(P.getByRole('alert')).toHaveCount(0)
    })

    test('M2-8 網頁抓取輸入 example.com、地點的地區只填 1 個字：按鈕停用並說明原因', async ({ page }) => {
      const F = await openApp(page)
      const P = await gotoTab(F, '平台能力')
      await P.getByRole('textbox', { name: '網址（以 http:// 或 https:// 開頭）' }).fill('example.com')
      await expect(P.getByText('網址要以 http:// 或 https:// 開頭')).toBeVisible()
      await expect(P.getByRole('button', { name: CAPS.fetch.button })).toBeDisabled()
      await P.getByRole('textbox', { name: '要找的地點（例如咖啡店）' }).fill('咖啡店')
      await P.getByRole('textbox', { name: /^地區/ }).fill('台')
      await expect(P.getByText('地區至少要 2 個字')).toBeVisible()
      await expect(P.getByRole('button', { name: CAPS.places.button })).toBeDisabled()
    })

    test('M2-9 圖片辨識選 3 MB 以上的照片並確認：送出的請求小於 256 KB、沒有 413，出現模擬辨識結果', async ({ page }) => {
      const reqs = trackCap(page)
      const statuses = []
      page.on('response', (r) => CAP_RE.test(new URL(r.url()).pathname) && statuses.push(r.status()))
      const F = await openApp(page)
      const P = await gotoTab(F, '平台能力')
      const big = Buffer.from(await makeJpegB64(page, 2800, 2000, { noise: true, quality: 0.95 }), 'base64')
      expect(big.length, '測試照片要大於 3 MB').toBeGreaterThan(3 * MIB)
      await P.locator('input[type=file]').setInputFiles({ name: 'big.jpg', mimeType: 'image/jpeg', buffer: big })
      await expect(P.getByText('圖片已準備好。')).toBeVisible()
      await P.getByRole('button', { name: CAPS.ocr.button }).click()
      await P.getByRole('button', { name: '確認送出' }).click()
      await expect(P.getByText(/本機模擬 OCR 結果/)).toBeVisible()
      expect(reqs).toHaveLength(1)
      expect(reqs[0].postDataBuffer().length).toBeLessThan(256 * 1024)
      expect(statuses).toEqual([200])
      expect(statuses).not.toContain(413)
    })

    test('M2-10 圖片辨識選直拍照片（EXIF 方向 6）：送出的圖片是直的', async ({ page }) => {
      const reqs = trackCap(page)
      const F = await openApp(page)
      const P = await gotoTab(F, '平台能力')
      const raw = Buffer.from(await makeJpegB64(page, 400, 200), 'base64') // 像素是橫的 400×200
      const exif = withExifOrientation(raw, 6) // 手機直拍：需順時針轉 90 度顯示，實際看到的是 200×400 直的
      expect(jpegInfo(exif)).toMatchObject({ width: 400, height: 200, orientation: 6 })
      await P.locator('input[type=file]').setInputFiles({ name: 'portrait.jpg', mimeType: 'image/jpeg', buffer: exif })
      await expect(P.getByText('圖片已準備好。')).toBeVisible()
      await P.getByRole('button', { name: CAPS.ocr.button }).click()
      await P.getByRole('button', { name: '確認送出' }).click()
      await expect(P.getByText(/本機模擬 OCR 結果/)).toBeVisible()
      expect(reqs).toHaveLength(1)
      const body = JSON.parse(reqs[0].postData())
      const sent = jpegInfo(Buffer.from(body.b64, 'base64'))
      const swap = sent.orientation >= 5 && sent.orientation <= 8
      const shown = swap ? { width: sent.height, height: sent.width } : { width: sent.width, height: sent.height }
      expect(shown.height, `送出的圖片看起來應是直的，實際 ${JSON.stringify(sent)}`).toBeGreaterThan(shown.width)
    })

    test('M2-11 圖片辨識選副檔名 .jpg 但內容不是圖片的檔：說明無法讀取，按鈕停用', async ({ page }) => {
      const F = await openApp(page)
      const P = await gotoTab(F, '平台能力')
      await P.locator('input[type=file]').setInputFiles({ name: 'fake.jpg', mimeType: 'image/jpeg', buffer: Buffer.from('這不是圖片') })
      await expect(P.getByRole('alert').filter({ hasText: '無法讀取這張圖片' })).toBeVisible()
      await expect(P.getByRole('button', { name: CAPS.ocr.button })).toBeDisabled()
    })

    test('M2-12 文字生成填好問題：說明寫「最多約 1000 token」；確認框預估 US$0.002；按取消不扣點', async ({ page }) => {
      const reqs = trackCap(page)
      const F = await openApp(page)
      const P = await gotoTab(F, '平台能力')
      await expect(P.getByText('最多約 1000 token')).toBeVisible()
      await CAPS.llm.fill(P)
      await P.getByRole('button', { name: CAPS.llm.button }).click()
      await expect(P.getByRole('button', { name: '確認送出' })).toBeVisible()
      await expect(P.getByText(/預估約 US\$0\.002/)).toBeVisible()
      await P.getByRole('button', { name: '取消' }).click()
      await expect(P.getByRole('button', { name: '確認送出' })).toHaveCount(0)
      expect(reqs).toHaveLength(0)
      await expect(page.getByText(START_BALANCE)).toBeVisible()
    })
  })

  test.describe('M3 檔案存放', () => {
    let proxy
    test.beforeEach(async ({ app }) => {
      await app.start('preview', ITEM)
    })
    test.afterEach(async () => {
      if (proxy) await proxy.close()
      proxy = null
    })
    const uploadBtn = (P) => P.getByRole('button', { name: '上傳', exact: true })
    const saveBtn = (P) => P.getByRole('button', { name: '保存', exact: true })
    const nameBox = (P) => P.getByRole('textbox', { name: '保存的檔名' })
    const fingerprint = (P) => P.getByRole('textbox', { name: '檔案指紋（SHA-256）' })
    const choose = (P, file) => P.locator('input[type=file]').setInputFiles(file)
    const mem = (name, content = 'hello') => ({ name, mimeType: 'application/octet-stream', buffer: Buffer.from(content) })
    async function openFiles(page, url = APP_URL) {
      const F = await openApp(page, url)
      const P = await gotoTab(F, '檔案存放')
      await expect(P.getByRole('heading', { name: '已保存的檔案' })).toBeVisible()
      await expect(P.getByText('載入中…')).toHaveCount(0)
      return { F, P }
    }
    async function uploadSmall(P, file) {
      await choose(P, file)
      await uploadBtn(P).click()
      await expect(fingerprint(P)).toBeVisible()
      await expect(saveBtn(P)).toBeEnabled()
    }

    test('M3-1 選檔 → 上傳 → 步驟二顯示檔名、大小、SHA-256 → 保存 → 重新整理仍在 → 刪除 → 確定刪除後消失', async ({ page }) => {
      const { F, P } = await openFiles(page)
      const buf = Buffer.from('M3-1 內容 hello 你好')
      await uploadSmall(P, mem('m31.txt', buf))
      await expect(P.getByRole('heading', { name: '步驟二 檔案資訊' })).toBeVisible()
      await expect(P.getByRole('definition').filter({ hasText: /^m31\.txt$/ })).toBeVisible()
      await expect(P.getByRole('definition').filter({ hasText: `${buf.length} 位元組` })).toBeVisible()
      await expect(fingerprint(P)).toHaveValue(sha256(buf))
      await saveBtn(P).click()
      await expect(P.getByText('已保存「m31.txt」')).toBeVisible()
      await page.reload()
      const P2 = await gotoTab(F, '檔案存放')
      await expect(P2.getByRole('button', { name: '刪除「m31.txt」' })).toBeVisible()
      await P2.getByRole('button', { name: '刪除「m31.txt」' }).click()
      await P2.getByRole('button', { name: '確定刪除「m31.txt」' }).click()
      await expect(P2.getByText('已刪除「m31.txt」')).toBeVisible()
      await expect(P2.getByRole('button', { name: '刪除「m31.txt」' })).toHaveCount(0)
      await expect(P2.getByText('還沒有保存的檔案')).toBeVisible()
    })

    test('M3-2 選空檔：說明檔案是空的，上傳鈕停用', async ({ page }) => {
      const { P } = await openFiles(page)
      await choose(P, mem('empty.txt', ''))
      await expect(P.getByRole('alert').filter({ hasText: '檔案是空的' })).toBeVisible()
      await expect(uploadBtn(P)).toBeDisabled()
    })

    test('M3-3 上傳途中切到別的分頁再切回：上傳繼續並完成，出現步驟二', async ({ page }) => {
      proxy = await startThrottleProxy({ rate: 600_000 })
      const { file } = writeRandomFile(tmp, 'slow.bin', 3 * MIB)
      const { F, P } = await openFiles(page, proxy.url)
      await choose(P, file)
      await uploadBtn(P).click()
      await expect(P.getByRole('progressbar', { name: '上傳進度' })).toBeVisible()
      await gotoTab(F, '外部服務')
      const P2 = await gotoTab(F, '檔案存放')
      await expect(P2.getByRole('progressbar', { name: '上傳進度' })).toBeVisible() // 切回來時還在上傳
      await expect(P2.getByRole('heading', { name: '步驟二 檔案資訊' })).toBeVisible({ timeout: 60_000 })
      await expect(P2.getByRole('definition').filter({ hasText: /^slow\.bin$/ })).toBeVisible()
      await expect(fingerprint(P2)).toBeVisible()
    })

    test('M3-4 上傳途中按「取消上傳」：說明已取消，且訊息與清單一致（已送達的檔案出現在清單並可刪除）', async ({ page }) => {
      // 讓上傳的回應變慢：檔案先到後端，回應被扣住；此時按取消，是「已送達但前端沒收到回應」的情況
      let release
      const gate = new Promise((r) => (release = r))
      // e2e-allow: 只讓上傳回應變慢（放行後原樣交還），不改內容
      await page.route('**/v1/vendor-files/platform_demo/upload', async (route) => {
        const resp = await route.fetch()
        await gate
        await route.fulfill({ response: resp }).catch(() => {})
      })
      const { P } = await openFiles(page)
      await choose(P, mem('arrived.txt', '已經送達的內容'))
      await uploadBtn(P).click()
      await expect(P.getByRole('button', { name: '取消上傳' })).toBeVisible()
      await P.getByRole('button', { name: '取消上傳' }).click()
      release()
      await expect(P.getByRole('progressbar')).toHaveCount(0)
      // 檔案確實已在後端：畫面與清單必須一致（說明會出現在「尚未保存的檔案」並可刪除）
      const row = P.getByRole('listitem').filter({ hasText: 'arrived.txt' })
      await expect(row, '檔案已送達，應出現在清單').toHaveCount(1)
      await expect(P.getByText(/已取消/)).toBeVisible()
      await expect(P.getByRole('alert').filter({ hasText: '已取消上傳' })).toContainText('清單')
      await expect(row.getByRole('button', { name: '刪除「arrived.txt」' })).toBeVisible()
    })

    test('M3-5 已保存檔案按「刪除」→ Esc：確認列關閉、焦點回到刪除鈕、檔案還在', async ({ page }) => {
      const { P } = await openFiles(page)
      await uploadSmall(P, mem('m35.txt'))
      await saveBtn(P).click()
      await expect(P.getByText('已保存「m35.txt」')).toBeVisible()
      await P.getByRole('button', { name: '刪除「m35.txt」' }).click()
      await expect(P.getByRole('button', { name: '確定刪除「m35.txt」' })).toBeVisible()
      await page.keyboard.press('Escape')
      await expect(P.getByRole('button', { name: '確定刪除「m35.txt」' })).toHaveCount(0)
      await expect(P.getByRole('button', { name: '刪除「m35.txt」' })).toBeFocused()
      await expect(P.getByRole('listitem').filter({ hasText: 'm35.txt' })).toHaveCount(1)
    })

    test('M3-6 步驟二把檔名清空、改成超過 255 字：各自說明原因，保存鈕停用', async ({ page }) => {
      const { P } = await openFiles(page)
      await uploadSmall(P, mem('m36.txt'))
      await nameBox(P).fill('')
      await expect(P.getByText('檔名不能留空')).toBeVisible()
      await expect(saveBtn(P)).toBeDisabled()
      await nameBox(P).fill('長'.repeat(256))
      await expect(P.getByText('檔名最多 255 個字，目前 256 個字')).toBeVisible()
      await expect(saveBtn(P)).toBeDisabled()
    })

    test('M3-7 已保存一個檔案後按最上方「重新整理清單」：檔案仍在清單、只有一列，沒有錯誤訊息', async ({ page }) => {
      const { P } = await openFiles(page)
      await uploadSmall(P, mem('m37.txt'))
      await saveBtn(P).click()
      await expect(P.getByText('已保存「m37.txt」')).toBeVisible()
      await P.getByRole('button', { name: '重新整理清單' }).click()
      await expect(P.getByRole('button', { name: '重新整理清單' })).toBeEnabled()
      await expect(P.getByRole('listitem').filter({ hasText: 'm37.txt' })).toHaveCount(1)
      await expect(P.getByRole('alert')).toHaveCount(0)
    })

    test('M3-8 未保存清單裡的檔案按保存且回應很慢：完成前「選擇檔案」與「上傳」停用；完成後恢復，檔案出現在已保存清單', async ({ page }) => {
      const { F, P } = await openFiles(page)
      await uploadSmall(P, mem('m38.txt'))
      await page.reload() // 不保存直接重整：檔案留在「尚未保存的檔案」
      const P2 = await gotoTab(F, '檔案存放')
      await expect(P2.getByRole('button', { name: '保存「m38.txt」' })).toBeVisible()
      await choose(P2, mem('m38-next.txt')) // 先選好另一個檔案，讓「上傳」平常是可按的
      await expect(uploadBtn(P2)).toBeEnabled()
      let release
      const gate = new Promise((r) => (release = r))
      // e2e-allow: 只讓保存的回應變慢（放行後原樣交還），不改內容
      await page.route(/\/v1\/vendor\/platform_demo\/files\/keep$/, async (route) => {
        const resp = await route.fetch()
        await gate
        await route.fulfill({ response: resp })
      })
      await P2.getByRole('button', { name: '保存「m38.txt」' }).click()
      await expect(P2.getByRole('button', { name: '選擇檔案' })).toBeDisabled()
      await expect(uploadBtn(P2)).toBeDisabled()
      release()
      await expect(P2.getByText('已保存「m38.txt」')).toBeVisible()
      await expect(P2.getByRole('button', { name: '選擇檔案' })).toBeEnabled()
      await expect(uploadBtn(P2)).toBeEnabled()
      await expect(P2.getByRole('listitem').filter({ hasText: 'm38.txt' }).getByRole('button', { name: '刪除「m38.txt」' })).toBeVisible()
    })

    test('M3-9 刪除已保存檔案時連線中斷（請求沒有送達）：畫面不說已刪除，自動重讀清單，檔案還在', async ({ page }) => {
      const { P } = await openFiles(page)
      await uploadSmall(P, mem('m39.txt'))
      await saveBtn(P).click()
      await expect(P.getByText('已保存「m39.txt」')).toBeVisible()
      let blocked = 0
      let listReads = 0
      page.on('request', (r) => r.method() === 'GET' && /\/files\/saved$/.test(new URL(r.url()).pathname) && listReads++)
      // e2e-allow: 中斷刪除請求的連線（請求不會送到後端），其餘請求照常
      await page.route(/\/v1\/vendor\/platform_demo\/files\/remove$/, (route) => {
        blocked++
        return route.abort('connectionreset')
      })
      await P.getByRole('button', { name: '刪除「m39.txt」' }).click()
      const before = listReads
      await P.getByRole('button', { name: '確定刪除「m39.txt」' }).click()
      await expect(P.getByRole('alert').filter({ hasText: '無法確定這次操作是否完成' })).toBeVisible()
      expect(blocked, '刪除請求被中斷一次').toBe(1)
      await expect.poll(() => listReads, { message: '中斷後應自動重讀清單' }).toBeGreaterThan(before)
      await expect(P.getByText('已刪除「m39.txt」')).toHaveCount(0)
      await expect(P.getByRole('listitem').filter({ hasText: 'm39.txt' })).toHaveCount(1)
      await expect(P.getByRole('button', { name: '刪除「m39.txt」' })).toBeVisible()
    })
  })

  test.describe('M4 Google（未連結）', () => {
    test.beforeEach(async ({ app }) => {
      await app.start('preview', ITEM)
    })
    const NEED = '請先連結 Google'
    const needAlerts = (P) => P.getByRole('alert').filter({ hasText: NEED })

    test('M4-1 打開 Google 分頁：最上方說明到「我的連線」連結與 aiop.local.json；讀清單的卡片顯示請先連結；其他分頁照常可用', async ({ page }) => {
      const F = await openApp(page)
      const P = await gotoTab(F, 'Google')
      const intro = P.getByText(/要先到「我的連線」連結你的 Google 帳號/)
      await expect(intro).toBeVisible()
      await expect(intro).toContainText('aiop.local.json')
      await expect(needAlerts(P)).toHaveCount(2) // 日曆、雲端硬碟兩張要讀清單的卡片
      await expect(P.getByRole('heading', { name: '接下來的行程' })).toBeVisible()
      const P1 = await gotoTab(F, '資料存放')
      await P1.getByRole('textbox', { name: '輸入想記住的設定，例如偏好或備忘' }).fill('其他分頁照常')
      await expect(P1.getByRole('button', { name: '儲存設定' })).toBeEnabled()
      await P1.getByRole('button', { name: '儲存設定' }).click()
      await expect(P1.getByText('已儲存。')).toBeVisible()
    })

    test('M4-2 寄信填好 → 寄出 → 確認：確認框列出收件人與主旨；確認後顯示請先連結 Google，輸入還在', async ({ page }) => {
      const F = await openApp(page)
      const P = await gotoTab(F, 'Google')
      await expect(needAlerts(P)).toHaveCount(2)
      await P.getByRole('textbox', { name: '收件人' }).fill('a@example.com')
      await P.getByRole('textbox', { name: '主旨' }).fill('測試主旨')
      await P.getByRole('textbox', { name: '內容' }).fill('測試內容')
      await P.getByRole('button', { name: '寄出', exact: true }).click()
      await expect(P.getByText('收件人：a@example.com')).toBeVisible()
      await expect(P.getByText('主旨：測試主旨')).toBeVisible()
      await P.getByRole('button', { name: '確認送出' }).click()
      await expect(needAlerts(P)).toHaveCount(3) // 日曆、雲端硬碟，加上寄信這一張
      await expect(P.getByRole('textbox', { name: '收件人' })).toHaveValue('a@example.com')
      await expect(P.getByRole('textbox', { name: '主旨' })).toHaveValue('測試主旨')
      await expect(P.getByRole('textbox', { name: '內容' })).toHaveValue('測試內容')
    })

    test('M4-3 試算表貼非 Google 的網址：說明要貼什麼樣的網址，讀取鈕停用', async ({ page }) => {
      const F = await openApp(page)
      const P = await gotoTab(F, 'Google')
      await P.getByRole('textbox', { name: /試算表網址/ }).fill('https://example.com/x')
      await expect(P.getByText('這不是 Google 試算表的網址')).toBeVisible()
      await expect(P.getByText(/https:\/\/docs\.google\.com\/spreadsheets\/d\/試算表代號\/edit/)).toBeVisible()
      await expect(P.getByRole('button', { name: '讀取前 10 列' })).toBeDisabled()
    })

    test('M4-4 收件人填兩位：說明不支援多位，寄出鈕停用', async ({ page }) => {
      const F = await openApp(page)
      const P = await gotoTab(F, 'Google')
      await P.getByRole('textbox', { name: '收件人' }).fill('a@example.com, b@example.com')
      await P.getByRole('textbox', { name: '主旨' }).fill('主旨')
      await P.getByRole('textbox', { name: '內容' }).fill('內容')
      await expect(P.getByText(/不支援多位/)).toBeVisible()
      await expect(P.getByRole('button', { name: '寄出', exact: true })).toBeDisabled()
    })

    test('M4-5 信件主旨含「=?」：說明主旨不能包含「=?」，寄出鈕停用；改掉後可寄出', async ({ page }) => {
      const F = await openApp(page)
      const P = await gotoTab(F, 'Google')
      await P.getByRole('textbox', { name: '收件人' }).fill('a@example.com')
      await P.getByRole('textbox', { name: '主旨' }).fill('你好 =?utf-8?q?x')
      await P.getByRole('textbox', { name: '內容' }).fill('內容')
      await expect(P.getByText('主旨不能包含「=?」')).toBeVisible()
      await expect(P.getByRole('button', { name: '寄出', exact: true })).toBeDisabled()
      await P.getByRole('textbox', { name: '主旨' }).fill('你好')
      await expect(P.getByText('主旨不能包含「=?」')).toHaveCount(0)
      await expect(P.getByRole('button', { name: '寄出', exact: true })).toBeEnabled()
    })

    test('M4-6 打開新增行程看預設時間：開始是台北時間的下一個整點，結束是 1 小時後（22 點多時結束為 23:59）', async ({ page }) => {
      // 預期值由測試端用台北時區的時鐘算（不碰應用）；開頁前後各算一次，跨整點時任一個都算對，所以任何時刻都穩定
      const expectedAt = (ms) => {
        const HOUR = 3600_000
        const startMs = (Math.floor((ms + 8 * HOUR) / HOUR) + 1) * HOUR // 以 UTC 欄位表示的台北牆上時間
        const iso = new Date(startMs).toISOString()
        const startHour = iso.slice(11, 13)
        const end = startHour === '23' ? iso.slice(0, 10) + ' 23:59' : new Date(startMs + HOUR).toISOString().slice(0, 10) + ' ' + new Date(startMs + HOUR).toISOString().slice(11, 16)
        return { date: iso.slice(0, 10), start: iso.slice(11, 16), end: end.slice(11), endDate: end.slice(0, 10) }
      }
      const t0 = Date.now()
      const F = await openApp(page)
      const P = await gotoTab(F, 'Google')
      const date = await P.getByRole('textbox', { name: '日期' }).inputValue()
      const start = await P.getByRole('textbox', { name: '開始時間' }).inputValue()
      const end = await P.getByRole('textbox', { name: '結束時間' }).inputValue()
      const t1 = Date.now()
      const ok = [expectedAt(t0), expectedAt(t1)].some((e) => e.date === date && e.start === start && e.end === end)
      expect(ok, `預設時間 ${date} ${start}–${end}，預期 ${JSON.stringify([expectedAt(t0), expectedAt(t1)])}`).toBe(true)
    })

    test('M4-7 新增行程 → 確認（未連結 Google）：顯示請先連結 Google，標題還在；不出現「確認有沒有建立」鈕', async ({ page }) => {
      const F = await openApp(page)
      const P = await gotoTab(F, 'Google')
      await expect(needAlerts(P)).toHaveCount(2)
      await P.getByRole('textbox', { name: '標題', exact: true }).fill('週會')
      await P.getByRole('button', { name: '新增行程' }).click()
      await P.getByRole('button', { name: '確認送出' }).click()
      await expect(needAlerts(P)).toHaveCount(3)
      await expect(P.getByRole('textbox', { name: '標題', exact: true })).toHaveValue('週會')
      await expect(P.getByRole('button', { name: '確認有沒有建立' })).toHaveCount(0)
      await expect(P.getByRole('alert').filter({ hasText: /可能已建立|可能已經建立/ })).toHaveCount(0)
    })

    // 新增行程送出但連線中斷：只中斷第一次「新增」（POST），讀清單等其他請求照常
    async function abortFirstEventPost(page) {
      let blocked = 0
      // e2e-allow: 中斷新增行程的連線（請求不會送到後端）；只中斷第一次，之後原樣放行
      await page.route(/\/v1\/vendor\/platform_demo\/events$/, (route) => {
        if (route.request().method() === 'POST' && blocked === 0) {
          blocked++
          return route.abort('connectionreset')
        }
        return route.continue()
      })
      return () => blocked
    }

    test('M4-8 新增行程確認後連線中斷：說明可能已建立並出現「確認有沒有建立」；按下後因未連結說明無法確認、不要直接重送；標題還在', async ({ page }) => {
      const blocked = await abortFirstEventPost(page)
      const F = await openApp(page)
      const P = await gotoTab(F, 'Google')
      await P.getByRole('textbox', { name: '標題', exact: true }).fill('中斷的行程')
      await P.getByRole('button', { name: '新增行程' }).click()
      await P.getByRole('button', { name: '確認送出' }).click()
      await expect(P.getByRole('alert').filter({ hasText: '可能已建立' })).toContainText('確認有沒有建立')
      expect(blocked(), '新增請求被中斷一次').toBe(1)
      await expect(P.getByRole('button', { name: '確認有沒有建立' })).toBeVisible()
      await P.getByRole('button', { name: '確認有沒有建立' }).click()
      const cannot = P.getByRole('alert').filter({ hasText: '無法確認有沒有建立' })
      await expect(cannot).toBeVisible()
      await expect(cannot).toContainText('不要直接重送')
      await expect(P.getByRole('textbox', { name: '標題', exact: true })).toHaveValue('中斷的行程')
    })

    const SHEET_URL = 'https://docs.google.com/spreadsheets/d/1AbCdEfGhIjKlMnOpQrStUvWxYz0123456789_-abcde/edit'

    test('M4-9 試算表填正確網址 → 按「讀取前 10 列」（未連結 Google）：顯示請先連結 Google；網址還在；沒有「新增一列」鈕與儲存格輸入框', async ({ page }) => {
      const F = await openApp(page)
      const P = await gotoTab(F, 'Google')
      await expect(needAlerts(P)).toHaveCount(2)
      const url = P.getByRole('textbox', { name: /試算表網址/ })
      await url.fill(SHEET_URL)
      await P.getByRole('button', { name: '讀取前 10 列' }).click()
      await expect(needAlerts(P)).toHaveCount(3) // 先等讀取的回應出現，再斷言「沒有」
      await expect(url).toHaveValue(SHEET_URL)
      await expect(P.getByRole('button', { name: '新增一列' })).toHaveCount(0)
      await expect(P.getByRole('textbox', { name: /欄/ })).toHaveCount(0)
      await expect(P.getByRole('alert').filter({ hasText: '可能已經寫入' })).toHaveCount(0)
    })

    test('M4-11 新增行程確認後連線中斷 → 不確認、直接再新增並確認（連線恢復，未連結 Google）：顯示請先連結 Google，同時提醒先前那次可能已建立；「確認有沒有建立」鈕仍在', async ({ page }) => {
      const blocked = await abortFirstEventPost(page)
      const F = await openApp(page)
      const P = await gotoTab(F, 'Google')
      await P.getByRole('textbox', { name: '標題', exact: true }).fill('重送的行程')
      await P.getByRole('button', { name: '新增行程' }).click()
      await P.getByRole('button', { name: '確認送出' }).click()
      await expect(P.getByRole('button', { name: '確認有沒有建立' })).toBeVisible()
      expect(blocked(), '第一次新增請求被中斷').toBe(1)
      await P.getByRole('button', { name: '新增行程' }).click()
      await P.getByRole('button', { name: '確認送出' }).click()
      await expect(needAlerts(P)).toHaveCount(3)
      await expect(P.getByText(/先前那次新增的結果還不確定，這個行程可能已經建立/)).toBeVisible()
      await expect(P.getByRole('button', { name: '確認有沒有建立' })).toBeVisible()
      await expect(P.getByRole('textbox', { name: '標題', exact: true })).toHaveValue('重送的行程')
    })
  })

  test.describe('M5 外部服務、下載與狀態', () => {
    test.beforeEach(async ({ app }) => {
      await app.start('preview', ITEM)
    })
    const load = (P) => P.getByRole('button', { name: '載入範例資料' })
    const scenario = (P, name) => P.getByRole('radio', { name, exact: true })
    const dataRows = (P) => P.getByRole('row').filter({ hasText: /^A-00\d/ })
    async function download(page, P) {
      const [dl] = await Promise.all([page.waitForEvent('download'), P.getByRole('button', { name: '下載 CSV' }).click()])
      return fs.readFileSync(await dl.path())
    }
    const EXPECT_CSV = '﻿編號,品名,數量,備註\r\nA-001,資料夾,12,\r\nA-002,標籤紙,30,缺貨補單\r\nA-003,公式示範,1,\'=1+1\r\n'

    test('M5-1 沒填 TDX 金鑰打開外部服務：說明還沒設定金鑰與設定方式，不顯示任何金鑰值', async ({ page }) => {
      const F = await openApp(page)
      const P = await gotoTab(F, '外部服務')
      await expect(P.getByText('還沒設定 TDX 金鑰')).toBeVisible()
      await expect(P.getByText('TDX_CLIENT_ID', { exact: true })).toBeVisible()
      await expect(P.getByText('TDX_CLIENT_SECRET', { exact: true })).toBeVisible()
      await expect(P.getByText(/本機開發：把兩個值填在項目資料夾的 env\.local/)).toBeVisible()
      await expect(P.getByText(/上架後：在平台填入這兩個變數/)).toBeVisible()
      await expect(P.getByText('畫面不會顯示任何金鑰的值。')).toBeVisible()
      await expect(P.getByText(/TDX_CLIENT_(ID|SECRET)\s*[=:：]\s*\S/)).toHaveCount(0)
      await expect(P.getByRole('textbox')).toHaveCount(0)
    })

    test('M5-2 三種情境各按載入：分別顯示 3 列資料、「目前沒有資料。」、錯誤說明與重試方式', async ({ page }) => {
      const F = await openApp(page)
      const P = await gotoTab(F, '下載與狀態')
      await scenario(P, '有資料').check()
      await load(P).click()
      await expect(dataRows(P)).toHaveCount(3)
      await scenario(P, '沒有資料').check()
      await load(P).click()
      await expect(P.getByText('目前沒有資料。')).toBeVisible()
      await expect(dataRows(P)).toHaveCount(0)
      await scenario(P, '讀取失敗').check()
      await load(P).click()
      const err = P.getByRole('alert')
      await expect(err).toContainText('範例資料暫時無法讀取')
      await expect(err).toContainText('可以再按一次「載入範例資料」重試')
      await expect(dataRows(P)).toHaveCount(0)
    })

    test('M5-3「有資料」載入很慢時改選「沒有資料」：慢的結果回來後，畫面不出現那 3 列資料', async ({ page }) => {
      let release
      const gate = new Promise((r) => (release = r))
      let slowDone
      const done = new Promise((r) => (slowDone = r))
      // e2e-allow: 只讓第一個「載入範例資料」的回應變慢（放行後原樣交還），不改內容
      await page.route(/\/v1\/vendor\/platform_demo\/samples\?case=ok/, async (route) => {
        const resp = await route.fetch()
        await gate
        await route.fulfill({ response: resp })
        slowDone()
      })
      const F = await openApp(page)
      const P = await gotoTab(F, '下載與狀態')
      await scenario(P, '有資料').check()
      await load(P).click()
      await scenario(P, '沒有資料').check()
      release()
      await done
      await expect(dataRows(P)).toHaveCount(0)
      await expect(P.getByText('A-001')).toHaveCount(0)
      // 慢的結果已處理完：再載入一次「沒有資料」，畫面仍只有空狀態，沒有舊資料殘留
      await load(P).click()
      await expect(P.getByText('目前沒有資料。')).toBeVisible()
      await expect(P.getByText('A-001')).toHaveCount(0)
    })

    test('M5-4 按「下載 CSV」：真的下載到檔案；UTF-8 含 BOM、CRLF；表頭與畫面相同的中文；=1+1 前有單引號', async ({ page }) => {
      const F = await openApp(page)
      const P = await gotoTab(F, '下載與狀態')
      await load(P).click()
      await expect(dataRows(P)).toHaveCount(3)
      const headers = await P.getByRole('columnheader').allInnerTexts()
      const buf = await download(page, P)
      expect([...buf.subarray(0, 3)]).toEqual([0xef, 0xbb, 0xbf])
      const text = buf.toString('utf8')
      expect(text).toBe(EXPECT_CSV)
      expect(text.split('\r\n')[0]).toBe('﻿' + headers.join(','))
      expect(text.replaceAll('\r\n', '')).not.toContain('\n')
      expect(text).toContain(",'=1+1\r\n")
    })

    test('M5-5 選「沒有資料」時看下載鈕旁的說明再下載：說明內容固定是 3 列範例，下載到同一份', async ({ page }) => {
      const F = await openApp(page)
      const P = await gotoTab(F, '下載與狀態')
      const withData = await download(page, P)
      await scenario(P, '沒有資料').check()
      await load(P).click()
      await expect(P.getByText('目前沒有資料。')).toBeVisible()
      await expect(P.getByText('下載內容固定是 3 列範例，與上方選的情境無關。')).toBeVisible()
      const empty = await download(page, P)
      expect(empty.toString('utf8')).toBe(EXPECT_CSV)
      expect(empty.equals(withData)).toBe(true)
    })
  })

  test.describe('M6 共通', () => {
    test.beforeEach(async ({ app }) => {
      await app.start('preview', ITEM)
    })
    const TABS = ['資料存放', '檔案存放', '平台能力', 'Google', 'LINE', '外部服務', '下載與狀態']

    async function walkAll(page, testInfo, prefix) {
      const errors = []
      page.on('pageerror', (e) => errors.push(String(e)))
      const F = await openApp(page)
      for (const [i, name] of TABS.entries()) {
        await gotoTab(F, name)
        await expect(panel(F, name).getByRole('heading').first()).toBeVisible()
        // e2e-allow: 量頁面（含 iframe）有沒有橫向捲動，只讀版面尺寸
        const top = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)
        // e2e-allow: 量 iframe 內文件有沒有橫向捲動，只讀版面尺寸
        const inner = await page.frames().find((f) => f !== page.mainFrame()).evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)
        expect(top, `${name} 外層頁面橫向捲動`).toBeLessThanOrEqual(0)
        expect(inner, `${name} 內層頁面橫向捲動`).toBeLessThanOrEqual(0)
        await page.screenshot({ path: testInfo.outputPath(`${prefix}-${i + 1}-${name}.png`), fullPage: true })
      }
      return errors
    }

    test('M6-1 桌面 1280×800 走過每個分頁：沒有橫向捲動、沒有 JS 例外；各留截圖', async ({ page }, testInfo) => {
      await page.setViewportSize({ width: 1280, height: 800 })
      const errors = await walkAll(page, testInfo, 'desktop')
      expect(errors).toEqual([])
      expect(fs.readdirSync(testInfo.outputDir).filter((f) => f.startsWith('desktop-'))).toHaveLength(TABS.length)
    })

    test('M6-2 手機 360×640 走過每個分頁：頁面沒有橫向捲動（分頁列本身可橫滑）；各留截圖', async ({ page }, testInfo) => {
      await page.setViewportSize({ width: 360, height: 640 })
      const errors = await walkAll(page, testInfo, 'mobile')
      expect(errors).toEqual([])
      expect(fs.readdirSync(testInfo.outputDir).filter((f) => f.startsWith('mobile-'))).toHaveLength(TABS.length)
    })

    test('M6-3 在某分頁輸入文字，切走再切回：輸入的文字還在', async ({ page }) => {
      const F = await openApp(page)
      const P = await gotoTab(F, '平台能力')
      await P.getByRole('textbox', { name: '搜尋關鍵字' }).fill('切走再切回')
      await P.getByRole('textbox', { name: '要問的內容' }).fill('另一格也要在')
      await gotoTab(F, '下載與狀態')
      const P2 = await gotoTab(F, '平台能力')
      await expect(P2.getByRole('textbox', { name: '搜尋關鍵字' })).toHaveValue('切走再切回')
      await expect(P2.getByRole('textbox', { name: '要問的內容' })).toHaveValue('另一格也要在')
    })

    test('M6-4 在第三個分頁重新整理：回到第一個分頁', async ({ page }) => {
      const F = await openApp(page)
      await gotoTab(F, '平台能力')
      await page.reload()
      await expect(tab(F, '資料存放')).toHaveAttribute('aria-selected', 'true')
      await expect(tab(F, '平台能力')).toHaveAttribute('aria-selected', 'false')
      await expect(F.getByRole('heading', { name: '個人設定與公司公告' })).toBeVisible()
    })

    test('M6-5 示範項目的分頁列：依序是七個分頁，每個都打得開', async ({ page }) => {
      const F = await openApp(page)
      await expect(F.getByRole('tab')).toHaveText(TABS)
      for (const name of TABS) {
        const P = await gotoTab(F, name)
        await expect(P).toBeVisible()
        await expect(P.getByRole('heading').first()).toBeVisible()
      }
    })
  })

  test.describe('M7 LINE（未連結）', () => {
    test.beforeEach(async ({ app }) => {
      await app.start('preview', ITEM)
    })
    const NEED = '請先連結 LINE'
    const needAlerts = (P) => P.getByRole('alert').filter({ hasText: NEED })
    const to = (P) => P.getByRole('textbox', { name: '收件人 ID', exact: true })
    const body = (P) => P.getByRole('textbox', { name: '內容', exact: true })
    const send = (P) => P.getByRole('button', { name: '傳送', exact: true })
    const VALID_ID = 'U' + 'a'.repeat(32)
    async function openLine(page) {
      const F = await openApp(page)
      const P = await gotoTab(F, 'LINE')
      await expect(needAlerts(P)).toHaveCount(1)
      return P
    }

    test('M7-1 打開 LINE 分頁：顯示請先連結 LINE 與到「我的連線」處理的說明；不出現官方帳號名稱或則數', async ({ page }) => {
      const P = await openLine(page)
      await expect(needAlerts(P)).toContainText('我的連線')
      await expect(P.getByText(/需要先到平台的「我的連線」連結 LINE/)).toBeVisible()
      await expect(P.getByText(/\d+\s*則/)).toHaveCount(0)
      await expect(P.getByText(/帳號名稱[：:]|已傳|本月|剩餘/)).toHaveCount(0)
    })

    test('M7-2 收件人與內容都填正確格式（未連結 LINE）：「傳送」停用，沒有確認框；輸入還在，整段過程沒有送出任何傳送請求', async ({ page }) => {
      const sent = []
      page.on('request', (r) => r.method() !== 'GET' && sent.push(`${r.method()} ${new URL(r.url()).pathname}`))
      const P = await openLine(page)
      await to(P).fill(VALID_ID)
      await body(P).fill('你好，這是一則測試')
      // 明確等待條件：輸入已反映在畫面、未連結的說明仍在、傳送鈕停用，才開始斷言「沒有」
      await expect(to(P)).toHaveValue(VALID_ID)
      await expect(body(P)).toHaveValue('你好，這是一則測試')
      await expect(needAlerts(P)).toHaveCount(1)
      await expect(send(P)).toBeDisabled()
      await expect(P.getByRole('button', { name: '確認送出' })).toHaveCount(0)
      await expect(to(P)).toHaveValue(VALID_ID)
      await expect(body(P)).toHaveValue('你好，這是一則測試')
      expect(sent, '沒有任何傳送請求').toEqual([])
    })

    test('M7-3 收件人填群組 ID（C 開頭）、填 U 開頭但長度不對：各自說明收件人 ID 的格式與不支援群組或多人', async ({ page }) => {
      const P = await openLine(page)
      const hint = P.getByText(/收件人 ID 要是 U 開頭、共 33 個字元/)
      await body(P).fill('內容')
      await to(P).fill('C' + 'a'.repeat(32))
      await expect(hint).toBeVisible()
      await expect(hint).toContainText('不支援群組或多人')
      await expect(send(P)).toBeDisabled()
      await to(P).fill(VALID_ID)
      await expect(hint).toHaveCount(0)
      await to(P).fill('Uabc')
      await expect(hint).toBeVisible()
      await expect(hint).toContainText('不支援群組或多人')
      await expect(send(P)).toBeDisabled()
    })

    test('M7-4 內容超過 500 字：說明最多 500 字；縮短後說明消失', async ({ page }) => {
      const P = await openLine(page)
      await body(P).fill('字'.repeat(501))
      await expect(P.getByText('內容最多 500 字，請縮短後再傳。')).toBeVisible()
      await body(P).fill('字'.repeat(500))
      await expect(P.getByText('內容最多 500 字，請縮短後再傳。')).toHaveCount(0)
    })

    test('M7-5 按「重新載入」：仍顯示請先連結 LINE，只有一則、不重複堆疊；已輸入的內容還在', async ({ page }) => {
      const P = await openLine(page)
      await to(P).fill(VALID_ID)
      await body(P).fill('重新載入前的內容')
      const reload = page.waitForResponse((r) => r.request().method() === 'GET' && r.url().includes('/v1/vendor/platform_demo/'))
      await P.getByRole('button', { name: '重新載入' }).click()
      await reload
      await expect(needAlerts(P)).toHaveCount(1)
      await P.getByRole('button', { name: '重新載入' }).click()
      await expect(needAlerts(P)).toHaveCount(1)
      await expect(to(P)).toHaveValue(VALID_ID)
      await expect(body(P)).toHaveValue('重新載入前的內容')
    })
  })
})
