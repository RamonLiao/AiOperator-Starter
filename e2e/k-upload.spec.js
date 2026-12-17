import fs from 'node:fs'
import path from 'node:path'
import { test, expect } from './fixtures/base.js'
import { sha256, writeRandomFile, tmpDir, startThrottleProxy } from './fixtures/upload.js'

const ITEM = 'file_inbox'
const MIB = 1024 * 1024

// ---- 共用操作（全部走使用者看得到的畫面）----
const frameOf = (page) => page.frameLocator('iframe')

// 開頁並等到「已保存的檔案」區載入完（不再是「載入中…」）
async function openPage(page, url) {
  await page.goto(url)
  const f = frameOf(page)
  await expect(f.getByRole('heading', { name: '已保存的檔案' })).toBeVisible()
  await expect(f.getByText('載入中…')).toHaveCount(0)
  return f
}

const choose = (f, file) => f.locator('input[type=file]').setInputFiles(file) // 「選擇檔案」按鈕背後的 file input，使用者看不到，只能這樣餵檔
const memFile = (name, content = 'hello') => ({ name, mimeType: 'application/octet-stream', buffer: Buffer.from(content) })
const uploadBtn = (f) => f.getByRole('button', { name: '上傳', exact: true })
const saveBtn = (f) => f.getByRole('button', { name: '保存', exact: true })
const fingerprint = (f) => f.getByRole('textbox', { name: '檔案指紋（SHA-256）' })
const nameBox = (f) => f.getByRole('textbox', { name: '保存的檔名' })
const unsavedItems = (f) => f.getByRole('listitem').filter({ hasText: '到期時間' })
const savedItems = (f) => f.getByRole('listitem').filter({ hasText: '建立時間' })

// 選檔 → 按上傳 → 等到「檔案資訊」出現且指紋算好（保存鈕可按）
async function uploadFile(f, file, { timeout = 30_000 } = {}) {
  await choose(f, file)
  await uploadBtn(f).click()
  await expect(fingerprint(f)).toBeVisible({ timeout })
  await expect(saveBtn(f)).toBeEnabled({ timeout })
}

async function saveCurrent(f) {
  await saveBtn(f).click()
  await expect(f.getByRole('status').filter({ hasText: '已保存' })).toBeVisible()
}

// 瀏覽器原生對話框一律記錄下來（K7 要求不得出現）
function watchDialogs(page) {
  const seen = []
  page.on('dialog', (d) => (seen.push(d.message()), d.dismiss()))
  return seen
}

let proxy
let tmp
test.beforeEach(async ({ app }) => {
  tmp = tmpDir()
  await app.start('preview', ITEM)
})
test.afterEach(async () => {
  if (proxy) await proxy.close()
  proxy = null
  fs.rmSync(tmp, { recursive: true, force: true })
})

test.describe('K 檔案上傳範例 file_inbox', () => {
  test('K1 上傳小檔：檔案資訊的檔名、大小、SHA-256 正確，說明未保存與 3 天後刪除', async ({ page }) => {
    const f = await openPage(page, 'http://localhost:5170/')
    const buf = Buffer.from('K1 內容 hello')
    await uploadFile(f, { name: 'k1.txt', mimeType: 'text/plain', buffer: buf })
    await expect(f.getByRole('heading', { name: '步驟二 檔案資訊' })).toBeVisible()
    await expect(f.getByRole('definition').filter({ hasText: /^k1\.txt$/ })).toBeVisible()
    await expect(f.getByRole('definition').filter({ hasText: `${buf.length} 位元組` })).toBeVisible()
    await expect(fingerprint(f)).toHaveValue(sha256(buf))
    await expect(f.getByRole('status').filter({ hasText: '還沒保存' })).toContainText('3 天後會自動刪除')
    await expect(saveBtn(f)).toBeEnabled()
    await expect(f.getByRole('button', { name: '不保存，刪除「k1.txt」' })).toBeEnabled()
  })

  test('K2 剛好 50 MiB：過程百分比 1–99 至少兩個且不倒退，完成後指紋與本機相同', async ({ page }) => {
    proxy = await startThrottleProxy({ rate: 8 * MIB })
    const { file, sha256: want } = writeRandomFile(tmp, 'exact.bin', 50 * MIB)
    expect(fs.statSync(file).size).toBe(52428800)
    const f = await openPage(page, proxy.url)
    await choose(f, file)
    await uploadBtn(f).click()
    const seen = []
    await expect
      .poll(
        async () => {
          const t = await f.getByRole('status').filter({ hasText: '%' }).textContent({ timeout: 500 }).catch(() => null)
          const m = t && t.match(/（(\d+)%）/)
          if (m) seen.push(Number(m[1]))
          return new Set(seen.filter((n) => n >= 1 && n <= 99)).size
        },
        { timeout: 60_000, intervals: [50] },
      )
      .toBeGreaterThanOrEqual(2)
    for (let i = 1; i < seen.length; i++) expect(seen[i], `百分比倒退：${seen}`).toBeGreaterThanOrEqual(seen[i - 1])
    await expect(fingerprint(f)).toBeVisible({ timeout: 60_000 })
    await expect(fingerprint(f)).toHaveValue(want)
  })

  test('K3 超過 50 MiB 一位元組、空檔：選檔當下就有錯誤，上傳不可按，沒有送出上傳請求', async ({ page }) => {
    const { file: big } = writeRandomFile(tmp, 'big.bin', 50 * MIB + 1)
    expect(fs.statSync(big).size).toBe(52428801)
    const posts = []
    page.on('request', (r) => r.method() !== 'GET' && posts.push(r.url()))
    const f = await openPage(page, 'http://localhost:5170/')
    await choose(f, big)
    await expect(f.getByRole('alert')).toHaveText('檔案超過 50 MB，請縮小後再試。')
    await expect(uploadBtn(f)).toBeDisabled()
    await choose(f, memFile('empty.txt', ''))
    await expect(f.getByRole('alert')).toHaveText('檔案是空的，請選擇有內容的檔案。')
    await expect(uploadBtn(f)).toBeDisabled()
    expect(posts).toEqual([])
  })

  test('K4 保存後清單有該檔並標示剛保存；重新整理後仍在', async ({ page }) => {
    const f = await openPage(page, 'http://localhost:5170/')
    await uploadFile(f, memFile('k4.txt'))
    await saveCurrent(f)
    await expect(savedItems(f).filter({ hasText: 'k4.txt' })).toContainText('剛保存')
    await page.reload()
    await expect(f.getByRole('heading', { name: '已保存的檔案' })).toBeVisible()
    await expect(savedItems(f).filter({ hasText: 'k4.txt' })).toHaveCount(1)
  })

  test('K5 上傳不保存直接重新整理：尚未保存清單列出該檔，在那裡按保存後移到已保存', async ({ page }) => {
    const f = await openPage(page, 'http://localhost:5170/')
    await uploadFile(f, memFile('k5.txt'))
    await page.reload()
    const row = unsavedItems(f).filter({ hasText: 'k5.txt' })
    await expect(row).toHaveCount(1)
    await expect(row).toContainText('到期時間：')
    await f.getByRole('button', { name: '保存「k5.txt」' }).click()
    await expect(savedItems(f).filter({ hasText: 'k5.txt' })).toHaveCount(1)
    await expect(unsavedItems(f)).toHaveCount(0)
    await expect(f.getByRole('heading', { name: '尚未保存的檔案' })).toHaveCount(0)
  })

  test('K6 尚未保存的檔案按刪除：取消時還在，確認後消失且重新整理也不再出現', async ({ page }) => {
    const f = await openPage(page, 'http://localhost:5170/')
    await uploadFile(f, memFile('k6.txt'))
    await page.reload()
    const row = unsavedItems(f).filter({ hasText: 'k6.txt' })
    await expect(row).toHaveCount(1)
    await f.getByRole('button', { name: '刪除「k6.txt」' }).click()
    await f.getByRole('button', { name: '取消刪除「k6.txt」' }).click()
    await expect(row).toHaveCount(1)
    await expect(f.getByRole('button', { name: '刪除「k6.txt」' })).toBeVisible() // 回到未確認狀態
    await f.getByRole('button', { name: '刪除「k6.txt」' }).click()
    await f.getByRole('button', { name: '確定刪除「k6.txt」' }).click()
    await expect(row).toHaveCount(0)
    await page.reload()
    await expect(f.getByRole('heading', { name: '已保存的檔案' })).toBeVisible()
    await expect(f.getByText('k6.txt')).toHaveCount(0)
  })

  test('K7 已保存的檔案刪除並確認：從清單消失、重新整理仍不在、沒有原生對話框', async ({ page }) => {
    const dialogs = watchDialogs(page)
    const f = await openPage(page, 'http://localhost:5170/')
    await uploadFile(f, memFile('k7.txt'))
    await saveCurrent(f)
    await f.getByRole('button', { name: '刪除「k7.txt」' }).click()
    await f.getByRole('button', { name: '確定刪除「k7.txt」' }).click()
    await expect(savedItems(f)).toHaveCount(0)
    await page.reload()
    await expect(f.getByRole('heading', { name: '已保存的檔案' })).toBeVisible()
    await expect(f.getByText('還沒有保存的檔案')).toBeVisible()
    await expect(f.getByText('k7.txt')).toHaveCount(0)
    expect(dialogs).toEqual([])
  })

  test('K8 同名保存：第一次提示已有同名檔案、原檔還在；改名後保存成功，清單兩筆都在', async ({ page }) => {
    const f = await openPage(page, 'http://localhost:5170/')
    await uploadFile(f, memFile('k8.txt', 'one'))
    await saveCurrent(f)
    await uploadFile(f, memFile('k8.txt', 'two'))
    await saveBtn(f).click()
    await expect(f.getByRole('alert')).toHaveText('已經有同名的檔案，請換一個檔名再保存。')
    await expect(savedItems(f).filter({ hasText: 'k8.txt' })).toHaveCount(1) // 原檔沒有不見
    await expect(nameBox(f)).toHaveValue('k8.txt') // 待保存的檔案也還在
    await nameBox(f).fill('k8-改名.txt')
    await saveCurrent(f)
    await expect(savedItems(f)).toHaveCount(2)
    await expect(savedItems(f).filter({ hasText: 'k8.txt' })).toHaveCount(1)
    await expect(savedItems(f).filter({ hasText: 'k8-改名.txt' })).toHaveCount(1)
  })

  test('K9 連點保存兩下：只保存一次，清單只多一筆，沒有錯誤訊息', async ({ page }) => {
    const f = await openPage(page, 'http://localhost:5170/')
    await uploadFile(f, memFile('k9.txt'))
    await saveBtn(f).click({ clickCount: 2 })
    await expect(f.getByRole('status').filter({ hasText: '已保存' })).toBeVisible()
    await expect(savedItems(f)).toHaveCount(1)
    await expect(f.getByRole('alert')).toHaveCount(0)
    await page.reload()
    await expect(savedItems(f)).toHaveCount(1)
  })

  test('K10 上傳途中取消，再傳小檔：顯示已取消、第二個檔成功、重新整理後未保存只有第二個', async ({ page }) => {
    proxy = await startThrottleProxy({ rate: 300_000 })
    const { file } = writeRandomFile(tmp, 'slow.bin', 3 * MIB)
    const f = await openPage(page, proxy.url)
    await choose(f, file)
    await uploadBtn(f).click()
    await expect(f.getByRole('progressbar', { name: '上傳進度' })).toBeVisible()
    await f.getByRole('button', { name: '取消上傳' }).click()
    await expect(f.getByRole('alert')).toHaveText('已取消上傳。')
    await expect(f.getByRole('progressbar')).toHaveCount(0)
    await uploadFile(f, memFile('k10-second.txt'))
    await page.reload()
    await expect(unsavedItems(f)).toHaveCount(1)
    await expect(unsavedItems(f)).toContainText('k10-second.txt')
    await expect(f.getByText('slow.bin')).toHaveCount(0)
  })

  test('K11 上傳途中斷線：顯示網路連線中斷、不卡在上傳中；連線恢復後重傳成功', async ({ page }) => {
    proxy = await startThrottleProxy({ rate: 300_000 })
    const { file } = writeRandomFile(tmp, 'cut.bin', 3 * MIB)
    const f = await openPage(page, proxy.url)
    await choose(f, file)
    await uploadBtn(f).click()
    await expect(f.getByRole('progressbar', { name: '上傳進度' })).toBeVisible()
    proxy.cut()
    await expect(f.getByRole('alert')).toContainText('網路連線中斷')
    await expect(f.getByRole('progressbar')).toHaveCount(0)
    await expect(f.getByRole('button', { name: '上傳中…' })).toHaveCount(0)
    proxy.restore()
    proxy.setRate(200 * MIB)
    await uploadFile(f, file)
    await expect(f.getByRole('alert')).toHaveCount(0)
  })

  test('K12 上傳途中重新整理，載入後立刻上傳小檔：成功、沒有請稍後再試', async ({ page }) => {
    proxy = await startThrottleProxy({ rate: 300_000 })
    const { file } = writeRandomFile(tmp, 'reload.bin', 3 * MIB)
    const f = await openPage(page, proxy.url)
    await choose(f, file)
    await uploadBtn(f).click()
    await expect(f.getByRole('progressbar', { name: '上傳進度' })).toBeVisible()
    await page.reload()
    await expect(f.getByRole('heading', { name: '已保存的檔案' })).toBeVisible()
    await uploadFile(f, memFile('k12-small.txt'))
    await expect(f.getByRole('alert')).toHaveCount(0)
    await expect(f.getByText('請稍後再試')).toHaveCount(0)
  })

  test('K13 中文、NFD 組合字、300 字加 .txt、無副檔名的檔名都能上傳', async ({ page }) => {
    const f = await openPage(page, 'http://localhost:5170/')
    const names = ['中文報表檔案.txt', 'Café-résumé.txt', '字'.repeat(300) + '.txt', 'README']
    for (const name of names) {
      await uploadFile(f, memFile(name))
      const shown = await nameBox(f).inputValue()
      const want = name.normalize('NFC')
      if (name.length > 255) {
        // 超長檔名：畫面上可以被縮短，但必須保留 .txt 結尾與開頭的字
        expect(shown.length).toBeLessThanOrEqual(255)
        expect(want.startsWith(shown.slice(0, 100))).toBe(true)
      } else {
        expect(shown.normalize('NFC'), `${name.slice(0, 12)} 顯示的檔名`).toBe(want)
      }
      expect(shown).not.toContain('�')
      if (name.endsWith('.txt')) expect(shown.endsWith('.txt')).toBe(true)
      await expect(f.getByRole('definition').filter({ hasText: name.normalize('NFC').slice(0, 6) }).first()).toBeVisible()
    }
    // 組合字：畫面上的清單項目要看得到 NFC 形式的字（Café-résumé）
    await expect(unsavedItems(f).filter({ hasText: 'Café-résumé.txt'.normalize('NFC') }).or(unsavedItems(f).filter({ hasText: 'Café-résumé.txt' }))).toHaveCount(1)
  })

  test('K14 保存檔名：清空不能保存；含 / 有錯誤且沒存；超過 255 字有提示不截斷', async ({ page }) => {
    const f = await openPage(page, 'http://localhost:5170/')
    await uploadFile(f, memFile('k14.txt'))
    await nameBox(f).fill('')
    await expect(saveBtn(f)).toBeDisabled()
    await expect(f.getByText('檔名不能留空')).toBeVisible()
    await nameBox(f).fill('a/b.txt')
    await saveBtn(f).click()
    await expect(f.getByRole('alert')).toContainText('檔名不能包含 / 或 \\')
    await expect(savedItems(f)).toHaveCount(0)
    const long = 'x'.repeat(256)
    await nameBox(f).fill(long)
    await expect(saveBtn(f)).toBeDisabled()
    await expect(f.getByText('檔名最多 255 個字，目前 256 個字')).toBeVisible()
    await expect(nameBox(f)).toHaveValue(long) // 沒有被悄悄截斷
    await expect(savedItems(f)).toHaveCount(0)
    await page.reload()
    await expect(f.getByRole('heading', { name: '已保存的檔案' })).toBeVisible()
    await expect(savedItems(f)).toHaveCount(0) // 什麼都沒存下
  })

  test('K15 375px 寬、200 字無空白檔名走完 上傳 → 保存 → 看清單：按鈕按得到、沒有橫向捲動', async ({ page }) => {
    await page.setViewportSize({ width: 375, height: 800 })
    const name = '長'.repeat(196) + '.txt'
    const f = await openPage(page, 'http://localhost:5170/')
    // e2e-allow: 橫向捲動只能量 scrollWidth（使用者看到的是捲軸，沒有對應的可及性查詢）
    const overflow = async () => ({
      // e2e-allow: 量橫向捲動（外層頁面）
      outer: await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth),
      // e2e-allow: 量橫向捲動（工具頁 iframe 內）
      inner: await f.locator('html').evaluate((el) => el.scrollWidth - el.clientWidth),
    })
    await uploadFile(f, memFile(name))
    expect(await overflow()).toEqual({ outer: 0, inner: 0 })
    await saveCurrent(f)
    await expect(savedItems(f)).toHaveCount(1)
    expect(await overflow()).toEqual({ outer: 0, inner: 0 })
    // 清單裡的按鈕也要按得到
    await f.getByRole('button', { name: `刪除「${name}」` }).click()
    await expect(f.getByRole('button', { name: `確定刪除「${name}」` })).toBeVisible()
    await f.getByRole('button', { name: `取消刪除「${name}」` }).click()
    await expect(f.getByRole('button', { name: `刪除「${name}」` })).toBeVisible()
    expect(await overflow()).toEqual({ outer: 0, inner: 0 })
  })

  test('K16 只用鍵盤完成 上傳 → 保存，上傳與保存後焦點不會掉回頁面開頭', async ({ page, browserName }) => {
    const f = await openPage(page, 'http://localhost:5170/')
    // macOS 的 WebKit 預設 Tab 不會停在按鈕上（要 Option+Tab，等同 Safari 的預設行為），其他引擎用 Tab
    const TAB = browserName === 'webkit' ? 'Alt+Tab' : 'Tab'
    // e2e-allow: 焦點位置只能問 document.activeElement
    const focused = (loc) => loc.evaluate((el) => el === el.ownerDocument.activeElement).catch(() => false)
    const tabTo = async (loc, max = 20) => {
      for (let i = 0; i < max; i++) {
        if (await focused(loc)) return
        await page.keyboard.press(TAB)
      }
      throw new Error('用 Tab 走不到目標按鈕')
    }
    // e2e-allow: 判斷焦點是否掉到 body（頁面開頭）
    const onBody = async () => ({
      // e2e-allow: 取焦點（外層）
      outer: await page.evaluate(() => document.activeElement === document.body),
      // e2e-allow: 取焦點（iframe 內）
      inner: await f.locator('html').evaluate((el) => el.ownerDocument.activeElement === el.ownerDocument.body),
    })
    // Enter 偶爾在焦點剛到按鈕時沒觸發選檔視窗（約 1/15）；整段（走到按鈕 → Enter）重試，仍是純鍵盤操作
    await expect(async () => {
      await tabTo(f.getByRole('button', { name: '選擇檔案' }))
      const [chooser] = await Promise.all([page.waitForEvent('filechooser', { timeout: 2_000 }), page.keyboard.press('Enter')])
      await chooser.setFiles(memFile('k16.txt'))
    }).toPass({ timeout: 20_000 })
    await expect(uploadBtn(f)).toBeEnabled()
    await tabTo(uploadBtn(f))
    await page.keyboard.press('Enter')
    await expect(fingerprint(f)).toBeVisible()
    await expect(saveBtn(f)).toBeEnabled()
    const afterUpload = await onBody()
    expect(afterUpload, '上傳完成後焦點不該掉回頁面開頭').toEqual({ outer: false, inner: false })
    await tabTo(saveBtn(f))
    await page.keyboard.press('Enter')
    await expect(savedItems(f).filter({ hasText: 'k16.txt' })).toHaveCount(1)
    expect(await onBody(), '保存後焦點不該掉回頁面開頭').toEqual({ outer: false, inner: false })
  })

  test('K17 兩個分頁都列為未保存，分頁一刪除後分頁二按保存：說明檔案已不存在、清單更新、仍可上傳', async ({ page, context }) => {
    const f1 = await openPage(page, 'http://localhost:5170/')
    await uploadFile(f1, memFile('k17.txt'))
    const page2 = await context.newPage()
    const f2 = await openPage(page2, 'http://localhost:5170/')
    await expect(unsavedItems(f2).filter({ hasText: 'k17.txt' })).toHaveCount(1)
    await f1.getByRole('button', { name: '不保存，刪除「k17.txt」' }).click()
    await f1.getByRole('button', { name: '確定刪除「k17.txt」' }).click()
    await expect(f1.getByRole('heading', { name: '步驟二 檔案資訊' })).toHaveCount(0)
    await f2.getByRole('button', { name: '保存「k17.txt」' }).click()
    await expect(f2.getByRole('alert')).toContainText('不存在')
    await expect(unsavedItems(f2).filter({ hasText: 'k17.txt' })).toHaveCount(0)
    await uploadFile(f2, memFile('k17-after.txt'))
    await saveCurrent(f2)
    await expect(savedItems(f2).filter({ hasText: 'k17-after.txt' })).toHaveCount(1)
  })
})
