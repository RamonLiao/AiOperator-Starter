import { afterEach, expect, it, vi } from 'vitest'
import routerPy from '../backend/router.py?raw'
import { getNote, saveNote, summarize } from './api'

const TOO_LONG = '這天的內容太長，無法儲存。請刪減內容後再儲存。'

function reply(status: number, body: unknown) {
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: status < 400, status, json: async () => body }))
}
afterEach(() => vi.unstubAllGlobals())

// 為什麼重要：請求大到被平台閘道直接擋下時，body 是 {"error": ...} 而不是後端的 {"detail": ...}；
// 兩條路徑畫面上要是同一句話，使用者才知道該刪減內容
it.each([
  ['閘道擋下 413 payload_too_large', 413, { error: 'payload_too_large' }],
  ['KV 的 value_too_large', 413, { error: 'value_too_large' }],
])('%s 顯示同一句「內容太長」', async (_name, status, body) => {
  reply(status, body)
  await expect(saveNote('2026-12-06', 'x')).rejects.toThrow(TOO_LONG)
})

// 為什麼重要：平台閘道的 413 是 {"detail":{"reason","message"}}，message 是通用的「上傳的資料太大」；
// 使用者在 daily_note 裡要看到「該刪減哪裡」，所以任何 413 都顯示同一句內容太長
it('平台格式的 413 也顯示「內容太長」，不顯示閘道訊息', async () => {
  reply(413, { detail: { reason: 'payload_too_large', message: '上傳的資料太大' } })
  await expect(saveNote('2026-12-06', 'x')).rejects.toThrow(TOO_LONG)
})

it('413 且 body 不是 JSON 也顯示「內容太長」', async () => {
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: false, status: 413, json: async () => { throw new Error('x') } }))
  await expect(saveNote('2026-12-06', 'x')).rejects.toThrow(TOO_LONG)
})

it('後端帶 detail 時優先用 detail', async () => {
  reply(413, { detail: TOO_LONG })
  await expect(saveNote('2026-12-06', 'x')).rejects.toThrow(TOO_LONG)
})

it('不認得的錯誤碼不外洩英文代碼，顯示通用說明', async () => {
  reply(500, { error: 'boom' })
  await expect(saveNote('2026-12-06', 'x')).rejects.toThrow('操作失敗，請稍後再試。')
})

it('getNote 帶 day 參數並回傳 text', async () => {
  reply(200, { text: '內容' })
  expect(await getNote('2026-12-06')).toBe('內容')
  expect(vi.mocked(fetch).mock.calls[0][0]).toBe('/v1/vendor/daily_note/note?day=2026-12-06')
})

// 為什麼重要：整理摘要會扣點，使用者要從畫面知道「有沒有被扣」。402／429／503 在上游之前擋下＝沒扣；
// 504 可能已呼叫上游而被估價＝只能說「可能已扣」，說成「不會扣點」就是錯誤承諾
it.each([
  ['402 點數不足', 402, { detail: { reason: 'insufficient_points', message: '點數不足，請先儲值' } }, '點數不足，這次不會扣點'],
  ['429 計費工作進行中', 429, { detail: { reason: 'paid_in_flight', message: '同一帳號已有計費工作進行中，請稍候' } }, '這次不會扣點'],
  ['504 代理逾時（平台實際格式）', 504, { detail: '服務回應逾時' }, '可能已扣少量點數'],
  ['504 沒帶 detail', 504, { error: 'backend_timeout' }, '可能已扣少量點數'],
  ['503 沒帶 detail', 503, { error: 'backend_unavailable' }, '這次不會扣點'],
])('summarize：%s 顯示中文說明', async (_name, status, body, text) => {
  reply(status, body)
  await expect(summarize('2026-12-06')).rejects.toThrow(text)
})

it('summarize：後端帶 detail 時優先用 detail（後端對 cap 錯誤已分好 402／429／504）', async () => {
  reply(504, { detail: '整理摘要逾時，這次可能已扣少量點數。請稍後再試。' })
  await expect(summarize('2026-12-06')).rejects.toThrow('整理摘要逾時，這次可能已扣少量點數。請稍後再試。')
})

// 為什麼重要：閘道層 503（{"detail":{"reason",...}}）的文案之後會改，而且「未扣點」不一定屬實（能力費可能已發生）；
// 畫面不顯示閘道原文、不承諾扣或不扣。後端自己的 503（{"detail":"文字"}）語意正確，照後端的文案
it.each([
  ['pricing_missing', '暫時無法計算這次的用量，這次的結果未提供、未扣點'],
  ['charge_unavailable', '暫時無法完成扣點，這次的結果未提供'],
])('summarize：閘道層 503 %s 用中性文案，不顯示閘道原文', async (reason, message) => {
  reply(503, { detail: { reason, message } })
  const err = await summarize('2026-12-06').then(() => null, (e: Error) => e)
  expect(err?.message).toBe('平台暫時無法完成，請稍後再試。')
  expect(err?.message).not.toContain('扣')
})

it('summarize：後端自己的 503（detail 是字串）維持後端文案', async () => {
  reply(503, { detail: '摘要服務暫時無法使用，這次不會扣點。請稍後再試。' })
  await expect(summarize('2026-12-06')).rejects.toThrow('摘要服務暫時無法使用，這次不會扣點。請稍後再試。')
})

it('其他端點（儲存）的 504 不套用扣點說法', async () => {
  reply(504, { error: 'backend_timeout' })
  await expect(saveNote('2026-12-06', 'x')).rejects.toThrow('操作失敗，請稍後再試。')
})

// 為什麼重要：428 charge_declined 是使用者在平台確認框按了取消（或 60 秒沒按），不是失敗；
// 丟成錯誤的話畫面會出現紅字
it('summarize：charge_declined 回 null，不當錯誤', async () => {
  reply(428, { detail: { reason: 'charge_declined', message: '已取消，沒有扣點' } })
  await expect(summarize('2026-12-06')).resolves.toBeNull()
})

it.each([502, 503, 504])('summarize：平台說結果不明（%s）→ 顯示平台的說明，不說「不會扣點」', async (status) => {
  // 為什麼重要：可能已扣點；說「不會扣點，請稍後再試」會讓使用者重按而重複扣點
  const message = '沒有收到完整回應，不確定有沒有執行或扣點。請先查看點數餘額與結果，再決定要不要重試。'
  reply(status, { detail: { reason: 'result_unknown', message } })
  await expect(summarize('2026-12-06')).rejects.toThrow(message)
})

it('summarize：其他 428 仍是錯誤', async () => {
  reply(428, { detail: { reason: 'something_else', message: '請重新整理頁面' } })
  await expect(summarize('2026-12-06')).rejects.toThrow('請重新整理頁面')
})

// 為什麼重要：畫面靠這個錯誤名稱停用整理按鈕；代理或閘道的 404（路徑不對）不能被當成「沒有記事」
const NO_NOTE_DETAIL = '這一天還沒有記事。請先在步驟一儲存內容，再整理摘要。'

it('summarize：當天沒有記事的 404 標成 NoNote，訊息照後端', async () => {
  expect(routerPy).toContain(NO_NOTE_DETAIL) // 後端改字時這裡要跟著改
  reply(404, { detail: NO_NOTE_DETAIL })
  await expect(summarize('2026-12-06')).rejects.toMatchObject({ name: 'NoNote', message: NO_NOTE_DETAIL })
})

it.each([
  ['代理的 404', { detail: '找不到' }],
  ['閘道的 404', { detail: { reason: 'not_found', message: '找不到這個項目' } }],
])('summarize：%s 不是 NoNote', async (_name, body) => {
  reply(404, body)
  await expect(summarize('2026-12-06')).rejects.toMatchObject({ name: 'Error' })
})
