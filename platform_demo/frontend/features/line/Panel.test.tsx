/// <reference types="vite/client" />
import { StrictMode } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { ApiError } from '../../api'

vi.mock('./api', () => ({ getBot: vi.fn(), pushText: vi.fn(), newRetryKey: vi.fn(), ACCOUNT_CHANGED: 'account_changed' }))

import opsYaml from '../../../ops.yaml?raw'
import panelSrc from './Panel.tsx?raw'
import apiSrc from './api.ts?raw'
import * as api from './api'
import Panel from './Panel'

const BOT = { name: '測試官方帳號', basic_id: '@123abcde', quota: 200, used: 12 }
const BOT_B = { name: '另一個官方帳號', basic_id: '@other999', quota: null, used: 3 }
const BOT_C = { name: '第三個官方帳號', basic_id: '@third777', quota: null, used: 0 }
const USER = 'U' + '0123456789abcdef'.repeat(2)
const USER2 = 'U' + 'fedcba9876543210'.repeat(2)

let keys: string[]
beforeEach(() => {
  keys = []
  vi.mocked(api.getBot).mockReset().mockResolvedValue(BOT)
  vi.mocked(api.pushText).mockReset()
  vi.mocked(api.newRetryKey).mockReset().mockImplementation(() => {
    const k = `key-${keys.length + 1}`
    keys.push(k)
    return k
  })
})
afterEach(cleanup)

const toBox = () => screen.getByRole('textbox', { name: '收件人 ID' }) as HTMLInputElement
const textBox = () => screen.getByRole('textbox', { name: '內容' }) as HTMLTextAreaElement
const trigger = () => screen.getByRole('button', { name: '傳送' }) as HTMLButtonElement
const reload = () => screen.getByRole('button', { name: '重新載入' }) as HTMLButtonElement
const confirm = () => fireEvent.click(screen.getByRole('button', { name: '確認送出' }))
const summary = () => document.getElementById(screen.getByRole('button', { name: '確認送出' }).getAttribute('aria-describedby') ?? '')?.textContent ?? ''

function fill(to = ` ${USER} `, text = '  明天下午三點開會\r\n請準時  ') {
  fireEvent.change(toBox(), { target: { value: to } })
  fireEvent.change(textBox(), { target: { value: text } })
}
async function ready() {
  render(<Panel locked={false} />)
  await screen.findByText(/測試官方帳號/)
}
function deferred<T>() {
  let resolve!: (v: T) => void
  let reject!: (e: unknown) => void
  const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej })
  return { promise, resolve, reject }
}

it('漂移守衛：ops.yaml 的 /line/bot、/line/push 與 conn: line', () => {
  expect(opsYaml).toMatch(/path: \/line\/bot, kind: read, conn: line/)
  expect(opsYaml).toMatch(/path: \/line\/push, kind: write, conn: line/)
})

it('/line/bot 沒成功前不能傳送：讀取中、失敗時停用傳送鈕', async () => {
  // 為什麼重要：沒讀到官方帳號名稱，確認框就沒法讓使用者核對「從哪個帳號送出」
  const d = deferred<typeof BOT>()
  vi.mocked(api.getBot).mockReturnValue(d.promise)
  render(<Panel locked={false} />)
  fill()
  expect(trigger().disabled).toBe(true)
  d.resolve(BOT)
  await screen.findByText(/測試官方帳號/)
  expect(trigger().disabled).toBe(false)
  vi.mocked(api.getBot).mockRejectedValue(new ApiError('LINE 服務暫時無法使用，請稍後再試。', 502))
  fireEvent.click(reload())
  await screen.findByRole('alert')
  expect(trigger().disabled).toBe(true)
})

it.each(['請先連結 LINE', 'LINE 連線已失效，請重新連結'])('409「%s」各自原樣顯示（後面的「我的連線」說明由 api 層補）', async (detail) => {
  vi.mocked(api.getBot).mockRejectedValue(new ApiError(`${detail}　請到平台的「我的連線」處理。`, 409))
  render(<Panel locked={false} />)
  const alert = await screen.findByRole('alert')
  expect(alert.textContent).toContain(detail)
  const other = detail === '請先連結 LINE' ? 'LINE 連線已失效，請重新連結' : '請先連結 LINE'
  expect(alert.textContent).not.toContain(other)
})

it('顯示官方帳號名稱、ID 與本月則數；沒有上限時說「沒有上限」', async () => {
  vi.mocked(api.getBot).mockResolvedValue({ ...BOT, quota: null })
  await ready()
  expect(document.body.textContent).toContain('@123abcde')
  expect(document.body.textContent).toContain('本月已用 12 則')
  expect(document.body.textContent).toContain('沒有上限')
})

it('任何一欄只有空白、收件人格式不對、內容超過 500 字：停用傳送鈕', async () => {
  await ready()
  expect(trigger().disabled).toBe(true)
  fill('   ', '內容')
  expect(trigger().disabled).toBe(true)
  fill(USER, ' \n\t ')
  expect(trigger().disabled).toBe(true)
  for (const bad of ['U123', 'u' + '0'.repeat(32), 'C' + '0'.repeat(32), USER + ',' + USER2]) {
    fill(bad, '內容')
    expect(trigger().disabled).toBe(true)
  }
  fill(USER, '字'.repeat(501))
  expect(trigger().disabled).toBe(true)
  fill(USER, '字'.repeat(500))
  expect(trigger().disabled).toBe(false)
})

it('確認框列出官方帳號名稱、收件人、完整內容，且與實際送出的是同一份', async () => {
  // 為什麼重要：傳訊息沒法收回；確認框若和實際送出的不同（沒去空白、換行處理不同），使用者就是在核對一份不存在的內容
  vi.mocked(api.pushText).mockResolvedValue({ accepted: true })
  await ready()
  fill()
  expect(screen.queryByRole('button', { name: '確認送出' })).toBeNull()
  fireEvent.click(trigger())
  const s = summary()
  expect(s).toContain('測試官方帳號')
  expect(s).toContain(USER)
  expect(s).toContain('明天下午三點開會\n請準時')
  confirm()
  await waitFor(() => expect(api.pushText).toHaveBeenCalled())
  expect(api.pushText).toHaveBeenCalledWith(USER, '明天下午三點開會\n請準時', 'key-1', '@123abcde')
})

it('取消確認框不送出', async () => {
  await ready()
  fill()
  fireEvent.click(trigger())
  fireEvent.click(screen.getByRole('button', { name: '取消' }))
  expect(api.pushText).not.toHaveBeenCalled()
})

it('處理中停用所有輸入與按鈕，並提醒不要重新整理或關閉頁面；成功後清掉內容', async () => {
  const d = deferred<{ accepted: true }>()
  vi.mocked(api.pushText).mockReturnValue(d.promise)
  await ready()
  fill()
  fireEvent.click(trigger())
  confirm()
  await waitFor(() => expect(toBox().disabled).toBe(true))
  expect(textBox().disabled).toBe(true)
  expect(reload().disabled).toBe(true)
  expect(screen.getByRole('button', { name: '傳送中…' }).hasAttribute('disabled')).toBe(true)
  expect(screen.getByRole('status', { name: '傳送中…' }).textContent).toContain('請不要重新整理或關閉頁面')
  d.resolve({ accepted: true })
  await screen.findByText(/已交給 LINE/)
  expect(textBox().value).toBe('')
  expect(toBox().disabled).toBe(false)
})

it('locked 時停用傳送', async () => {
  render(<Panel locked={true} />)
  await screen.findByText(/測試官方帳號/)
  fill()
  expect(trigger().disabled).toBe(true)
})

it('失敗後同一份內容重按沿用同一個 retry key；改收件人或內容就換新的；成功後也換新的', async () => {
  // 為什麼重要：沿用同一個 key，LINE 才能把「逾時但其實已送出」的那一則去重；改了內容卻沿用舊 key，新訊息會被當成重複而吞掉
  vi.mocked(api.pushText).mockRejectedValueOnce(new ApiError('這則訊息可能已送出。', 504)).mockRejectedValueOnce(new ApiError('這則訊息可能已送出。', 504))
  await ready()
  const send = async () => {
    const before = vi.mocked(api.pushText).mock.calls.length
    fireEvent.click(trigger())
    confirm()
    await waitFor(() => expect(vi.mocked(api.pushText).mock.calls.length).toBe(before + 1))
    await waitFor(() => expect(screen.queryByRole('status', { name: '傳送中…' })).toBeNull())
  }
  fill(USER, '第一則')
  await send()
  fill(USER, ' 第一則 ') // 去空白後沒變
  await send()
  expect(vi.mocked(api.pushText).mock.calls.map((c) => c[2])).toEqual(['key-1', 'key-1'])
  fill(USER, '第二則') // 內容改了
  vi.mocked(api.pushText).mockResolvedValueOnce({ accepted: true })
  await send()
  expect(vi.mocked(api.pushText).mock.calls.map((c) => c[2])).toEqual(['key-1', 'key-1', 'key-2'])
  // 成功後同樣的內容再送，是新的一則
  vi.mocked(api.pushText).mockRejectedValueOnce(new ApiError('x', 504)).mockResolvedValueOnce({ accepted: true })
  fill(USER, '第二則')
  await send()
  fill(USER2, '第二則') // 改收件人
  await send()
  expect(vi.mocked(api.pushText).mock.calls.map((c) => c[2])).toEqual(['key-1', 'key-1', 'key-2', 'key-3', 'key-4'])
})

it('結果不確定的錯誤原樣顯示在 role=alert，並且可以再按', async () => {
  vi.mocked(api.pushText).mockRejectedValue(new ApiError('這則訊息可能已送出，請先向收件人確認。', 504))
  await ready()
  fill()
  fireEvent.click(trigger())
  confirm()
  const alert = await screen.findByRole('alert')
  expect(alert.textContent).toContain('可能已送出')
  expect(trigger().disabled).toBe(false)
})

it('說明：由平台決定用個人還是公司的官方帳號，提醒傳送前看確認框的帳號名稱；本機預覽看不到連線標頭', async () => {
  await ready()
  const t = document.body.textContent ?? ''
  expect(t).toContain('個人')
  expect(t).toContain('公司')
  expect(t).toContain('沒有才用公司的（個人的連線失效時，不會改用公司的）')
  expect(t).toContain('傳送前請核對確認框裡的帳號名稱')
  expect(t).toContain('我的連線')
  expect(t).toContain('對方也要先加這個官方帳號為好友')
  expect(t).not.toContain('測試機') // 測試機的行為是給開發者看的（SKILL 與描述檔），不放在使用者畫面
  expect((document.querySelector('p.text-sm') as HTMLElement).textContent?.split('。').filter(Boolean).length).toBeLessThanOrEqual(3)
})

it('文案不寫成「公司共用」（畫面、元件與 api 原始碼都不含）', async () => {
  await ready()
  for (const text of [document.body.textContent ?? '', panelSrc, apiSrc]) {
    expect(text).not.toContain('公司共用')
    expect(text).not.toContain('公司的 LINE')
  }
})

it('不把 LINE 的權杖、收件人、內容存到瀏覽器儲存或 console', async () => {
  const spy = vi.spyOn(console, 'log')
  await ready()
  expect(panelSrc).not.toMatch(/localStorage|sessionStorage/)
  expect(spy).not.toHaveBeenCalled()
})

// ---- 傳送前核對官方帳號（平台在送出那一刻才決定用哪個帳號；訊息傳出後無法收回）----

const UNSURE = new ApiError('這則訊息可能已送出，請先向收件人確認。', 504)
const CHANGED = new ApiError('這個 LINE 官方帳號已經換了，這次沒有傳送。請核對新的官方帳號後再傳。', 409, 'account_changed')
async function sendOnce() {
  const before = vi.mocked(api.pushText).mock.calls.length
  fireEvent.click(trigger())
  confirm()
  await waitFor(() => expect(vi.mocked(api.pushText).mock.calls.length).toBe(before + 1))
  await waitFor(() => expect(screen.queryByRole('status', { name: '傳送中…' })).toBeNull())
}
async function reloadAs(bot: { name: string; basic_id: string; quota: number | null; used: number }) {
  vi.mocked(api.getBot).mockResolvedValueOnce(bot)
  fireEvent.click(reload())
  await waitFor(() => expect(document.body.textContent).toContain(`官方帳號 ID：${bot.basic_id}`))
}

it('送出時帶的 basic_id 就是確認框上顯示的官方帳號 ID', async () => {
  // 為什麼重要：後端拿它跟「送出那一刻的實際帳號」比；帶的不是使用者看到的，核對就失去意義
  vi.mocked(api.pushText).mockResolvedValue({ accepted: true })
  await ready()
  fill()
  fireEvent.click(trigger())
  expect(summary()).toContain('@123abcde')
  confirm()
  await waitFor(() => expect(api.pushText).toHaveBeenCalled())
  expect(vi.mocked(api.pushText).mock.calls[0][3]).toBe('@123abcde')
})

it('確認框開著時重讀到另一個帳號：確認框顯示的與 onConfirm 送出的 basic_id 是同一份', async () => {
  // 為什麼重要：若 onConfirm 用的是舊的帳號、畫面卻顯示新的（或相反），使用者核對的就不是實際送出的
  vi.mocked(api.pushText).mockResolvedValue({ accepted: true })
  await ready()
  fill()
  fireEvent.click(trigger())
  expect(summary()).toContain('測試官方帳號')
  await reloadAs(BOT_B)
  expect(summary()).toContain('另一個官方帳號')
  expect(summary()).toContain('@other999')
  expect(summary()).not.toContain('@123abcde')
  confirm()
  await waitFor(() => expect(api.pushText).toHaveBeenCalled())
  expect(vi.mocked(api.pushText).mock.calls[0][3]).toBe('@other999')
})

it('retry key 綁官方帳號：同一份內容、帳號換了，一定用新的 key；帳號沒換才沿用', async () => {
  // 為什麼重要：LINE 的去重不跨帳號；換了帳號還沿用舊 key，新帳號那一則可能被當成重複而吞掉，或讓去重說法失準
  vi.mocked(api.pushText).mockRejectedValue(UNSURE)
  await ready()
  fill(USER, '同一則')
  await sendOnce()
  await sendOnce()
  await reloadAs(BOT_B)
  await sendOnce()
  await sendOnce()
  expect(vi.mocked(api.pushText).mock.calls.map((c) => [c[2], c[3]])).toEqual([
    ['key-1', '@123abcde'], ['key-1', '@123abcde'], ['key-2', '@other999'], ['key-2', '@other999'],
  ])
})

it('account_changed：訊息說明這次沒有傳送、不叫使用者去「我的連線」；自動重讀帳號；收件人、內容與訊息都留著；不自動重送', async () => {
  // 為什麼重要：使用者要看到新帳號、重新按傳送、重新看確認框才會送；重讀若清掉訊息或輸入，他根本不知道發生了什麼
  vi.mocked(api.pushText).mockRejectedValue(CHANGED)
  await ready()
  fill()
  vi.mocked(api.getBot).mockResolvedValueOnce(BOT_B)
  await sendOnce()
  await screen.findByText(/另一個官方帳號/)
  const alert = screen.getByRole('alert')
  expect(alert.textContent).toContain('這次沒有傳送')
  expect(alert.textContent).not.toContain('我的連線')
  expect(alert.textContent).not.toContain('可能已送出')
  expect(vi.mocked(api.getBot)).toHaveBeenCalledTimes(2)
  expect(toBox().value.trim()).toBe(USER)
  expect(textBox().value).toContain('明天下午三點開會')
  expect(api.pushText).toHaveBeenCalledTimes(1)
  fireEvent.click(trigger())
  expect(summary()).toContain('另一個官方帳號')
  expect(api.pushText).toHaveBeenCalledTimes(1)
})

it('account_changed 的訊息在重讀完成後仍在，到下一次傳送才換掉', async () => {
  vi.mocked(api.pushText).mockRejectedValueOnce(CHANGED).mockResolvedValueOnce({ accepted: true })
  await ready()
  fill()
  vi.mocked(api.getBot).mockResolvedValueOnce(BOT_B)
  await sendOnce()
  await screen.findByText(/另一個官方帳號/)
  await waitFor(() => expect(reload().disabled).toBe(false))
  expect(screen.getByRole('alert').textContent).toContain('這次沒有傳送')
  await sendOnce()
  await screen.findByText(/已交給 LINE/)
  expect(screen.queryByRole('alert')).toBeNull()
})

it('上一次結果不確定、之後帳號換了：確認框提醒舊帳號可能已送出、再傳可能收到兩則', async () => {
  // 為什麼重要：使用者看到「可能已送出」才換帳號重傳，對方可能已經從舊帳號收到一則，再傳就是兩則
  vi.mocked(api.pushText).mockRejectedValue(UNSURE)
  await ready()
  fill(USER, '重要通知')
  await sendOnce()
  fireEvent.click(trigger())
  expect(summary()).not.toContain('兩則') // 同帳號、同內容重按：維持現有去重說法，不加提醒
  fireEvent.click(screen.getByRole('button', { name: '取消' }))
  await reloadAs(BOT_B)
  fireEvent.click(trigger())
  const s = summary()
  expect(s).toContain('上一次可能已經從')
  expect(s).toContain('測試官方帳號')
  expect(s).toContain('（舊帳號）送出')
  expect(s).toContain('再傳一次對方可能收到兩則')
  expect(s).toContain('另一個官方帳號') // 現在要用的帳號也列出來
})

it('舊帳號提醒不會因 account_changed 或重新載入消失；成功送出，或收件人／內容改過才沒有', async () => {
  vi.mocked(api.pushText).mockRejectedValueOnce(UNSURE).mockRejectedValueOnce(CHANGED)
  await ready()
  fill(USER, '重要通知')
  await sendOnce()
  await reloadAs(BOT_B)
  vi.mocked(api.getBot).mockResolvedValueOnce(BOT_C)
  await sendOnce() // 帳號又被換掉：account_changed，自動重讀成 C
  await screen.findByText(/第三個官方帳號/)
  fireEvent.click(trigger())
  expect(summary()).toContain('上一次可能已經從「測試官方帳號（@123abcde）」')
  expect(summary()).not.toContain('另一個官方帳號') // B 那次確定沒送出，不列
  fireEvent.click(screen.getByRole('button', { name: '取消' }))
  await reloadAs(BOT_C)
  fireEvent.click(trigger())
  expect(summary()).toContain('兩則')
  fireEvent.click(screen.getByRole('button', { name: '取消' }))
  // 內容改過：不是同一則，不提醒
  fill(USER, '另一則內容')
  fireEvent.click(trigger())
  expect(summary()).not.toContain('兩則')
  fireEvent.click(screen.getByRole('button', { name: '取消' }))
  // 改回原內容仍是同一則；成功送出後清掉
  fill(USER, '重要通知')
  vi.mocked(api.pushText).mockResolvedValueOnce({ accepted: true })
  await sendOnce()
  await screen.findByText(/已交給 LINE/)
  fill(USER, '重要通知')
  await reloadAs(BOT)
  fireEvent.click(trigger())
  expect(summary()).not.toContain('兩則')
})

it('確定沒送出的失敗（400、403、帳號換了）不會產生舊帳號提醒', async () => {
  vi.mocked(api.pushText).mockRejectedValue(new ApiError('LINE 拒絕這則訊息，請確認收件人 ID 與內容。', 400))
  await ready()
  fill(USER, '會被拒絕')
  await sendOnce()
  await reloadAs(BOT_B)
  fireEvent.click(trigger())
  expect(summary()).not.toContain('兩則')
})

// ---- 換回原帳號、key 期限（LINE 的 retry key 第一次使用起 24 小時有效）----

const NOT_WRITTEN = new ApiError('LINE 服務暫時無法使用，請稍後再試。　這次沒有傳送。', 502, 'not_written')
const keyAndAccount = () => vi.mocked(api.pushText).mock.calls.map((c) => [c[2], c[3]])

it.each([
  ['429', new ApiError('傳送太頻繁，請稍後再試。', 429), false],
  ['not_written', NOT_WRITTEN, false],
  ['account_changed', CHANGED, false],
  ['也不確定（504）', UNSURE, true],
])('A 傳不確定 → 換 B 時 B 是「%s」→ 換回 A：沿用 A 原來的 key（LINE 才能去重）', async (_n, bErr, bMaybe) => {
  // 為什麼重要：A 的那一則可能已送出；換回 A 卻用新 key，LINE 不去重，對方會收到兩則，確認框也不提醒
  vi.mocked(api.pushText).mockRejectedValueOnce(UNSURE).mockRejectedValueOnce(bErr).mockRejectedValue(UNSURE)
  await ready()
  fill(USER, '重要通知')
  await sendOnce() // A：不確定 key-1
  vi.mocked(api.getBot).mockResolvedValue(BOT_B)
  await reloadAs(BOT_B)
  await sendOnce() // B
  vi.mocked(api.getBot).mockResolvedValue(BOT)
  await reloadAs(BOT)
  fireEvent.click(trigger())
  const s = summary()
  if (bMaybe) expect(s).toContain('另一個官方帳號') // B 也可能送出了，要提醒
  else expect(s).not.toContain('兩則') // B 確定沒送出、A 在原 key 的期限內：不提醒
  fireEvent.click(screen.getByRole('button', { name: '取消' }))
  await sendOnce() // 換回 A
  const calls = keyAndAccount()
  expect(calls[0]).toEqual(['key-1', '@123abcde'])
  expect(calls[2]).toEqual(['key-1', '@123abcde'])
  expect(calls[1][1]).toBe('@other999')
  expect(calls[1][0]).not.toBe('key-1')
})

it('成功送出後，這則在所有帳號的 key 與提醒都清掉：再傳同一則要用新 key，且不提醒', async () => {
  // 為什麼重要：舊 key 留著，日後刻意再傳同一則會被 LINE 當成重複吃掉，畫面卻說已傳送
  vi.mocked(api.pushText).mockRejectedValueOnce(UNSURE).mockRejectedValueOnce(UNSURE).mockResolvedValueOnce({ accepted: true }).mockResolvedValue({ accepted: true })
  await ready()
  fill(USER, '重要通知')
  await sendOnce() // A 不確定 key-1
  await reloadAs(BOT_B)
  await sendOnce() // B 不確定 key-2
  await reloadAs(BOT)
  await sendOnce() // 換回 A，沿用 key-1，成功
  await screen.findByText(/已交給 LINE/)
  fill(USER, '重要通知')
  await sendOnce() // A 再傳同一則：新 key
  await reloadAs(BOT_B)
  fill(USER, '重要通知')
  fireEvent.click(trigger())
  expect(summary()).not.toContain('兩則')
  fireEvent.click(screen.getByRole('button', { name: '取消' }))
  await sendOnce() // B 再傳同一則：B 的舊 key-2 也已清掉
  const keys = vi.mocked(api.pushText).mock.calls.map((c) => c[2])
  expect(keys[0]).toBe('key-1')
  expect(keys[2]).toBe('key-1')
  expect(keys[3]).not.toBe('key-1')
  expect(keys[4]).not.toBe('key-2')
  expect(keys[4]).not.toBe(keys[3])
})

it('改內容後再改回原內容：沿用原 key', async () => {
  vi.mocked(api.pushText).mockRejectedValue(UNSURE)
  await ready()
  fill(USER, '第一則')
  await sendOnce()
  fill(USER, '第二則')
  await sendOnce()
  fill(USER, '第一則')
  await sendOnce()
  expect(vi.mocked(api.pushText).mock.calls.map((c) => c[2])).toEqual(['key-1', 'key-2', 'key-1'])
})

describe('key 超過 23 小時就不再沿用', () => {
  const H = 60 * 60 * 1000
  beforeEach(() => vi.useFakeTimers({ toFake: ['Date'] }))
  afterEach(() => vi.useRealTimers())

  it('期限內（22 小時）沿用原 key、不提醒；超過 23 小時換新 key，確認框提醒「上一次可能已送出」並列出目前帳號', async () => {
    // 為什麼重要：LINE 的 retry key 第一次使用起 24 小時有效；過了期限再傳，LINE 不會去重，使用者要知道對方可能收到兩則
    vi.mocked(api.pushText).mockRejectedValue(UNSURE)
    await ready()
    fill(USER, '重要通知')
    await sendOnce()
    vi.setSystemTime(Date.now() + 22 * H)
    fireEvent.click(trigger())
    expect(summary()).not.toContain('兩則')
    fireEvent.click(screen.getByRole('button', { name: '取消' }))
    await sendOnce()
    vi.setSystemTime(Date.now() + 2 * H) // 距第一次使用 24 小時，早已過 23 小時
    fireEvent.click(trigger())
    const s = summary()
    expect(s).toContain('上一次可能已經從「測試官方帳號（@123abcde）」送出')
    expect(s).toContain('再傳一次對方可能收到兩則')
    expect(s).not.toContain('舊帳號') // 同一個帳號，不叫它舊帳號
    fireEvent.click(screen.getByRole('button', { name: '取消' }))
    await sendOnce()
    expect(vi.mocked(api.pushText).mock.calls.map((c) => c[2])).toEqual(['key-1', 'key-1', 'key-2'])
  })

  it('過期換新 key 後又不確定：提醒仍在（舊的那次可能已送出）；成功才清掉', async () => {
    vi.mocked(api.pushText).mockRejectedValueOnce(UNSURE).mockRejectedValueOnce(UNSURE).mockResolvedValueOnce({ accepted: true })
    await ready()
    fill(USER, '重要通知')
    await sendOnce()
    vi.setSystemTime(Date.now() + 24 * H)
    await sendOnce() // 新 key，又不確定
    fireEvent.click(trigger())
    expect(summary()).toContain('兩則')
    fireEvent.click(screen.getByRole('button', { name: '取消' }))
    await sendOnce() // 成功
    await screen.findByText(/已交給 LINE/)
    fill(USER, '重要通知')
    fireEvent.click(trigger())
    expect(summary()).not.toContain('兩則')
  })

  // ---- 確認框開著時跨過期限：沒顯示過的提醒，不能在使用者按下確認的瞬間就換新 key 送出 ----
  const NOT_SENT = '這次沒有送出'
  const confirmOnly = () => {
    fireEvent.click(trigger())
    return summary()
  }

  it('確認框開著跨過 23 小時才按確認：不送出，提示重新確認；再按「傳送」看到提醒、確認後才用新 key 送出', async () => {
    // 為什麼重要：開框時還在期限內所以沒有提醒；按確認時已過期限，若直接換新 key 送出，使用者沒機會知道對方可能收到兩則
    vi.mocked(api.pushText).mockRejectedValueOnce(UNSURE).mockResolvedValueOnce({ accepted: true })
    await ready()
    fill(USER, '重要通知')
    await sendOnce() // key-1 不確定
    vi.setSystemTime(Date.now() + 22 * H)
    expect(confirmOnly()).not.toContain('兩則') // 22 小時：沒有提醒
    vi.setSystemTime(Date.now() + 2 * H) // 確認框還開著，已過 23 小時
    confirm()
    const alert = await screen.findByRole('alert')
    expect(alert.textContent).toContain(NOT_SENT)
    expect(alert.textContent).toContain('重新按')
    expect(screen.getAllByRole('alert')).toHaveLength(1) // 畫面上只留一個提示（舊的「可能已送出」錯誤被換掉）
    expect(api.pushText).toHaveBeenCalledTimes(1)
    expect(api.newRetryKey).toHaveBeenCalledTimes(1) // 也沒有偷偷建立新 key
    // 重新按「傳送」：這次確認框有提醒，確認後才送
    expect(confirmOnly()).toContain('上一次可能已經')
    confirm()
    await screen.findByText(/已交給 LINE/)
    expect(api.pushText).toHaveBeenCalledTimes(2)
    expect(keyAndAccount()).toEqual([['key-1', '@123abcde'], ['key-2', '@123abcde']])
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('看過提醒後按確認就送出，不會一再要求確認', async () => {
    vi.mocked(api.pushText).mockRejectedValue(UNSURE)
    await ready()
    fill(USER, '重要通知')
    await sendOnce()
    vi.setSystemTime(Date.now() + 25 * H)
    for (let n = 2; n <= 3; n++) {
      expect(confirmOnly()).toContain('兩則')
      confirm()
      await waitFor(() => expect(vi.mocked(api.pushText).mock.calls.length).toBe(n))
      await waitFor(() => expect(screen.queryByRole('status', { name: '傳送中…' })).toBeNull())
    }
    expect(screen.getByRole('alert').textContent).not.toContain(NOT_SENT)
  })

  it('確認框開著時官方帳號重讀成另一個：提醒以當下顯示的帳號計算，顯示過就送出', async () => {
    // 為什麼重要：開框時帳號是 A（沒有提醒），重讀成 B 後畫面出現「上一次從 A 可能已送出」，使用者看過才按確認，就該照常送
    vi.mocked(api.pushText).mockRejectedValueOnce(UNSURE).mockResolvedValueOnce({ accepted: true })
    await ready()
    fill(USER, '重要通知')
    await sendOnce()
    expect(confirmOnly()).not.toContain('兩則')
    await reloadAs(BOT_B)
    expect(summary()).toContain('（舊帳號）送出')
    confirm()
    await screen.findByText(/已交給 LINE/)
    expect(keyAndAccount()).toEqual([['key-1', '@123abcde'], ['key-2', '@other999']])
  })

  it('沒有不確定紀錄時，跨過 23 小時照常送出（不誤擋）', async () => {
    vi.mocked(api.pushText).mockRejectedValueOnce(new ApiError('LINE 拒絕這則訊息。', 400)).mockResolvedValueOnce({ accepted: true })
    await ready()
    fill(USER, '會被拒絕')
    await sendOnce()
    expect(confirmOnly()).not.toContain('兩則')
    vi.setSystemTime(Date.now() + 25 * H)
    confirm()
    await screen.findByText(/已交給 LINE/)
    expect(api.pushText).toHaveBeenCalledTimes(2)
  })

  it('提醒只算這次打開的確認框：先前看過的提醒，不能拿來抵這次沒看到的', async () => {
    // 為什麼重要：A 的紀錄在帳號 B 的確認框裡看過了，但那個框已取消；換回 A 開新的框沒有提醒，跨過期限就必須重新確認
    vi.mocked(api.pushText).mockRejectedValueOnce(UNSURE).mockResolvedValueOnce({ accepted: true })
    await ready()
    fill(USER, '重要通知')
    await sendOnce() // A 不確定
    await reloadAs(BOT_B)
    expect(confirmOnly()).toContain('（舊帳號）送出') // 在 B 的確認框看到 A 的提醒
    fireEvent.click(screen.getByRole('button', { name: '取消' }))
    await reloadAs(BOT)
    vi.setSystemTime(Date.now() + 22 * H)
    expect(confirmOnly()).not.toContain('兩則') // 換回 A、仍在 23 小時內：這個框沒有提醒
    vi.setSystemTime(Date.now() + 2 * H)
    confirm()
    const alert = await screen.findByRole('alert')
    expect(alert.textContent).toContain(NOT_SENT)
    expect(api.pushText).toHaveBeenCalledTimes(1)
  })

  // 開發模式的 StrictMode 會對新掛載的元件「執行 effect → 清除 → 再執行」：提醒的紀錄不能只在第一次 setup 寫入，
  // 否則畫面有提醒、記錄卻是空的，使用者每次按確認都被擋，永遠送不出去。
  it('StrictMode 下：跨過 23 小時後看到提醒、按確認就送出', async () => {
    vi.mocked(api.pushText).mockRejectedValueOnce(UNSURE).mockResolvedValueOnce({ accepted: true })
    render(<StrictMode><Panel locked={false} /></StrictMode>)
    await screen.findByText(/測試官方帳號/)
    fill(USER, '重要通知')
    await sendOnce()
    vi.setSystemTime(Date.now() + 25 * H)
    expect(confirmOnly()).toContain('兩則')
    confirm()
    await screen.findByText(/已交給 LINE/)
    expect(api.pushText).toHaveBeenCalledTimes(2)
  })

  it('StrictMode 下：換官方帳號後看到提醒、按確認就送出', async () => {
    vi.mocked(api.pushText).mockRejectedValueOnce(UNSURE).mockResolvedValueOnce({ accepted: true })
    render(<StrictMode><Panel locked={false} /></StrictMode>)
    await screen.findByText(/測試官方帳號/)
    fill(USER, '重要通知')
    await sendOnce()
    await reloadAs(BOT_B)
    expect(confirmOnly()).toContain('（舊帳號）送出')
    confirm()
    await screen.findByText(/已交給 LINE/)
    expect(keyAndAccount()).toEqual([['key-1', '@123abcde'], ['key-2', '@other999']])
  })

  it('這次沒有送出的提示：改收件人或內容、或開始下一次傳送時清掉', async () => {
    vi.mocked(api.pushText).mockRejectedValueOnce(UNSURE)
    await ready()
    fill(USER, '重要通知')
    await sendOnce()
    vi.setSystemTime(Date.now() + 22 * H)
    confirmOnly()
    vi.setSystemTime(Date.now() + 2 * H)
    confirm()
    await screen.findByText(new RegExp(NOT_SENT))
    fill(USER, '改過的內容')
    expect(screen.queryByRole('alert')).toBeNull()
  })
})

it('後端確定沒送出（not_written，例如連線沒建立）：不記成不確定，之後換帳號也不提醒', async () => {
  vi.mocked(api.pushText).mockRejectedValue(NOT_WRITTEN)
  await ready()
  fill(USER, '會被拒絕')
  await sendOnce()
  expect(screen.getByRole('alert').textContent).toContain('這次沒有傳送')
  expect(screen.getByRole('alert').textContent).not.toContain('可能已送出')
  await reloadAs(BOT_B)
  fireEvent.click(trigger())
  expect(summary()).not.toContain('兩則')
})
