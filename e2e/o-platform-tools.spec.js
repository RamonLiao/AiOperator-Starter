// 平台工具（chat_tools 範例）。測案：e2e/scenarios/platform-tools.md（一列一個 test，標題以編號開頭）。
// 模型用測試的假模型；「通訊錄裡有沒有」以假模型收到的工具結果判斷。只看畫面上的角色與文字。
import path from 'node:path'
import { test, expect } from './fixtures/base.js'
import { writeLocalConfig } from './fixtures/fake-llm.js'
import { startFakeToolLlm } from './fixtures/fake-llm-tools.js'

const ITEM = 'chat_tools'
const URL_HOME = 'http://localhost:5170/'
const CHAT_RE = /\/v1\/vendor\/chat_tools\/chat$/
const BLOCKED = '已連續取消 3 次，重新整理頁面後再試'
const SAVED = (name) => `✓ 已完成：存進通訊錄（${name}）。已存 1 張`
const CANCELLED = (name) => `已取消：存進通訊錄（${name}）（沒有執行）`
const READ_DONE = '✓ 已完成：讀名片照片。讀到 1／1 張'
const NOT_SURE = '還不確定有沒有完成，請按「繼續」查結果，先不要重新整理。'
const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhWpcoAAAAABJRU5ErkJggg==',
  'base64',
)
const photo = (name = 'card.png') => ({ name, mimeType: 'image/png', buffer: PNG })

let llm
let cleanup
test.beforeEach(async ({ app, page }) => {
  llm = await startFakeToolLlm()
  cleanup = writeLocalConfig(path.join(app.dir, ITEM), { upstream: llm })
  await app.start('preview', ITEM)
  await page.goto(URL_HOME)
})
test.afterEach(async () => {
  cleanup?.()
  await llm?.close()
})

const frame = (page) => page.frameLocator('iframe')
const saveDialog = (page) => page.getByRole('dialog', { name: '確認存進通訊錄' })
const readDialog = (page) => page.getByRole('dialog', { name: '確認讀取名片照片' })
const rememberBox = (page) => readDialog(page).getByRole('checkbox', { name: '這個頁面不再詢問' })
const line = (page, text) => frame(page).getByText(text, { exact: true })
const sendButton = (page) => frame(page).getByRole('button', { name: '送出', exact: true })

async function say(page, text) {
  await frame(page).getByRole('textbox', { name: '訊息' }).fill(text)
  await sendButton(page).click()
}

// 框剛出現的瞬間按「確認」不生效，所以重試到框關閉為止
async function confirm(dialog, { double = false } = {}) {
  await expect(dialog).toBeVisible()
  const button = dialog.getByRole('button', { name: /^確認/ })
  await expect(async () => {
    if (await dialog.isVisible()) await button.click({ clickCount: double ? 2 : 1, timeout: 2000 })
    await expect(dialog).toBeHidden({ timeout: 500 })
  }).toPass({ timeout: 10_000 })
}

async function cancel(dialog) {
  await dialog.getByRole('button', { name: '取消' }).click()
  await expect(dialog).toBeHidden()
}

// 再送一次「查通訊錄」，回傳模型收到的通訊錄裡的姓名
async function contactNames(page) {
  const lists = () => llm.results.filter((r) => r.name === 'aip_card_list')
  const before = lists().length
  await say(page, '查通訊錄')
  await expect.poll(() => lists().length).toBe(before + 1)
  const result = JSON.parse(lists().at(-1).output)
  expect(result.ok).toBe(true)
  return result.data.rows.map((row) => row['姓名'])
}
const countOf = (names, name) => names.filter((n) => n === name).length

async function attach(page, files) {
  const chooser = page.waitForEvent('filechooser')
  await frame(page).getByRole('button', { name: /^名片照片/ }).click()
  await (await chooser).setFiles(files)
}
async function sendPhoto(page) {
  await attach(page, photo())
  await sendButton(page).click()
}
// 勾「這個頁面不再詢問」讀一次照片
async function readAndRemember(page) {
  await sendPhoto(page)
  await rememberBox(page).check()
  await confirm(readDialog(page))
  await expect(line(page, READ_DONE)).toHaveCount(1)
}

// 按確認後那次回應遺失：後端照常執行，瀏覽器收不到。只斷一次
async function loseConfirmResponse(page) {
  const state = { lost: 0 }
  // e2e-allow: 模擬斷線（只丟掉確認後那次的回應，不改內容；其他請求照常）
  await page.route(CHAT_RE, async (route) => {
    if (state.lost || !route.request().postDataJSON()?.resume) return route.continue()
    await route.fetch()
    state.lost++
    return route.abort('connectionreset')
  })
  return state
}

test('P1 查通訊錄：不跳確認框，對話中有一行「已完成」的結果', async ({ page }) => {
  await say(page, '查通訊錄')
  await expect(line(page, '✓ 已完成：讀通訊錄')).toBeVisible()
  await expect(line(page, '（假模型）收到工具結果。')).toBeVisible()
  await expect(page.getByRole('dialog')).toHaveCount(0)
})

test('P2 存資料跳框：標題、四個欄位、示範資料字樣，預設焦點在「取消」', async ({ page }) => {
  await say(page, '存：王小明')
  const dialog = saveDialog(page)
  await expect(dialog.getByRole('heading', { name: '確認存進通訊錄' })).toBeVisible()
  for (const label of ['姓名', '公司', '電話', '電子郵件']) {
    await expect(dialog.getByRole('term').filter({ hasText: new RegExp(`^${label}$`) })).toBeVisible()
  }
  for (const value of ['王小明', '測試股份有限公司', '02-1234-5678', 'test@example.com']) {
    await expect(dialog.getByRole('definition').filter({ hasText: value })).toBeVisible()
  }
  await expect(dialog.getByText(/示範資料$/).first()).toBeVisible()
  await expect(dialog.getByRole('button', { name: '取消' })).toBeFocused()
})

test('P3 按確認：框關閉、看得到已完成與姓名；查通訊錄有這個人', async ({ page }) => {
  await say(page, '存：王小明')
  await confirm(saveDialog(page))
  await expect(line(page, SAVED('王小明'))).toBeVisible()
  expect(countOf(await contactNames(page), '王小明')).toBe(1)
})

test('P4 按取消：顯示已取消、沒有執行；查通訊錄沒有這個人', async ({ page }) => {
  await say(page, '存：王小明')
  await cancel(saveDialog(page))
  await expect(line(page, CANCELLED('王小明'))).toBeVisible()
  expect(countOf(await contactNames(page), '王小明')).toBe(0)
})

test('P5 框開著按 Esc：等同取消', async ({ page }) => {
  await say(page, '存：王小明')
  await expect(saveDialog(page).getByRole('button', { name: '取消' })).toBeFocused()
  await page.keyboard.press('Escape')
  await expect(saveDialog(page)).toBeHidden()
  await expect(line(page, CANCELLED('王小明'))).toBeVisible()
  expect(countOf(await contactNames(page), '王小明')).toBe(0)
})

test('P6 框剛出現就立刻點確認：不會存、框還在；之後再按才存', async ({ page }) => {
  let confirms = 0
  page.on('request', (r) => CHAT_RE.test(r.url()) && r.postDataJSON()?.resume && confirms++)
  await say(page, '存：王小明')
  const dialog = saveDialog(page)
  await dialog.waitFor()
  // 用滑鼠按在按鈕位置上：就算按鈕暫時停用，也不會像 locator.click 那樣等到可按才按
  const at = await dialog.getByRole('button', { name: /^確認/ }).boundingBox()
  await page.mouse.click(at.x + at.width / 2, at.y + at.height / 2)
  await expect(dialog).toBeVisible()
  expect(confirms, '太早的點擊不應送出確認').toBe(0)
  await expect(line(page, SAVED('王小明'))).toHaveCount(0)
  await confirm(dialog)
  await expect(line(page, SAVED('王小明'))).toBeVisible()
  expect(confirms).toBe(1)
})

test('P7 連點確認兩下：只存一筆', async ({ page }) => {
  await say(page, '存：王小明')
  await confirm(saveDialog(page), { double: true })
  await expect(line(page, SAVED('王小明'))).toBeVisible()
  expect(countOf(await contactNames(page), '王小明')).toBe(1)
})

test('P8 存兩張：取消第一個、確認第二個，通訊錄只多第二個', async ({ page }) => {
  await say(page, '存兩張')
  const dialog = saveDialog(page)
  await expect(dialog.getByRole('definition').filter({ hasText: '甲先生' })).toBeVisible()
  await dialog.getByRole('button', { name: '取消' }).click()
  await expect(dialog.getByRole('definition').filter({ hasText: '乙小姐' })).toBeVisible()
  await confirm(dialog)
  await expect(line(page, CANCELLED('甲先生'))).toHaveCount(1)
  await expect(line(page, SAVED('乙小姐'))).toHaveCount(1)
  const names = await contactNames(page)
  expect(countOf(names, '甲先生')).toBe(0)
  expect(countOf(names, '乙小姐')).toBe(1)
})

test('P9 只附照片送出：看得到檔名、框寫約扣點數與張數；確認後已完成、頁首顯示本次扣點', async ({ page }) => {
  await attach(page, photo())
  await expect(frame(page).getByRole('list', { name: '已選的照片' })).toContainText('card.png')
  await sendButton(page).click()
  await expect(readDialog(page)).toContainText('要讀 1 張名片照片')
  await expect(readDialog(page)).toContainText('約扣 1 點')
  await confirm(readDialog(page))
  await expect(line(page, READ_DONE)).toBeVisible()
  await expect(page.getByText(/本次扣點：1 點/)).toBeVisible()
})

test('P10 勾「這個頁面不再詢問」後再附一張：不跳框，仍顯示本次扣點', async ({ page }) => {
  await readAndRemember(page)
  await sendPhoto(page)
  await expect(line(page, READ_DONE)).toHaveCount(2)
  await expect(page.getByRole('dialog')).toHaveCount(0)
  await expect(page.getByText(/本次扣點：1 點.*本頁累計 2 點/)).toBeVisible()
})

test('P11 勾不再詢問後重新整理：再附一張又會跳框', async ({ page }) => {
  await readAndRemember(page)
  await page.reload()
  await sendPhoto(page)
  await expect(readDialog(page)).toBeVisible()
  await expect(rememberBox(page)).not.toBeChecked()
})

test('P12 勾不再詢問後存資料：仍要跳框', async ({ page }) => {
  await readAndRemember(page)
  await say(page, '存：王小明')
  await expect(saveDialog(page)).toBeVisible()
  await expect(line(page, SAVED('王小明'))).toHaveCount(0)
})

test('P13 附 6 張照片：明白說一次最多 5 張，不會送出', async ({ page }) => {
  await attach(page, Array.from({ length: 6 }, (_, i) => photo(`card${i + 1}.png`)))
  await expect(frame(page).getByRole('alert')).toContainText('一次最多 5 張照片，你選了 6 張')
  await expect(sendButton(page)).toBeDisabled()
  expect(llm.requests).toBe(0)
})

test('P14 附照片後按「移除」：檔名消失', async ({ page }) => {
  await attach(page, photo())
  await expect(frame(page).getByText('card.png')).toBeVisible()
  await frame(page).getByRole('button', { name: '移除 card.png' }).click()
  await expect(frame(page).getByText('card.png')).toHaveCount(0)
  await expect(sendButton(page)).toBeDisabled()
})

test('P15 框開著重新整理連續 6 次，再存仍會跳框', async ({ page }) => {
  for (let i = 1; i <= 6; i++) {
    await say(page, '存：王小明')
    await expect(saveDialog(page), `第 ${i} 次`).toBeVisible()
    await page.reload()
    await expect(saveDialog(page)).toHaveCount(0)
  }
  await say(page, '存：王小明')
  await expect(saveDialog(page)).toBeVisible()
  await expect(page.getByText(/太多/)).toHaveCount(0)
  await expect(frame(page).getByText(/太多/)).toHaveCount(0)
  await confirm(saveDialog(page))
  await expect(line(page, SAVED('王小明'))).toBeVisible()
})

test('P16 連續取消 3 次後再存：不跳框、提示重新整理；重新整理後恢復', async ({ page }) => {
  for (let i = 1; i <= 3; i++) {
    await say(page, '存：王小明')
    await cancel(saveDialog(page))
    await expect(line(page, CANCELLED('王小明'))).toHaveCount(i)
  }
  await say(page, '存：王小明')
  await expect(line(page, CANCELLED('王小明'))).toHaveCount(4)
  await expect(page.getByText(BLOCKED)).toBeVisible()
  await expect(page.getByRole('dialog')).toHaveCount(0)
  await page.reload()
  await expect(page.getByText(BLOCKED)).toBeHidden()
  await say(page, '存：王小明')
  await expect(saveDialog(page)).toBeVisible()
})

test('P17 姓名含 HTML 與看不見的字元：以純文字顯示、看不見的字元顯示 ⍰ 並有提示', async ({ page }) => {
  await say(page, '存：<b>x</b>\u202Eabc')
  const dialog = saveDialog(page)
  await expect(dialog.getByRole('definition').filter({ hasText: '<b>x</b>⍰abc' })).toBeVisible()
  await expect(dialog.getByText('內容含有看不見的特殊字元（以 ⍰ 標示）')).toBeVisible()
  await cancel(dialog)
  await expect(frame(page).getByText(/已取消：存進通訊錄（<b>x<\/b>/)).toBeVisible()
})

test('P18 按確認後斷線，恢復後按「繼續」：顯示已完成，通訊錄只多一筆', async ({ page }) => {
  const net = await loseConfirmResponse(page)
  await say(page, '存：王小明')
  await confirm(saveDialog(page))
  const resume = frame(page).getByRole('button', { name: '繼續' })
  await expect(resume).toBeVisible()
  expect(net.lost).toBe(1)
  await expect(frame(page).getByRole('alert')).toHaveText(NOT_SURE)
  await expect(line(page, SAVED('王小明'))).toHaveCount(0)
  await resume.click()
  await expect(line(page, SAVED('王小明'))).toHaveCount(1)
  await expect(resume).toHaveCount(0)
  expect(countOf(await contactNames(page), '王小明')).toBe(1)
})

test('P19 按確認後斷線，恢復後直接送新訊息：先顯示上一筆結果再回新訊息，通訊錄只多一筆', async ({ page }) => {
  const net = await loseConfirmResponse(page)
  await say(page, '存：王小明')
  await confirm(saveDialog(page))
  await expect(frame(page).getByRole('button', { name: '繼續' })).toBeVisible()
  expect(net.lost).toBe(1)
  await say(page, '你好')
  await expect(line(page, '（假模型）你說：你好')).toBeVisible()
  await expect(line(page, SAVED('王小明'))).toHaveCount(1)
  const items = await frame(page).getByRole('listitem').allInnerTexts()
  const at = (text) => items.findIndex((t) => t.includes(text))
  expect(at(SAVED('王小明'))).toBeGreaterThan(-1)
  expect(at(SAVED('王小明'))).toBeLessThan(at('（假模型）你說：你好'))
  expect(countOf(await contactNames(page), '王小明')).toBe(1)
})

test('P20 寄信：中文說明本機沒有這個功能，畫面沒有英文代碼', async ({ page }) => {
  await say(page, '寄信')
  await expect(frame(page).getByText(/沒有完成：.*本機預覽沒有這個工具的示範資料/)).toBeVisible()
  await expect(line(page, '（假模型）收到工具結果。')).toBeVisible()
  await expect(page.getByRole('dialog')).toHaveCount(0)
  // 代碼的樣子：底線連接的小寫字（demo_only、aip_card_export_sheet…）
  await expect(frame(page).getByRole('list').first()).not.toContainText(/[a-z]+_[a-z_]+/)
  await expect(frame(page).getByRole('alert')).toHaveCount(0)
})

test('P21 360 寬：框在畫面內，兩顆按鈕看得到、按得到', async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 640 })
  await say(page, '存：王小明')
  const dialog = saveDialog(page)
  await expect(dialog).toBeInViewport({ ratio: 1 })
  const no = dialog.getByRole('button', { name: '取消' })
  await expect(no).toBeInViewport({ ratio: 1 })
  await expect(dialog.getByRole('button', { name: /^確認/ })).toBeInViewport({ ratio: 1 })
  await no.click({ trial: true })
  await confirm(dialog)
  await expect(line(page, SAVED('王小明'))).toBeVisible()
})

test('P22 568×320：打開時看得到姓名，捲動後按得到按鈕', async ({ page }) => {
  await page.setViewportSize({ width: 568, height: 320 })
  await say(page, '存：王小明')
  const dialog = saveDialog(page)
  await expect(dialog.getByRole('definition').filter({ hasText: '王小明' })).toBeInViewport({ ratio: 1 })
  const box = await dialog.boundingBox()
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
  await page.mouse.wheel(0, 2000)
  const no = dialog.getByRole('button', { name: '取消' })
  await expect(no).toBeInViewport({ ratio: 1 })
  await expect(dialog.getByRole('button', { name: /^確認/ })).toBeInViewport({ ratio: 1 })
  await no.click({ trial: true })
  await confirm(dialog)
  await expect(line(page, SAVED('王小明'))).toBeVisible()
})
