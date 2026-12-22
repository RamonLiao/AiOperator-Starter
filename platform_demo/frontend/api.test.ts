import { afterEach, expect, it, vi } from 'vitest'
import { ApiError, call, postJson, request } from './api'

function mockFetch(status: number, body: unknown, ok = status < 400) {
  const f = vi.fn(async () => ({ ok, status, json: async () => body, blob: async () => new Blob(['x']) }) as unknown as Response)
  vi.stubGlobal('fetch', f)
  return f
}
afterEach(() => vi.unstubAllGlobals())

async function fail(p: Promise<unknown>): Promise<ApiError> {
  try { await p } catch (e) { return e as ApiError }
  throw new Error('應該要丟錯')
}

it('只呼叫 /v1/vendor/platform_demo 底下的路徑', async () => {
  const f = mockFetch(200, { ok: true })
  await call('/samples?case=ok')
  expect(f).toHaveBeenCalledWith('/v1/vendor/platform_demo/samples?case=ok', undefined)
})

it('detail 是字串：直接顯示', async () => {
  mockFetch(503, { detail: '範例資料暫時無法讀取。請稍後再試。' })
  const e = await fail(call('/samples'))
  expect(e).toBeInstanceOf(ApiError)
  expect(e.status).toBe(503)
  expect(e.message).toBe('範例資料暫時無法讀取。請稍後再試。')
})

it('detail 是物件（平台閘道格式）：顯示 message，reason 另存', async () => {
  mockFetch(409, { detail: { reason: 'version_conflict', message: '已被別人更新。' } })
  const e = await fail(call('/x'))
  expect(e.message).toBe('已被別人更新。')
  expect(e.reason).toBe('version_conflict')
})

it('只有 error 代碼：換成中文說明，代碼放 reason', async () => {
  mockFetch(413, { error: 'payload_too_large' })
  const e = await fail(call('/x', postJson({ a: 1 })))
  expect(e.reason).toBe('payload_too_large')
  expect(e.message).toMatch(/太大|太長/)
  expect(e.message).not.toContain('payload_too_large')
})

it('什麼格式都不是：給通用中文訊息，不顯示原文', async () => {
  mockFetch(500, { weird: '<html>secret</html>' })
  const e = await fail(call('/x'))
  expect(e.message).toMatch(/請稍後再試/)
  expect(e.message).not.toContain('secret')
})

it('504（R3）：GET 只說逾時；其他方法說「可能已完成，請先確認」，不看 body', async () => {
  // 為什麼重要：非 GET 逾時時上游可能已執行，叫使用者直接重試會重複寄信、重複扣點
  mockFetch(504, { detail: '服務回應逾時' })
  expect((await fail(call('/x'))).message).toBe('回應逾時，請稍後再試。')
  expect((await fail(call('/x', postJson({})))).message).toBe('回應逾時，這次操作可能已完成，請先確認再重試。')
  expect((await fail(call('/x', { method: 'PUT' }))).message).toBe('回應逾時，這次操作可能已完成，請先確認再重試。')
})

it('網路中斷：非 GET 同樣提醒可能已完成', async () => {
  vi.stubGlobal('fetch', vi.fn(async () => { throw new TypeError('Failed to fetch') }))
  const post = await fail(call('/x', postJson({})))
  expect(post.status).toBe(0)
  expect(post.message).toMatch(/可能已完成/)
  expect((await fail(call('/x'))).message).not.toMatch(/可能已完成/)
})

it('postJson 帶 JSON 標頭與 body', () => {
  const init = postJson({ a: 1 })
  expect(init.method).toBe('POST')
  expect(init.body).toBe('{"a":1}')
  expect((init.headers as Record<string, string>)['Content-Type']).toBe('application/json')
})

it('detail 是物件：整包放進 ApiError.detail（呼叫端取 message 以外的欄位用）', async () => {
  mockFetch(502, { detail: { message: '表單已建立', reason: 'partial', edit_url: 'https://example.com/items/a/edit' } })
  const e = await fail(call('/x'))
  expect(e.reason).toBe('partial')
  expect(e.detail).toEqual({ message: '表單已建立', reason: 'partial', edit_url: 'https://example.com/items/a/edit' })
})

it('2xx 但內容中斷或不是 JSON：寫入類是 status 0 的「可能已完成」，讀取類是中文讀取失敗；不出現英文解析錯誤', async () => {
  const bad = () => vi.stubGlobal('fetch', vi.fn().mockImplementation(async () => new Response('<html>oops', { status: 200 })))
  bad()
  const w = await fail(call('/x', postJson({})))
  expect(w).toBeInstanceOf(ApiError)
  expect(w.status).toBe(0)
  expect(w.message).toContain('可能已完成')
  const r = await fail(call('/x'))
  expect(r).toBeInstanceOf(ApiError)
  expect(r.message).toBe('服務的回應讀不懂，請稍後再試。')
  // 內容傳到一半中斷（body 讀取丟 TypeError）也一樣
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: true, status: 200, json: async () => { throw new TypeError('terminated') } } as unknown as Response))
  expect((await fail(call('/x', postJson({})))).message).toContain('可能已完成')
  expect((await fail(call('/x'))).message).toBe('服務的回應讀不懂，請稍後再試。')
})

it('opts.read：POST 也能宣告「只讀取」，斷線、504、讀不懂的 2xx 都用讀取類訊息；沒給就照 HTTP 方法', async () => {
  // 為什麼重要：有些讀取要用 POST 帶參數（讀試算表、檢查檔案）；照方法判斷會對沒有副作用的操作說「可能已完成」
  vi.stubGlobal('fetch', vi.fn(async () => { throw new TypeError('Failed to fetch') }))
  expect((await fail(call('/x', postJson({}), { read: true }))).message).toBe('連不上服務，請檢查網路後再試。')
  expect((await fail(request('/x', postJson({}), { read: true }))).status).toBe(0)
  expect((await fail(call('/x', postJson({})))).message).toContain('可能已完成')
  mockFetch(504, { error: 'frame_fetch_failed' })
  const t = await fail(call('/x', postJson({}), { read: true }))
  expect(t.message).toBe('回應逾時，請稍後再試。')
  expect(t.reason).toBe('frame_fetch_failed')
  vi.stubGlobal('fetch', vi.fn().mockImplementation(async () => new Response('<html>oops', { status: 200 })))
  const r = await fail(call('/x', postJson({}), { read: true }))
  expect(r.message).toBe('服務的回應讀不懂，請稍後再試。')
  expect(r.status).toBe(502)
})
