import { afterEach, expect, it, vi } from 'vitest'
import { fetchPage } from './api'

afterEach(() => vi.unstubAllGlobals())

it('fetchPage 把自己當免費能力：閘道逾時說「不會扣點」', async () => {
  // 為什麼重要：fetch 能力費為 0，後端回錯誤就一定沒收項目費；沿用付費能力的「可能已扣」會嚇到使用者
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(JSON.stringify({ detail: '服務回應逾時' }), { status: 504 })))
  await expect(fetchPage('https://a.example')).rejects.toThrow('不會扣點')
})
