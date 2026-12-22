import { afterEach, expect, it, vi } from 'vitest'
import { ApiError } from '../../api'
import { createEvent, getEvent, listEvents, newEventId } from './api'

afterEach(() => vi.unstubAllGlobals())

const stub = (status: number, body: unknown) => {
  const f = vi.fn().mockImplementation(async () => new Response(JSON.stringify(body), { status }))
  vi.stubGlobal('fetch', f)
  return f
}
const DRAFT = { title: '開會', date: '2026-12-14', start_time: '09:00', end_time: '10:30' }

it('listEvents 打 GET /events；createEvent 打 POST /events，body 帶 event_id', async () => {
  const f = stub(200, { events: [] })
  expect(await listEvents()).toEqual([])
  expect(f.mock.calls[0][0]).toBe('/v1/vendor/platform_demo/events')
  const g = stub(200, { created: true, event: null })
  await createEvent(DRAFT, 'abc123')
  expect(g.mock.calls[0][0]).toBe('/v1/vendor/platform_demo/events')
  expect(JSON.parse(g.mock.calls[0][1].body)).toEqual({ ...DRAFT, event_id: 'abc123' })
})

it('newEventId：32 位小寫十六進位（符合 Google 的 a–v、0–9、5–1024），每次不同，不靠 randomUUID', () => {
  const ids = new Set(Array.from({ length: 50 }, newEventId))
  expect(ids.size).toBe(50)
  for (const id of ids) expect(id).toMatch(/^[0-9a-f]{32}$/)
  // 沙箱 iframe 不一定是 secure context，randomUUID 不存在
  const orig = crypto.randomUUID
  // @ts-expect-error 模擬沒有 randomUUID 的環境
  crypto.randomUUID = undefined
  try {
    expect(newEventId()).toMatch(/^[0-9a-f]{32}$/)
  } finally {
    crypto.randomUUID = orig
  }
})

it('409 直接顯示平台的 detail，並說明到「我的連線」連結（讀取與建立都一樣）', async () => {
  stub(409, { detail: '平台以後可能改的另一句話' })
  for (const run of [() => listEvents(), () => createEvent(DRAFT, 'abc123')]) {
    const e = await run().catch((x) => x)
    expect(e).toBeInstanceOf(ApiError)
    expect(e.message).toContain('平台以後可能改的另一句話')
    expect(e.message).toContain('我的連線')
  }
})

it('建立逾時、斷線：說「可能已建立」，同一份內容重送不會重複；讀取逾時只說稍後再試', async () => {
  stub(504, {})
  const w = await createEvent(DRAFT, 'abc123').catch((x) => x)
  expect(w.message).toContain('可能已建立')
  expect(w.message).toContain('確認有沒有建立')
  expect(w.message).toMatch(/沒有重新整理頁面/)
  expect(w.message).toMatch(/內容也沒改/)
  expect((await listEvents().catch((x) => x)).message).not.toContain('可能已建立')
  vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new TypeError('x')))
  expect((await createEvent(DRAFT, 'abc123').catch((x) => x)).message).toContain('可能已建立')
})

it('getEvent 打 GET /event?event_id=…（代號編碼）；讀取逾時只說稍後再試，不說可能已建立', async () => {
  const f = stub(200, { found: true, event: null })
  expect(await getEvent('abc123')).toEqual({ found: true, event: null })
  expect(f.mock.calls[0][0]).toBe('/v1/vendor/platform_demo/event?event_id=abc123')
  stub(504, {})
  expect((await getEvent('abc123').catch((x) => x)).message).not.toContain('可能已建立')
})
