import { afterEach, expect, it, vi } from 'vitest'
import { ApiError } from '../../api'
import { getBot, newRetryKey, pushText } from './api'

afterEach(() => vi.unstubAllGlobals())

const stub = (status: number, body: unknown) => {
  const f = vi.fn().mockImplementation(async () => new Response(JSON.stringify(body), { status }))
  vi.stubGlobal('fetch', f)
  return f
}
const USER = 'U' + '0123456789abcdef'.repeat(2)
const RETRY_ID = '123e4567-e89b-42d3-a456-426614174000'
const err = async (p: Promise<unknown>): Promise<ApiError> => {
  try { await p } catch (e) { return e as ApiError }
  throw new Error('應該要丟錯')
}
const BASIC = '@123abcde'
const push = () => err(pushText(USER, '你好', RETRY_ID, BASIC))

it('getBot 只打本項目的 /line/bot', async () => {
  const f = stub(200, { name: '官方帳號', basic_id: '@a', quota: null, used: 1 })
  expect(await getBot()).toEqual({ name: '官方帳號', basic_id: '@a', quota: null, used: 1 })
  expect(f.mock.calls[0][0]).toBe('/v1/vendor/platform_demo/line/bot')
})

it('pushText 打 /line/push，body 是收件人、內容、retry_key、basic_id', async () => {
  const f = stub(200, { accepted: true })
  expect(await pushText(USER, '你好', RETRY_ID, BASIC)).toEqual({ accepted: true })
  expect(f.mock.calls[0][0]).toBe('/v1/vendor/platform_demo' + '/line/push') // 拆開：項目名稱換長一點時，整串不會被 Hub S3 當高熵字串
  expect(f.mock.calls[0][1].method).toBe('POST')
  expect(JSON.parse(f.mock.calls[0][1].body)).toEqual({ to: USER, text: '你好', retry_key: RETRY_ID, basic_id: BASIC })
})

it.each(['請先連結 LINE', 'LINE 連線已失效，請重新連結', '平台以後可能改的另一句話'])('409「%s」原樣顯示，並加一句到「我的連線」處理，不比對文字', async (detail) => {
  // 為什麼重要：兩種 409 要做的事不同，畫面不能自己改寫成同一句；也不能因為平台改文案就壞掉
  for (const call of [() => err(getBot()), push]) {
    stub(409, { detail })
    const e = await call()
    expect(e).toBeInstanceOf(ApiError)
    expect(e.status).toBe(409)
    expect(e.message).toContain(detail)
    expect(e.message).toContain('我的連線')
  }
})

it('account_changed（409）：原樣顯示、不加「我的連線」；帶 reason；其他 409 照舊加', async () => {
  // 為什麼重要：帳號換了不是連線問題，叫使用者去「我的連線」會把人帶去錯的地方
  stub(409, { detail: { message: '這個 LINE 官方帳號已經換了，這次沒有傳送。', reason: 'account_changed' } })
  const e = await push()
  expect(e.status).toBe(409)
  expect(e.reason).toBe('account_changed')
  expect(e.message).toBe('這個 LINE 官方帳號已經換了，這次沒有傳送。')
  expect(e.message).not.toContain('我的連線')
})

it('查帳號失敗（not_written，502）：保留「這次沒有傳送」，不補「可能已送出」', async () => {
  stub(502, { detail: { message: 'LINE 服務暫時無法使用，請稍後再試。　這次沒有傳送。', reason: 'not_written' } })
  const e = await push()
  expect(e.message).toBe('LINE 服務暫時無法使用，請稍後再試。　這次沒有傳送。')
  expect(e.message).not.toContain('可能已送出')
})

it.each([
  ['逾時', () => stub(504, {})],
  ['外框代發逾時', () => stub(504, { error: 'frame_fetch_failed' })],
  ['斷線', () => vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new TypeError('x')))],
  ['平台 502', () => stub(502, { detail: '服務暫時無法使用。' })],
  ['500', () => stub(500, { detail: '服務發生錯誤。' })],
])('%s：說「可能已送出」，並限定 24 小時內、沒有重新整理、收件人與內容沒改、帳號沒換才不會重複傳送', async (_n, arrange) => {
  // 為什麼重要：LINE 的 retry key 只存在畫面記憶體；重新整理後同一份內容會當成新的訊息，不能承諾一律不重複
  arrange()
  const msg = (await push()).message
  expect(msg).toContain('可能已送出')
  expect(msg).toContain('24 小時內、沒有重新整理頁面、收件人與內容沒改過、官方帳號沒換時，重按同一個按鈕不會重複傳送')
})

it('503（送出前擋下）與 LINE 明確拒絕（400、403）不說「可能已送出」', async () => {
  for (const [status, detail] of [[503, '服務暫時無法使用，請稍後再試。'], [400, 'LINE 拒絕這則訊息，請確認收件人 ID 與內容。'], [403, 'LINE 拒絕這次操作，請確認官方帳號的權限設定。']] as const) {
    stub(status, { detail })
    const e = await push()
    expect(e.message).toBe(detail)
  }
})

it('讀取的逾時不說「可能已送出」', async () => {
  stub(504, {})
  expect((await err(getBot())).message).not.toContain('可能已送出')
})

it('newRetryKey：標準 UUID v4；不依賴 crypto.randomUUID（沙箱 iframe 不一定是安全環境），每次不同', () => {
  const real = globalThis.crypto
  vi.stubGlobal('crypto', { getRandomValues: real.getRandomValues.bind(real) })
  const a = newRetryKey()
  const b = newRetryKey()
  expect(a).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/)
  expect(a).not.toBe(b)
})

// 後端確定沒送出的（連線沒建立、3xx、確定拒絕的 4xx、核對帳號失敗）：回 502＋reason not_written，畫面照實顯示，不補「可能已送出」
it.each([
  ['連線沒建立', 'LINE 服務暫時無法使用，請稍後再試。'],
  ['連線逾時', 'LINE 回應逾時，請稍後再試。'],
  ['轉址或確定拒絕的 4xx', 'LINE 服務暫時無法使用，請稍後再試。'],
])('推播確定沒送出（%s）：畫面顯示「這次沒有傳送」，不說「可能已送出」', async (_n, base) => {
  // 為什麼重要：說「可能已送出」會讓使用者白跑去向收件人確認，畫面也會把它記成不確定、之後多出錯誤的提醒
  stub(502, { detail: { message: base + '　這次沒有傳送。', reason: 'not_written' } })
  const e = await push()
  expect(e.message).toBe(base + '　這次沒有傳送。')
  expect(e.message).not.toContain('可能已送出')
  expect(e.reason).toBe('not_written')
})

it('2xx 但內容不是 JSON：推播說「可能已送出」（寫入類），讀官方帳號說中文的讀取失敗；都不是英文解析錯誤', async () => {
  // 為什麼重要：推播已被 LINE 收下時，使用者看到英文 JSON 解析錯誤會以為沒送出而重按
  vi.stubGlobal('fetch', vi.fn().mockImplementation(async () => new Response('<html>oops', { status: 200 })))
  const w = await push()
  expect(w.message).toContain('可能已送出')
  expect(w.message).not.toMatch(/JSON|Unexpected|token/i)
  const r = await err(getBot())
  expect(r.message).toBe('服務的回應讀不懂，請稍後再試。')
  expect(r.message).not.toContain('可能已送出')
})
