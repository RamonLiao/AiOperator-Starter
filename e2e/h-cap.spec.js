import path from 'node:path'
import { test, expect, START_BALANCE } from './fixtures/base.js'
import { startFakeLlm, writeLocalConfig } from './fixtures/fake-llm.js'
import { chargeDialog, confirmCharge, cancelCharge } from './fixtures/charge.js'

const NOTE = 'e2e 的記事'
const NO_CHARGE_UNAVAILABLE = '摘要服務暫時無法使用，這次不會扣點。請稍後再試。'
const MAYBE_CHARGED = /可能已扣少量點數/

test.describe('H 平台能力與扣點', () => {
  let upstream
  let cleanup
  test.beforeEach(() => {
    upstream = null
    cleanup = () => {}
  })
  test.afterEach(async () => {
    cleanup()
    if (upstream) await upstream.close()
  })

  const itemDir = (app) => path.join(app.dir, 'daily_note')

  async function saveNote(page, f, url) {
    await page.goto(url)
    await f.getByPlaceholder('今天完成了什麼？').fill(NOTE)
    await f.getByRole('button', { name: '儲存', exact: true }).click()
    await expect(f.getByText('已儲存')).toBeVisible()
  }
  // 儲存一筆 → 整理摘要 → 外框開出確認扣點框
  async function openConfirm(page, f, url) {
    await saveNote(page, f, url)
    await f.getByRole('button', { name: /整理摘要/ }).click()
    await expect(chargeDialog(page)).toBeVisible()
  }
  async function summarize(page, f, url) {
    await openConfirm(page, f, url)
    await confirmCharge(page)
  }
  const settleLines = (srv) => srv.logs().split('\n').filter((l) => l.startsWith('[點數] POST /v1/vendor/daily_note/summary'))

  test('H1 沒有 cap.local.env 時不扣點，本次與終端機都顯示 US$0', async ({ app, page }) => {
    const srv = await app.start('preview', 'daily_note')
    const f = page.frameLocator('iframe')
    await summarize(page, f, srv.url)
    await expect(f.getByRole('alert')).toHaveText(NO_CHARGE_UNAVAILABLE)
    await expect(page.getByText('本次扣點：US$0（項目 US$0＋平台能力 US$0）')).toBeVisible()
    await expect(page.getByText(START_BALANCE)).toBeVisible()
    await expect.poll(() => settleLines(srv).length).toBe(1)
    expect(settleLines(srv)[0]).toContain('本次扣點 US$0')
  })

  test('H2 假上游成功時顯示摘要，本次扣點與終端機一致且點數減少', async ({ app, page }) => {
    upstream = await startFakeLlm({ text: '- 摘要第一點\n- 摘要第二點', inputTokens: 1000, outputTokens: 200 })
    cleanup = writeLocalConfig(itemDir(app), { upstream })
    const srv = await app.start('preview', 'daily_note')
    const f = page.frameLocator('iframe')
    await page.goto(srv.url)
    await expect(page.getByText(START_BALANCE)).toBeVisible()
    await summarize(page, f, srv.url)
    await expect(f.getByText('摘要第一點')).toBeVisible()
    const shown = page.getByText(/本次扣點：US\$[\d.]+（項目 US\$0\.01＋平台能力 US\$[\d.]+）/)
    await expect(shown).toBeVisible()
    const amount = (await shown.innerText()).match(/本次扣點：(US\$[\d.]+)/)[1]
    await expect.poll(() => settleLines(srv).length).toBe(1)
    expect(settleLines(srv)[0]).toContain(`本次扣點 ${amount}`)
    expect(amount).not.toBe('US$0')
    await expect(page.getByText(START_BALANCE)).toHaveCount(0)
    expect(upstream.requests).toBe(1)
  })

  test('H3 點數不足時擋下、不呼叫上游，儲存仍可用且不自動鎖定', async ({ app, page }) => {
    upstream = await startFakeLlm()
    cleanup = writeLocalConfig(itemDir(app), { upstream, balanceUsd: 0.001 })
    const srv = await app.start('preview', 'daily_note')
    const f = page.frameLocator('iframe')
    await page.goto(srv.url)
    const before = (await page.getByText(/可用餘額/).first().innerText()).trim()
    await saveNote(page, f, srv.url)
    await f.getByRole('button', { name: /整理摘要/ }).click()
    await expect(f.getByRole('alert')).toHaveText('點數不足，這次不會扣點。請先儲值後再試。')
    await expect(page.getByText('本次未扣點（點數不足）')).toBeVisible()
    await expect(chargeDialog(page)).toHaveCount(0)
    expect(upstream.requests).toBe(0)
    await expect(page.getByText(/可用餘額/).first()).toHaveText(before)
    await expect(f.getByRole('button', { name: '儲存', exact: true })).toBeEnabled()
    await expect(page.getByRole('button', { name: /鎖定狀態/ })).toContainText('關')
  })

  test('H4 整理中連點只送一筆；第二個分頁被擋下且不扣點', async ({ app, page, context }) => {
    upstream = await startFakeLlm({ hold: true })
    cleanup = writeLocalConfig(itemDir(app), { upstream })
    const srv = await app.start('preview', 'daily_note')
    const f = page.frameLocator('iframe')
    await openConfirm(page, f, srv.url)
    await confirmCharge(page, { clickCount: 2 })
    await upstream.arrived() // 上游已收到第一筆並掛住：計費工作確定還在進行中

    const page2 = await context.newPage()
    const f2 = page2.frameLocator('iframe')
    await page2.goto(srv.url)
    await expect(f2.getByPlaceholder('今天完成了什麼？')).toHaveValue(NOTE)
    await f2.getByRole('button', { name: /整理摘要/ }).click()
    await expect(f2.getByRole('alert')).toHaveText('目前有其他計費工作進行中，這次不會扣點。請稍後再試。')
    await expect(chargeDialog(page2)).toHaveCount(0)
    await expect(page2.getByText('本次未扣點（已有計費工作進行中）')).toBeVisible()

    upstream.release()
    await expect(f.getByText('完成 e2e 測試')).toBeVisible()
    expect(upstream.requests).toBe(1)
    const settled = settleLines(srv).filter((l) => !/擋|不足|進行中/.test(l))
    expect(settled).toHaveLength(1)
  })

  test('H5 假上游回 500 時訊息說可能已扣少量點數', async ({ app, page }) => {
    upstream = await startFakeLlm({ status: 500 })
    cleanup = writeLocalConfig(itemDir(app), { upstream })
    const srv = await app.start('preview', 'daily_note')
    const f = page.frameLocator('iframe')
    await summarize(page, f, srv.url)
    await expect(f.getByRole('alert')).toContainText(MAYBE_CHARGED)
  })

  test('H6 假上游回 200 但摘要為空時訊息說可能已扣少量點數，不顯示空白摘要', async ({ app, page }) => {
    upstream = await startFakeLlm({ text: '' })
    cleanup = writeLocalConfig(itemDir(app), { upstream })
    const srv = await app.start('preview', 'daily_note')
    const f = page.frameLocator('iframe')
    await summarize(page, f, srv.url)
    await expect(f.getByRole('alert')).toContainText(MAYBE_CHARGED)
    await expect(f.getByText('摘要', { exact: true })).toHaveCount(0)
    expect(upstream.requests).toBe(1)
  })

  test('H7 成功後重新整理，本次不顯示且點數維持', async ({ app, page }) => {
    upstream = await startFakeLlm()
    cleanup = writeLocalConfig(itemDir(app), { upstream })
    const srv = await app.start('preview', 'daily_note')
    const f = page.frameLocator('iframe')
    await summarize(page, f, srv.url)
    await expect(page.getByText(/本次扣點：US\$/)).toBeVisible()
    const balance = (await page.getByText(/可用餘額/).first().innerText()).trim()
    expect(balance).not.toBe(START_BALANCE)
    await page.reload()
    await expect(page.getByText(/可用餘額/).first()).toHaveText(balance)
    await expect(page.getByText(/本次(扣點|未扣點)/)).toHaveCount(0)
  })

  test('H8 確認框按取消後關閉，沒有結算行也沒有送到上游', async ({ app, page }) => {
    upstream = await startFakeLlm()
    cleanup = writeLocalConfig(itemDir(app), { upstream })
    const srv = await app.start('preview', 'daily_note')
    const f = page.frameLocator('iframe')
    await openConfirm(page, f, srv.url)
    await cancelCharge(page)
    await expect(f.getByRole('button', { name: /整理摘要/ })).toBeEnabled()
    expect(srv.logs()).not.toContain('[點數]')
    expect(upstream.requests).toBe(0)
  })

  test('H9 上游超過時限時顯示逾時訊息，整理中消失、按鈕恢復可按', async ({ app, page }) => {
    // README：端點有 cap_est_usd 時請求時限 150 秒，且沒有可調設定 → 假上游掛住不回，放寬 test 時限等它逾時
    test.setTimeout(300_000)
    upstream = await startFakeLlm({ hold: true })
    cleanup = writeLocalConfig(itemDir(app), { upstream })
    const srv = await app.start('preview', 'daily_note')
    const f = page.frameLocator('iframe')
    await summarize(page, f, srv.url)
    await upstream.arrived()
    await expect(f.getByRole('status', { name: '整理中' })).toBeVisible()
    await expect(f.getByRole('alert')).toHaveText('整理摘要逾時，這次可能已扣少量點數。請稍後再試。', { timeout: 200_000 })
    await expect(f.getByRole('status', { name: '整理中' })).toHaveCount(0)
    await expect(f.getByRole('button', { name: /整理摘要/ })).toBeEnabled()
  })

  test('H10 外框確認扣點框寫項目名稱、合計預估、目前餘額與不扣項目費說明；項目頁不顯示金額，確認前上游沒有收到請求', async ({ app, page }) => {
    upstream = await startFakeLlm()
    cleanup = writeLocalConfig(itemDir(app), { upstream })
    const srv = await app.start('preview', 'daily_note')
    const f = page.frameLocator('iframe')
    await openConfirm(page, f, srv.url)
    const dialog = chargeDialog(page)
    await expect(dialog).toContainText('daily_note')
    await expect(dialog).toContainText('約扣 US$0.0232，依實際用量計算，可能略有增減')
    await expect(dialog).toContainText('目前餘額 US$10')
    await expect(dialog).toContainText('沒有成功完成時不扣項目費')
    await expect(f.getByRole('heading', { name: '步驟二 整理成摘要' })).toBeVisible()
    await expect(f.getByText(/US\$|\d+(\.\d+)?\s*點/)).toHaveCount(0)
    expect(upstream.requests).toBe(0)
  })

  test('H11 確認框按 Esc 後關閉，沒有結算行也沒有送到上游', async ({ app, page }) => {
    upstream = await startFakeLlm({ hold: true }) // 萬一 Esc 誤送出，請求會卡在上游、畫面停在整理中，下面的正向斷言才分得出取消與送出
    cleanup = writeLocalConfig(itemDir(app), { upstream })
    const srv = await app.start('preview', 'daily_note')
    const f = page.frameLocator('iframe')
    await openConfirm(page, f, srv.url)
    await page.keyboard.press('Escape')
    await expect(chargeDialog(page)).toBeHidden()
    await expect(f.getByRole('button', { name: /整理摘要/ })).toBeEnabled()
    await expect(f.getByRole('status', { name: '整理中' })).toHaveCount(0)
    expect(srv.logs()).not.toContain('[點數]')
    expect(upstream.requests).toBe(0)
  })

  test('H12 360×640 開確認框，兩顆按鈕不用捲動就完整在可視範圍內', async ({ app, page }) => {
    upstream = await startFakeLlm()
    cleanup = writeLocalConfig(itemDir(app), { upstream })
    const srv = await app.start('preview', 'daily_note')
    const f = page.frameLocator('iframe')
    await page.setViewportSize({ width: 360, height: 640 })
    await openConfirm(page, f, srv.url)
    await expect(chargeDialog(page).getByRole('button', { name: '確認扣點' })).toBeInViewport({ ratio: 1 })
    await expect(chargeDialog(page).getByRole('button', { name: '取消' })).toBeInViewport({ ratio: 1 })
  })

  test('H13 送出後完成前有「整理中」指示，完成顯示摘要後消失', async ({ app, page }) => {
    upstream = await startFakeLlm({ hold: true })
    cleanup = writeLocalConfig(itemDir(app), { upstream })
    const srv = await app.start('preview', 'daily_note')
    const f = page.frameLocator('iframe')
    await summarize(page, f, srv.url)
    await upstream.arrived()
    const busy = f.getByRole('status', { name: '整理中' })
    await expect(busy).toBeVisible()
    await expect(busy).toContainText('整理中…')
    await expect(busy.locator('svg')).toBeVisible() // 轉圈圖示（測案 H13：轉圈＋文字）
    upstream.release()
    await expect(f.getByText('完成 e2e 測試')).toBeVisible()
    await expect(busy).toHaveCount(0)
  })

  test('H14 這一天沒有儲存的記事時「整理摘要」不能按並有說明，不出現確認扣點框', async ({ app, page }) => {
    // 畫面沒有換日期的控制項：全新啟動時當天就沒有記事
    const srv = await app.start('preview', 'daily_note')
    await page.goto(srv.url)
    const f = page.frameLocator('iframe')
    await expect(f.getByPlaceholder('今天完成了什麼？')).toBeEditable()
    await expect(f.getByText(/先.*儲存.*整理/)).toBeVisible()
    await expect(f.getByRole('button', { name: /整理摘要/ })).toBeDisabled()
    await expect(chargeDialog(page)).toHaveCount(0)
  })

  test('H15 對話範例 chat_tools 送兩句：不跳確認框，有依用量扣點說明；每句顯示本次扣點，第二句起有本頁累計', async ({ app, page }) => {
    upstream = await startFakeLlm()
    cleanup = writeLocalConfig(path.join(app.dir, 'chat_tools'), { upstream })
    const srv = await app.start('preview', 'chat_tools')
    const f = page.frameLocator('iframe')
    await page.goto(srv.url)
    await expect(page.getByText('這個項目的對話會依用量扣點')).toBeVisible()
    const say = async (text) => {
      await f.getByRole('textbox', { name: '訊息' }).fill(text)
      await f.getByRole('button', { name: '送出' }).click()
    }
    const replies = f.getByText('完成 e2e 測試')
    await say('第一句')
    await expect(replies).toHaveCount(1)
    await expect(page.getByText(/本次扣點：US\$0\.\d+/)).toBeVisible()
    await expect(page.getByText(/本頁累計/)).toHaveCount(0)
    await expect(chargeDialog(page)).toHaveCount(0)
    await say('第二句')
    await expect(replies).toHaveCount(2)
    await expect(page.getByText(/本次扣點：US\$0\.\d+/)).toBeVisible()
    await expect(page.getByText(/本頁累計 US\$0\.\d+/)).toBeVisible()
    await expect(chargeDialog(page)).toHaveCount(0)
  })
})
