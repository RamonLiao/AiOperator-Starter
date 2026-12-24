// 扣點確認框（平台外框）。測案：e2e/scenarios/platform-demo.md 的 M8 組（一列一個 test，標題以編號開頭）。
// 沒寫明時都用網頁搜尋（模擬資料，一次 US$0.015）。只看畫面上的角色與文字。
import fs from 'node:fs'
import path from 'node:path'
import { test, expect, START_BALANCE } from './fixtures/base.js'
import { chargeDialog, confirmCharge, cancelCharge, settleLines, holdConfirmed } from './fixtures/charge.js'

const ITEM = 'platform_demo'
const URL_BOX = '網址（以 http:// 或 https:// 開頭）'
const BLOCKED = '已連續取消 3 次，重新整理頁面後再試'
const TIMED_OUT = '等候太久，已自動取消，沒有扣點'
const SEARCH_RE = /\/v1\/vendor\/platform_demo\/search$/

// 預設餘額 US$10，搜尋 n 次後的餘額
const after = (page, n) => page.getByText(`可用餘額 US$${Number((10 - 0.015 * n).toFixed(5))}`, { exact: true })
const box = (page) => chargeDialog(page).getByRole('checkbox', { name: '這個頁面不再詢問' })

async function openCaps(page) {
  await page.goto('http://localhost:5170/')
  const F = page.frameLocator('iframe')
  await F.getByRole('tab', { name: '平台能力', exact: true }).click()
  const P = F.getByRole('tabpanel', { name: '平台能力' })
  await expect(P.getByRole('textbox', { name: '搜尋關鍵字' })).toBeVisible()
  return P
}
const searchButton = (P) => P.getByRole('button', { name: '搜尋（會扣點）', exact: true })
async function search(P, keyword = '咖啡') {
  await P.getByRole('textbox', { name: '搜尋關鍵字' }).fill(keyword)
  await searchButton(P).click()
}

test.describe('M8 扣點確認框（平台外框）', () => {
  let srv
  let localJson
  test.beforeEach(async ({ app }) => {
    localJson = path.join(app.dir, ITEM, 'aiop.local.json')
    srv = null
  })
  test.afterEach(() => fs.rmSync(localJson, { force: true }))
  const start = async (app) => (srv = await app.start('preview', ITEM))

  test('M8-1 搜尋確認扣點：框寫約扣 US$0.015 與目前餘額 US$10；完成後本次扣點 US$0.015、餘額 US$9.985', async ({ app, page }) => {
    await start(app)
    const P = await openCaps(page)
    await search(P)
    await expect(chargeDialog(page)).toContainText('約扣 US$0.015，依實際用量計算，可能略有增減')
    await expect(chargeDialog(page)).toContainText('目前餘額 US$10')
    await confirmCharge(page)
    await expect(P.getByRole('link', { name: /^模擬搜尋結果/ })).toHaveCount(5)
    await expect(page.getByText(/本次扣點：US\$0\.015(?!\d)/)).toBeVisible()
    await expect(after(page, 1)).toBeVisible()
  })

  test('M8-2 網頁抓取（固定點數）：框寫「會扣 1 點」沒有「約」；抓取失敗不收點數、美元餘額不變（成功收 1 點由單元測試涵蓋）', async ({ app, page }) => {
    await start(app)
    const P = await openCaps(page)
    await P.getByRole('textbox', { name: URL_BOX }).fill('https://nohost.invalid/')
    await P.getByRole('button', { name: /^抓取網頁/ }).click()
    await expect(chargeDialog(page)).toContainText('會扣 1 點')
    await expect(chargeDialog(page)).not.toContainText('約')
    await confirmCharge(page)
    await expect(P.getByRole('alert')).toContainText('這次不會扣點')
    await expect(page.getByText(START_BALANCE, { exact: true })).toBeVisible()
    await expect(page.getByText(/本次扣點：1 點/)).toHaveCount(0)
  })

  test('M8-3 框出現時焦點在「取消」；按 Esc 框關閉、焦點回到搜尋鈕、文字還在、餘額不變', async ({ app, page }) => {
    await start(app)
    const P = await openCaps(page)
    await search(P, '焦點測試')
    await expect(chargeDialog(page).getByRole('button', { name: '取消' })).toBeFocused()
    await page.keyboard.press('Escape')
    await expect(chargeDialog(page)).toBeHidden()
    await expect(searchButton(P)).toBeFocused()
    await expect(P.getByRole('textbox', { name: '搜尋關鍵字' })).toHaveValue('焦點測試')
    await expect(page.getByText(START_BALANCE, { exact: true })).toBeVisible()
    expect(settleLines(srv)).toEqual([])
  })

  test('M8-4 框一出現就按「確認扣點」沒有作用、框還在；之後再按才執行，只扣一次', async ({ app, page }) => {
    await start(app)
    const P = await openCaps(page)
    const posts = []
    page.on('request', (r) => r.method() === 'POST' && SEARCH_RE.test(new URL(r.url()).pathname) && posts.push(r))
    await search(P)
    const dialog = chargeDialog(page)
    await expect(dialog).toBeVisible()
    // 用滑鼠按在按鈕位置上：就算按鈕暫時停用，也不會像 locator.click 那樣等到可按才按
    const at = await dialog.getByRole('button', { name: '確認扣點' }).boundingBox()
    await page.mouse.click(at.x + at.width / 2, at.y + at.height / 2)
    await expect(dialog).toBeVisible()
    expect(posts, '只有確認前詢問費用的那一次').toHaveLength(1)
    await confirmCharge(page)
    await expect(after(page, 1)).toBeVisible()
    await expect.poll(() => settleLines(srv).length).toBe(1)
  })

  test('M8-5 勾「這個頁面不再詢問」後取消：再按搜尋仍跳框且沒有勾選', async ({ app, page }) => {
    await start(app)
    const P = await openCaps(page)
    await search(P)
    await box(page).check()
    await cancelCharge(page)
    await searchButton(P).click()
    await expect(chargeDialog(page)).toBeVisible()
    await expect(box(page)).not.toBeChecked()
  })

  // M8-6、M8-7 共用：勾選並確認一次，第二次搜尋直接完成
  async function rememberAndSearchTwice(page) {
    const P = await openCaps(page)
    await search(P)
    await box(page).check()
    await confirmCharge(page)
    await expect(after(page, 1)).toBeVisible()
    await searchButton(P).click()
    await expect(after(page, 2)).toBeVisible()
    await expect(page.getByText(/本頁累計 US\$0\.03(?!\d)/)).toBeVisible()
    await expect(chargeDialog(page)).toHaveCount(0)
    return P
  }

  test('M8-6 勾選並確認後：第二次搜尋不跳框、顯示本頁累計 US$0.03；地點搜尋照樣跳框且沒有勾選', async ({ app, page }) => {
    await start(app)
    const P = await rememberAndSearchTwice(page)
    await P.getByRole('textbox', { name: '要找的地點（例如咖啡店）' }).fill('咖啡店')
    await P.getByRole('textbox', { name: /^地區/ }).fill('台北市大安區')
    await P.getByRole('button', { name: /^搜尋地點/ }).click()
    await expect(chargeDialog(page)).toBeVisible()
    await expect(box(page)).not.toBeChecked()
  })

  test('M8-7 勾選狀態下重新整理：再按搜尋又跳框，本次與累計清空，localStorage、sessionStorage 沒有內容', async ({ app, page }) => {
    await start(app)
    await rememberAndSearchTwice(page)
    await page.reload()
    const P = await openCaps(page)
    await expect(after(page, 2)).toBeVisible()
    await expect(page.getByText(/本次扣點|本頁累計/)).toHaveCount(0)
    await search(P)
    await expect(chargeDialog(page)).toBeVisible()
    await expect(box(page)).not.toBeChecked()
    for (const frame of page.frames()) {
      // e2e-allow: 只讀瀏覽器儲存區的筆數（沙箱內頁不准存取時視為沒有內容）
      const count = await frame.evaluate(() => {
        try {
          return localStorage.length + sessionStorage.length
        } catch {
          return 0
        }
      })
      expect(count).toBe(0)
    }
  })

  test('M8-8 勾選並確認後連按 21 次：前 20 次不跳框，第 21 次跳框且沒有勾選', async ({ app, page }) => {
    await start(app)
    const P = await openCaps(page)
    await search(P)
    await box(page).check()
    await confirmCharge(page)
    await expect(after(page, 1)).toBeVisible()
    for (let i = 1; i <= 20; i++) {
      await searchButton(P).click()
      await expect(after(page, 1 + i), `第 ${i} 次應直接完成`).toBeVisible()
    }
    await expect(chargeDialog(page)).toHaveCount(0)
    await searchButton(P).click()
    await expect(chargeDialog(page)).toBeVisible()
    await expect(box(page)).not.toBeChecked()
    expect(settleLines(srv)).toHaveLength(21)
  })

  test('M8-9 連續取消 3 次後不再跳框、不扣點；捲到最下方仍看得到提示與「重新整理」；按鈕重新載入後恢復跳框', async ({ app, page }) => {
    await start(app)
    let P = await openCaps(page)
    await search(P)
    await cancelCharge(page)
    for (let i = 0; i < 2; i++) {
      await searchButton(P).click()
      await cancelCharge(page)
    }
    await searchButton(P).click()
    await expect(page.getByText(BLOCKED)).toBeVisible()
    await expect(searchButton(P)).toBeEnabled()
    await page.mouse.move(600, 500)
    await page.mouse.wheel(0, 20_000)
    await expect(searchButton(P)).toBeInViewport()
    await expect(page.getByText(BLOCKED)).toBeInViewport()
    const reload = page.getByRole('button', { name: '重新整理', exact: true })
    await expect(reload).toBeInViewport({ ratio: 1 })
    await expect(chargeDialog(page)).toHaveCount(0)
    await expect(page.getByText(START_BALANCE, { exact: true })).toBeVisible()
    expect(settleLines(srv)).toEqual([])
    const loaded = page.waitForEvent('load')
    await reload.click()
    await loaded
    // 重新載入的證據：分頁回到第一個
    const F = page.frameLocator('iframe')
    await expect(F.getByRole('tab', { name: '資料存放', exact: true })).toHaveAttribute('aria-selected', 'true')
    await expect(page.getByText(BLOCKED)).toBeHidden()
    await F.getByRole('tab', { name: '平台能力', exact: true }).click()
    P = F.getByRole('tabpanel', { name: '平台能力' })
    await search(P)
    await expect(chargeDialog(page)).toBeVisible()
  })

  test('M8-10 取消 2 次、確認 1 次、再取消 2 次後按搜尋：仍會跳框', async ({ app, page }) => {
    await start(app)
    const P = await openCaps(page)
    const cancelTwice = async () => {
      for (let i = 0; i < 2; i++) {
        await searchButton(P).click()
        await cancelCharge(page)
      }
    }
    await P.getByRole('textbox', { name: '搜尋關鍵字' }).fill('咖啡')
    await cancelTwice()
    await searchButton(P).click()
    await confirmCharge(page)
    await expect(after(page, 1)).toBeVisible()
    await cancelTwice()
    await searchButton(P).click()
    await expect(chargeDialog(page)).toBeVisible()
    await expect(page.getByText(BLOCKED)).toBeHidden()
  })

  test('M8-11 回應遺失：標題列顯示「扣點結果請看餘額」、餘額更新；勾過不再詢問的話下次再跳框', async ({ app, page }) => {
    await start(app)
    const P = await openCaps(page)
    await search(P)
    await box(page).check()
    await confirmCharge(page)
    await expect(after(page, 1)).toBeVisible()
    let lost = 0
    // e2e-allow: 模擬回應遺失（後端照常執行，瀏覽器收不到確認後那次的回應；詢問費用的 428 照常放過）
    await page.route(SEARCH_RE, async (route) => {
      const resp = await route.fetch()
      if (resp.status() === 428) return route.fulfill({ response: resp })
      lost++
      return route.abort('connectionreset')
    })
    await searchButton(P).click()
    await expect(page.getByText('扣點結果請看餘額')).toBeVisible()
    await expect(after(page, 2)).toBeVisible()
    expect(lost).toBe(1)
    await searchButton(P).click()
    await expect(chargeDialog(page)).toBeVisible()
    await expect(box(page)).not.toBeChecked()
  })

  test('M8-12 餘額 US$0.005 按搜尋：不跳框，顯示點數不足與「本次未扣點（點數不足）」，餘額不變', async ({ app, page }) => {
    fs.writeFileSync(localJson, JSON.stringify({ balanceUsd: 0.005 }))
    await start(app)
    const P = await openCaps(page)
    await search(P)
    await expect(P.getByRole('alert')).toContainText('點數不足')
    await expect(page.getByText('本次未扣點（點數不足）')).toBeVisible()
    await expect(chargeDialog(page)).toHaveCount(0)
    await expect(page.getByText('可用餘額 US$0.005', { exact: true })).toBeVisible()
    expect(settleLines(srv).filter((l) => l.includes('項目費已收'))).toEqual([])
  })

  test('M8-13 兩個分頁各搜尋並確認一次：各扣一次，各頁只算自己的本次扣點與本頁累計', async ({ app, page, context }) => {
    await start(app)
    const page2 = await context.newPage()
    const P = await openCaps(page)
    const P2 = await openCaps(page2)
    for (const [pg, panel, n] of [[page, P, 1], [page2, P2, 2]]) {
      await pg.bringToFront()
      await search(panel)
      await confirmCharge(pg)
      await expect(after(pg, n)).toBeVisible()
      await expect(pg.getByText(/本次扣點：US\$0\.015(?!\d)/)).toBeVisible()
      await expect(pg.getByText(/本頁累計/)).toHaveCount(0)
    }
    expect(settleLines(srv)).toHaveLength(2)
    // 第一頁再扣一次：累計只有自己的兩次（0.03），不含另一頁那次
    await page.bringToFront()
    await searchButton(P).click()
    await confirmCharge(page)
    await expect(page.getByText(/本頁累計 US\$0\.03(?!\d)/)).toBeVisible()
  })

  test('M8-14 視窗 360×640 搜尋兩次：框的兩顆按鈕在可視範圍；沒有橫向捲動，本次扣點與鎖定狀態看得到', async ({ app, page }) => {
    await start(app)
    await page.setViewportSize({ width: 360, height: 640 })
    const P = await openCaps(page)
    await P.getByRole('textbox', { name: '搜尋關鍵字' }).fill('咖啡')
    for (let n = 1; n <= 2; n++) {
      await searchButton(P).click()
      await expect(chargeDialog(page).getByRole('button', { name: '取消' })).toBeInViewport({ ratio: 1 })
      await expect(chargeDialog(page).getByRole('button', { name: '確認扣點' })).toBeInViewport({ ratio: 1 })
      await confirmCharge(page)
      await expect(after(page, n)).toBeVisible()
    }
    await expect(P.getByRole('link', { name: /^模擬搜尋結果/ })).toHaveCount(5)
    for (const frame of page.frames()) {
      // e2e-allow: 量外框與內頁有沒有橫向捲動，只讀版面尺寸
      expect(await frame.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0)
    }
    await expect(page.getByText(/本次扣點：US\$/)).toBeInViewport()
    await expect(page.getByRole('button', { name: /鎖定狀態/ })).toBeInViewport({ ratio: 1 })
  })

  test('M8-15 視窗 1280×800 捲到最下方的網頁搜尋後扣點：標題列仍在上方、看得到本次扣點', async ({ app, page }) => {
    await start(app)
    await page.setViewportSize({ width: 1280, height: 800 })
    const P = await openCaps(page)
    await P.getByRole('textbox', { name: '搜尋關鍵字' }).fill('咖啡')
    await page.mouse.move(600, 500)
    await page.mouse.wheel(0, 20_000)
    await expect(searchButton(P)).toBeInViewport()
    // 網頁抓取在最上面：看不到它＝真的捲下來了
    await expect(P.getByRole('heading', { name: '網頁抓取' })).not.toBeInViewport()
    await searchButton(P).click()
    await confirmCharge(page)
    await expect(P.getByRole('link', { name: /^模擬搜尋結果/ })).toHaveCount(5)
    await expect(page.getByRole('heading', { name: ITEM })).toBeInViewport()
    await expect(page.getByText(/本次扣點：US\$/)).toBeInViewport()
  })

  test('M8-16 確認扣點完成的當下離線再恢復連線：不用重新整理，餘額更新成正確數字', async ({ app, page, context }) => {
    await start(app)
    const P = await openCaps(page)
    let cut = 0
    // e2e-allow: 模擬離線（確認後那次的回應原樣交還的同時斷網；詢問費用的 428 照常放過）
    await page.route(SEARCH_RE, async (route) => {
      const resp = await route.fetch()
      if (resp.status() !== 428) {
        cut++
        await context.setOffline(true)
      }
      await route.fulfill({ response: resp })
    })
    await search(P)
    await confirmCharge(page)
    await expect(P.getByRole('link', { name: /^模擬搜尋結果/ })).toHaveCount(5)
    expect(cut).toBe(1)
    await context.setOffline(false)
    await expect(after(page, 1)).toBeVisible()
  })

  test('M8-17 Google 寄信按寄出：出現項目自己的內容確認（收件人、主旨），不是扣點確認框', async ({ app, page }) => {
    await start(app)
    await page.goto('http://localhost:5170/')
    const F = page.frameLocator('iframe')
    await F.getByRole('tab', { name: 'Google', exact: true }).click()
    const P = F.getByRole('tabpanel', { name: 'Google' })
    await P.getByRole('textbox', { name: '收件人' }).fill('a@example.com')
    await P.getByRole('textbox', { name: '主旨' }).fill('測試主旨')
    await P.getByRole('textbox', { name: '內容' }).fill('測試內容')
    await P.getByRole('button', { name: '寄出', exact: true }).click()
    await expect(P.getByText('收件人：a@example.com')).toBeVisible()
    await expect(P.getByText('主旨：測試主旨')).toBeVisible()
    await expect(P.getByRole('button', { name: '確認送出' })).toBeVisible()
    await expect(chargeDialog(page)).toHaveCount(0)
  })

  // 框開著不按，等它自己關閉（真的等 60 秒，不改時鐘）。等待期間只用 locator 斷言：page.evaluate 會被當成使用者操作
  async function waitAutoClose(page) {
    const dialog = chargeDialog(page)
    await expect(dialog).toBeVisible()
    const opened = Date.now()
    await expect(dialog).toBeHidden({ timeout: 75_000 })
    expect(Date.now() - opened, '不該提早關閉').toBeGreaterThan(55_000)
    await expect(page.getByText(TIMED_OUT)).toBeVisible()
  }

  test('M8-18 框放著 60 秒不按：自動關閉並說明沒有扣點，餘額不變；再按搜尋又跳框、說明消失', async ({ app, page }) => {
    test.setTimeout(150_000)
    await start(app)
    const P = await openCaps(page)
    await search(P)
    await waitAutoClose(page)
    await expect(page.getByText(START_BALANCE, { exact: true })).toBeVisible()
    expect(settleLines(srv)).toEqual([])
    await searchButton(P).click()
    await expect(chargeDialog(page)).toBeVisible()
    await expect(page.getByText(TIMED_OUT)).toBeHidden()
  })

  test('M8-19 取消 2 次後讓框逾時自動關閉，再按搜尋仍會跳框（自動關閉不算取消）', async ({ app, page }) => {
    test.setTimeout(150_000)
    await start(app)
    const P = await openCaps(page)
    await search(P)
    await cancelCharge(page)
    await searchButton(P).click()
    await cancelCharge(page)
    await searchButton(P).click()
    await waitAutoClose(page)
    await searchButton(P).click()
    await expect(chargeDialog(page)).toBeVisible()
    await expect(page.getByText(BLOCKED)).toBeHidden()
  })
})
