import { afterEach, expect, it, vi } from 'vitest'
import { ApiError } from '../../api'
import { createFolder, listFolders } from './api'

afterEach(() => vi.unstubAllGlobals())

const stub = (status: number, body: unknown) => {
  const f = vi.fn().mockImplementation(async () => new Response(JSON.stringify(body), { status }))
  vi.stubGlobal('fetch', f)
  return f
}

it('listFolders／createFolder 的路徑與 body', async () => {
  const f = stub(200, { folders: [] })
  expect(await listFolders()).toEqual([])
  expect(f.mock.calls[0][0]).toBe('/v1/vendor/platform_demo/folders')
  stub(200, { name: 'a', url: 'u', created_at: '' })
  const g = stub(200, { name: 'a', url: 'u', created_at: '' })
  await createFolder('a')
  expect(g.mock.calls[0][0]).toBe('/v1/vendor/platform_demo/folders')
  expect(JSON.parse(g.mock.calls[0][1].body)).toEqual({ name: 'a' })
})

it.each(['請先連結 Google', 'Google 授權已失效，請重新連結 Google 後再試', '平台以後可能改的另一句話'])(
  '409 直接顯示平台的 detail「%s」，並說明到「我的連線」連結',
  async (detail) => {
    stub(409, { detail })
    for (const run of [() => listFolders(), () => createFolder('a')]) {
      const e = await run().catch((x) => x)
      expect(e).toBeInstanceOf(ApiError)
      expect(e.message).toContain(detail)
      expect(e.message).toContain('我的連線')
    }
  },
)

it('其他錯誤照後端的說明，不加「我的連線」；建立逾時說「可能已經建立」', async () => {
  stub(507, { detail: 'Google 雲端硬碟空間不足，請清出空間後再試。' })
  expect((await listFolders().catch((x) => x)).message).toBe('Google 雲端硬碟空間不足，請清出空間後再試。')
  stub(504, {})
  expect((await createFolder('a').catch((x) => x)).message).toContain('可能已經建立')
})

it('建立資料夾結果不確定（500、502、504、斷線）：說「可能已經建立」並叫使用者先重新整理清單', async () => {
  // 為什麼重要：建立沒有去重；500 時資料夾可能已建立，說「稍後再試」會讓使用者多建一個
  for (const status of [500, 502, 504]) {
    stub(status, { detail: '任何文字' })
    const m = (await createFolder('a').catch((x) => x)).message
    expect(m).toContain('可能已經建立')
    expect(m).toContain('重新整理清單')
  }
  vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new TypeError('x')))
  expect((await createFolder('a').catch((x) => x)).message).toContain('可能已經建立')
})

it('建立資料夾：503 維持原訊息、400 不說「可能」；列出清單的 500 不說「可能已經建立」', async () => {
  stub(503, { detail: '服務暫時無法使用，請稍後再試。' })
  expect((await createFolder('a').catch((x) => x)).message).toBe('服務暫時無法使用，請稍後再試。')
  stub(400, { detail: 'Google 不接受這次送出的內容，請確認後再試。' })
  expect((await createFolder('a').catch((x) => x)).message).not.toContain('可能')
  stub(500, { detail: '讀取失敗。' })
  expect((await listFolders().catch((x) => x)).message).toBe('讀取失敗。')
})
