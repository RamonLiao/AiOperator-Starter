import { afterEach, expect, it, vi } from 'vitest'
import { ApiError } from '../../api'
import { appendRow, readSheet } from './api'

afterEach(() => vi.unstubAllGlobals())

const stub = (status: number, body: unknown) => {
  const f = vi.fn().mockImplementation(async () => new Response(JSON.stringify(body), { status }))
  vi.stubGlobal('fetch', f)
  return f
}

it('readSheet／appendRow 只打本項目的路徑，body 是 JSON', async () => {
  const f = stub(200, { title: 't', rows: [] })
  await readSheet('https://docs.google.com/spreadsheets/d/x')
  expect(f.mock.calls[0][0]).toBe('/v1/vendor/platform_demo/sheet/read')
  expect(JSON.parse(f.mock.calls[0][1].body)).toEqual({ url: 'https://docs.google.com/spreadsheets/d/x' })
  await appendRow('u', ['=1+1', 'b'])
  expect(f.mock.calls[1][0]).toBe('/v1/vendor/platform_demo/sheet/append')
  expect(JSON.parse(f.mock.calls[1][1].body)).toEqual({ url: 'u', cells: ['=1+1', 'b'] })
})

it.each(['請先連結 Google', 'Google 授權已失效，請重新連結 Google 後再試', '平台以後可能改的另一句話'])(
  '409 直接顯示平台的 detail「%s」，並說明到「我的連線」連結',
  async (detail) => {
    // 為什麼重要：平台 409 的文字是給使用者看的；不比對文字，任何 409 都照顯示並指路，改文案也不會壞
    stub(409, { detail })
    const e = await readSheet('u').catch((x) => x)
    expect(e).toBeInstanceOf(ApiError)
    expect(e.status).toBe(409)
    expect(e.message).toContain(detail)
    expect(e.message).toContain('我的連線')
  },
)

it('409 在寫入時也一樣；其他錯誤不加「我的連線」', async () => {
  stub(409, { detail: '請先連結 Google' })
  expect((await appendRow('u', ['a']).catch((x) => x)).message).toContain('我的連線')
  for (const status of [400, 403, 404, 429, 502, 507]) {
    stub(status, { detail: '後端說明' })
    const e = await readSheet('u').catch((x) => x)
    expect(e.message).toBe('後端說明')
  }
})

it('新增一列結果不確定（500、502、504、斷線）：說「可能已經寫入」並叫使用者先重新讀取，不看 body', async () => {
  // 為什麼重要：新增一列沒有去重；500 時 Google 可能已寫入，說「稍後再試」會讓使用者多寫一列
  for (const status of [500, 502, 504]) {
    stub(status, { detail: '任何文字' })
    const m = (await appendRow('u', ['a']).catch((x) => x)).message
    expect(m).toContain('可能已經寫入')
    expect(m).toContain('最下面')
    expect(m).not.toContain('前 10 列')
  }
  vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new TypeError('x')))
  expect((await appendRow('u', ['a']).catch((x) => x)).message).toContain('可能已經寫入')
})

it('新增一列：503 是送出前擋下，維持原訊息；確定的錯誤（400）也不說「可能」', async () => {
  stub(503, { detail: '服務暫時無法使用，請稍後再試。' })
  expect((await appendRow('u', ['a']).catch((x) => x)).message).toBe('服務暫時無法使用，請稍後再試。')
  stub(400, { detail: 'Google 不接受這次送出的內容，請確認後再試。' })
  expect((await appendRow('u', ['a']).catch((x) => x)).message).not.toContain('可能')
})

it('讀取（/sheet/read）500 不說「可能已經寫入」', async () => {
  stub(500, { detail: '讀取失敗。' })
  expect((await readSheet('u').catch((x) => x)).message).toBe('讀取失敗。')
})

it('前置讀取失敗（後端帶 reason: not_written）：只說沒有寫入，不補「可能已經寫入」；走真實的共用層', async () => {
  // 為什麼重要：後端確定沒寫，畫面卻說可能已寫入，使用者會去試算表找一列不存在的資料，或不敢重送
  const NOT = '　這次沒有寫入任何內容。'
  for (const [status, msg] of [[500, 'Google 服務暫時無法使用，請稍後再試。'], [502, 'Google 回應逾時，請稍後再試。'], [403, 'Google 拒絕這次操作。'], [502, 'Google 回傳的內容太大，無法讀取。']] as const) {
    stub(status, { detail: { message: msg + NOT, reason: 'not_written' } })
    const e = await appendRow('u', ['a']).catch((x) => x)
    expect(e).toBeInstanceOf(ApiError)
    expect(e.status).toBe(status)
    expect(e.reason).toBe('not_written')
    expect(e.message).toBe(msg + NOT)
    expect(e.message).not.toContain('可能已經寫入')
  }
  // 409（授權失效）仍指路到「我的連線」，且不補不確定說明
  stub(409, { detail: { message: 'Google 授權已失效，請重新連結 Google 後再試' + NOT, reason: 'not_written' } })
  const e409 = await appendRow('u', ['a']).catch((x) => x)
  expect(e409.message).toContain('我的連線')
  expect(e409.message).not.toContain('可能已經寫入')
})

it('寫入步驟失敗、前端自己遇到的斷線與外框 504（沒有 not_written）仍說「可能已經寫入」', async () => {
  stub(502, { detail: 'Google 服務暫時無法使用，請稍後再試。' })
  expect((await appendRow('u', ['a']).catch((x) => x)).message).toContain('可能已經寫入')
  stub(504, { detail: { message: 'x', reason: 'not_written' } }) // 504 不讀 body：就算帶了也不採信
  expect((await appendRow('u', ['a']).catch((x) => x)).message).toContain('可能已經寫入')
  stub(504, { error: 'frame_fetch_failed' })
  expect((await appendRow('u', ['a']).catch((x) => x)).message).toContain('可能已經寫入')
  vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new TypeError('x')))
  expect((await appendRow('u', ['a']).catch((x) => x)).message).toContain('可能已經寫入')
})

// 讀取沒有副作用：失敗時不能說「可能已完成」，那會讓使用者以為試算表已被改動。寫入類則要提醒可能已寫入。
const failures: [string, () => void][] = [
  ['斷線', () => vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new TypeError('Failed to fetch')))],
  ['504', () => stub(504, { error: 'frame_fetch_failed' })],
  ['2xx 但不是 JSON', () => vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response('<html>', { status: 200 })))],
]

it.each(failures)('readSheet 失敗（%s）：只讀取，不說「可能已完成」', async (_n, setup) => {
  setup()
  const e = await readSheet('u').catch((x) => x)
  expect(e).toBeInstanceOf(ApiError)
  expect(e.message).not.toContain('可能已完成')
  expect(e.message).not.toContain('可能已經寫入')
})

it.each(failures)('appendRow 失敗（%s）：仍說可能已寫入', async (_n, setup) => {
  setup()
  const e = await appendRow('u', ['a']).catch((x) => x)
  expect(e).toBeInstanceOf(ApiError)
  expect(e.message).toContain('可能已經寫入')
})
