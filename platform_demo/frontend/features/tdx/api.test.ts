import { afterEach, expect, it, vi } from 'vitest'
import { ApiError } from '../../api'
import { listStations } from './api'

afterEach(() => vi.unstubAllGlobals())

const stub = (status: number, body: unknown) => {
  const f = vi.fn().mockImplementation(async () => new Response(JSON.stringify(body), { status }))
  vi.stubGlobal('fetch', f)
  return f
}

it('listStations 只 GET /stations，不帶任何參數', async () => {
  const f = stub(200, { configured: true, stations: [{ id: 'a', name: 'b', address: 'c' }] })
  expect(await listStations()).toEqual({ configured: true, stations: [{ id: 'a', name: 'b', address: 'c' }] })
  expect(f.mock.calls[0][0]).toBe('/v1/vendor/platform_demo/stations')
  expect(f.mock.calls[0][1]).toBeUndefined()
})

it('沒設定時 stations 一律當空陣列', async () => {
  stub(200, { configured: false })
  expect(await listStations()).toEqual({ configured: false, stations: [] })
})

it.each([null, [], 'x', { stations: [] }, { configured: 'yes', stations: [] }, { configured: true, stations: {} }])(
  '回應形狀不對（%j）→ 丟出說明，不讓畫面拿到壞資料',
  async (bad) => {
    stub(200, bad)
    const e = await listStations().catch((x) => x)
    expect(e).toBeInstanceOf(Error)
    expect(e.message).toMatch(/無法讀取|請稍後/)
  },
)

it('金鑰不正確（409）與其他錯誤：照後端的 detail 顯示，不加「我的連線」', async () => {
  stub(409, { detail: 'TDX 金鑰不正確。請管理員檢查 TDX_CLIENT_ID 與 TDX_CLIENT_SECRET。' })
  const e = await listStations().catch((x) => x)
  expect(e).toBeInstanceOf(ApiError)
  expect(e.message).toContain('TDX_CLIENT_ID')
  expect(e.message).not.toContain('我的連線')
})

it('讀取逾時說「請稍後再試」，不說可能已完成', async () => {
  stub(504, { detail: 'x' })
  const e = await listStations().catch((x) => x)
  expect(e.message).toBe('回應逾時，請稍後再試。')
})
