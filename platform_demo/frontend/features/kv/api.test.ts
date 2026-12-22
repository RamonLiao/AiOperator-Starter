import { afterEach, expect, it, vi } from 'vitest'
import { ApiError } from '../../api'
import { UNCERTAIN, UNCERTAIN_REASON, deleteSetting, getNotice, getSetting, saveNotice, saveSetting } from './api'

afterEach(() => vi.unstubAllGlobals())

const stub = (status: number, body: unknown) => vi.stubGlobal('fetch', vi.fn().mockImplementation(async () => new Response(JSON.stringify(body), { status })))
const fail = (p: Promise<unknown>) => p.then(() => { throw new Error('應該要丟錯') }, (e: ApiError) => e)
const writes: [string, () => Promise<unknown>][] = [
  ['saveSetting', () => saveSetting('a')],
  ['deleteSetting', () => deleteSetting()],
  ['saveNotice', () => saveNotice('a', null)],
]

it.each(writes)('%s：500、502、504、斷線 → 「無法確定」，不說失敗', async (_n, fn) => {
  // 為什麼重要：這些情況平台可能已寫入，說「失敗」會讓人直接重存而誤判
  for (const status of [500, 502, 504]) {
    stub(status, { detail: '操作失敗，請稍後再試；持續發生請聯絡管理員。' })
    const e = await fail(fn())
    expect(e).toBeInstanceOf(ApiError)
    expect(e.message).toBe(UNCERTAIN)
    expect(e.reason).toBe(UNCERTAIN_REASON)
  }
  vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new TypeError('x')))
  expect((await fail(fn())).message).toBe(UNCERTAIN)
})

it.each(writes)('%s：確定的錯誤（400、409、413、後端 503 說明）照原訊息', async (_n, fn) => {
  // 後端的不確定 503 帶 reason，原樣保留
  stub(503, { detail: { reason: UNCERTAIN_REASON, message: UNCERTAIN } })
  expect((await fail(fn())).reason).toBe(UNCERTAIN_REASON)
  for (const [status, detail] of [[400, '內容不正確'], [409, '資料筆數已達上限'], [413, '內容太大'], [503, '登入狀態已過期，請重新整理頁面後再操作一次。']] as const) {
    stub(status, { detail })
    expect((await fail(fn())).message).toBe(detail)
  }
})

it('讀取不受影響：5xx 維持原訊息（請稍後再試）', async () => {
  stub(503, { detail: '資料存放暫時無法使用。請稍後再試。' })
  expect((await fail(getSetting())).message).toContain('請稍後再試')
  expect((await fail(getNotice())).message).toContain('請稍後再試')
})
