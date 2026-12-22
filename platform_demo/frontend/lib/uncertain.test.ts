import { afterEach, expect, it, vi } from 'vitest'
import { ApiError, call, postJson } from '../api'
import { uncertainWrite } from './uncertain'

afterEach(() => vi.unstubAllGlobals())

const MAYBE = '這次操作可能已完成，請先確認。'

const stub = (status: number, body: unknown) => vi.stubGlobal('fetch', vi.fn().mockImplementation(async () => new Response(JSON.stringify(body), { status })))
const run = (): Promise<unknown> => uncertainWrite(() => call('/x', postJson({})), MAYBE)
async function fail(p: Promise<unknown>): Promise<ApiError> {
  try { await p } catch (e) { return e as ApiError }
  throw new Error('應該要丟錯')
}

it('成功時原樣回傳', async () => {
  stub(200, { ok: true })
  expect(await run()).toEqual({ ok: true })
})

it('逾時、斷線、外框代發逾時 → 換成呼叫端的說明（共用層對 504 一律不看內容，沒說到要確認哪裡）', async () => {
  stub(504, {})
  expect((await fail(run())).message).toBe(MAYBE)
  stub(504, { error: 'frame_fetch_failed' })
  expect((await fail(run())).message).toBe(MAYBE)
  vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new TypeError('x')))
  expect((await fail(run())).message).toBe(MAYBE)
})

it('500、502（沒說過「可能」）→ 原訊息後接說明；說過「可能」的不重複', async () => {
  // 為什麼重要：500 時對方可能已經執行；叫使用者「稍後再試」會變成重複送出
  stub(500, { detail: '服務發生錯誤。' })
  expect((await fail(run())).message).toBe('服務發生錯誤。' + MAYBE)
  stub(502, { detail: '服務暫時無法使用。' })
  expect((await fail(run())).message).toBe('服務暫時無法使用。' + MAYBE)
  stub(502, { detail: '這則可能已送出。' })
  expect((await fail(run())).message).toBe('這則可能已送出。')
})

it('503（送出前擋下）與確定的錯誤（400、403、409）維持原訊息；reason 為 partial 的原樣保留', async () => {
  for (const status of [503, 400, 403, 409]) {
    stub(status, { detail: '原訊息。' })
    expect((await fail(run())).message).toBe('原訊息。')
  }
  stub(502, { detail: { message: '做到一半。', reason: 'partial', extra: 1 } })
  const e = await fail(run())
  expect(e.message).toBe('做到一半。')
  expect(e.reason).toBe('partial')
  expect(e.detail?.extra).toBe(1)
})

it('非 ApiError 的例外原樣丟出', async () => {
  await expect(uncertainWrite(async () => { throw new RangeError('x') }, MAYBE)).rejects.toBeInstanceOf(RangeError)
})

it('reason 是 not_written（後端確定還沒送出）→ 原樣丟出，不補說明；500、502 也一樣', async () => {
  // 為什麼重要：後端確定沒送出，再說「可能已完成」會讓使用者去找不存在的結果
  for (const status of [500, 502]) {
    stub(status, { detail: { message: '前置讀取失敗。　這次沒有寫入任何內容。', reason: 'not_written' } })
    const e = await fail(run())
    expect(e.message).toBe('前置讀取失敗。　這次沒有寫入任何內容。')
    expect(e.reason).toBe('not_written')
  }
})
