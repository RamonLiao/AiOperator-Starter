import { afterEach, expect, it, vi } from 'vitest'
import { getNote, saveNote } from './api'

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
