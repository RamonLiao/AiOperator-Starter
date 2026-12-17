/// <reference types="vite/client" />
import { afterEach, expect, it, vi } from 'vitest'
import opsYaml from '../ops.yaml?raw'
import { ApiError, describeUploadError, discardPending, inspectFile, keepFile, listFiles, listPending, removeSaved, uploadFile, uploadSupported } from './api'

function reply(status: number, body: unknown) {
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: status < 400, status, json: async () => body }))
}
afterEach(() => {
  vi.unstubAllGlobals()
  delete (window as unknown as { aiop?: unknown }).aiop
})

const setAiop = (upload: unknown) => {
  ;(window as unknown as { aiop?: unknown }).aiop = upload === undefined ? {} : { upload }
}

// 為什麼重要：路徑前綴要和 ops.yaml 一致，否則上平台後全部 404；改了任一邊這裡會先紅
it('fetch 的路徑前綴與 ops.yaml 的 prefix 相同', async () => {
  const prefix = /^prefix:\s*(\S+)/m.exec(opsYaml)![1]
  reply(200, { files: [] })
  await listFiles()
  expect(vi.mocked(fetch).mock.calls[0][0]).toBe(prefix + '/files')
})

it('ops.yaml 登記了前端會呼叫的六支 API，kind 對（讀 read、其餘 write）', () => {
  for (const [method, path, kind] of [
    ['POST', '/inspect', 'write'], ['POST', '/keep', 'write'], ['GET', '/files', 'read'],
    ['GET', '/pending', 'read'], ['POST', '/discard', 'write'], ['POST', '/remove', 'write'],
  ]) {
    expect(opsYaml).toMatch(new RegExp(`method: ${method},\\s+path: ${path},\\s+kind: ${kind}`))
  }
})

it('inspectFile 以 POST 送 JSON {file_id}', async () => {
  reply(200, { size: 3, sha256: 'ab' })
  expect(await inspectFile('fid')).toEqual({ size: 3, sha256: 'ab' })
  const [url, init] = vi.mocked(fetch).mock.calls[0] as [string, RequestInit]
  expect(url).toBe('/v1/vendor/file_inbox/inspect')
  expect(init.method).toBe('POST')
  expect(JSON.parse(init.body as string)).toEqual({ file_id: 'fid' })
})

it('keepFile 以 POST 送 JSON {file_id, name}', async () => {
  reply(200, { path: 'a.pdf', size: 3, created_at: 't' })
  await keepFile('fid', 'a.pdf')
  const [url, init] = vi.mocked(fetch).mock.calls[0] as [string, RequestInit]
  expect(url).toBe('/v1/vendor/file_inbox/keep')
  expect(JSON.parse(init.body as string)).toEqual({ file_id: 'fid', name: 'a.pdf' })
})

it('listPending 以 GET /pending 取清單', async () => {
  reply(200, { pending: [{ file_id: 'f', name: 'a', size: 1, created_at: 't', expires_at: 't' }], truncated: false })
  expect((await listPending()).pending[0].file_id).toBe('f')
  const [url, init] = vi.mocked(fetch).mock.calls[0] as [string, RequestInit | undefined]
  expect(url).toBe('/v1/vendor/file_inbox/pending')
  expect(init).toBeUndefined()
})

it('discardPending 只送 {file_id}；removeSaved 只送 {path}', async () => {
  // 為什麼重要：刪暫存與刪已保存是兩種不同的刪法，欄位混了就會刪錯東西
  reply(200, { deleted: 1 })
  await discardPending('fid')
  let [url, init] = vi.mocked(fetch).mock.calls[0] as [string, RequestInit]
  expect(url).toBe('/v1/vendor/file_inbox/discard')
  expect(init.method).toBe('POST')
  expect(JSON.parse(init.body as string)).toEqual({ file_id: 'fid' })
  await removeSaved('a.pdf')
  ;[url, init] = vi.mocked(fetch).mock.calls[1] as [string, RequestInit]
  expect(url).toBe('/v1/vendor/file_inbox/remove')
  expect(JSON.parse(init.body as string)).toEqual({ path: 'a.pdf' })
})

it('錯誤帶 HTTP 狀態碼（404 代表檔案已不存在），沒有 detail 時也帶', async () => {
  reply(404, { detail: '檔案已不存在。' })
  await expect(discardPending('x')).rejects.toMatchObject({ message: '檔案已不存在。', status: 404 })
  reply(429, { error: 'rate_limited' })
  const e = await removeSaved('x').catch((x) => x)
  expect(e).toBeInstanceOf(ApiError)
  expect(e.status).toBe(429)
})

// 為什麼重要：後端的中文錯誤放在 detail，使用者要看得到原句
it.each([
  [404, '找不到這個檔案。暫存檔 3 天沒有保存會被自動刪除，請重新上傳。'],
  [409, '已經有同名的檔案，請換一個檔名再保存。'],
  [413, '檔案存放空間已滿，請先清出空間再試。'],
])('錯誤 %i：顯示後端 detail 原句', async (status, detail) => {
  reply(status, { detail })
  await expect(keepFile('fid', 'a')).rejects.toThrow(detail)
})

it('沒有 detail（平台閘道自己擋下）時用狀態碼備援訊息，不丟出英文', async () => {
  reply(429, { error: 'rate_limited' })
  await expect(listFiles()).rejects.toThrow('操作太頻繁，請稍後再試。')
  reply(500, 'oops')
  await expect(listFiles()).rejects.toThrow('操作失敗，請稍後再試。')
})

// ---- window.aiop.upload ----

it('沒有 window.aiop.upload：uploadSupported 為 false，uploadFile 以 unsupported 失敗', async () => {
  expect(uploadSupported()).toBe(false)
  await expect(uploadFile(new File(['x'], 'a.txt'), () => {})).rejects.toMatchObject({ code: 'unsupported' })
  setAiop(undefined)
  expect(uploadSupported()).toBe(false)
})

it('uploadFile 把 onProgress 與 signal 交給 window.aiop.upload，回傳平台的結果', async () => {
  const result = { file_id: 'f', name: 'a.txt', size: 1, expires_at: 't' }
  const upload = vi.fn().mockResolvedValue(result)
  setAiop(upload)
  const onProgress = vi.fn()
  const ac = new AbortController()
  const file = new File(['x'], 'a.txt')
  expect(uploadSupported()).toBe(true)
  expect(await uploadFile(file, onProgress, ac.signal)).toEqual(result)
  expect(upload).toHaveBeenCalledWith(file, { onProgress, signal: ac.signal })
})

// 為什麼重要：bridge 與平台各種失敗的 .code 都要變成一句看得懂的中文與下一步，不能把英文代碼給使用者看
it.each(['unsupported', 'too_large', 'empty_file', 'aborted', 'timeout', 'network', 'rate_limited', 'quota_exceeded', 'unauthorized', 'not_found', 'forbidden', 'busy', 'unavailable'])(
  '上傳錯誤代碼 %s → 中文訊息',
  (code) => {
    const msg = describeUploadError(Object.assign(new Error('x'), { code }))
    expect(msg).toMatch(/[一-鿿]/)
    expect(msg).not.toContain(code)
  },
)

it('沒見過的錯誤代碼與非 Error 值用通用訊息', () => {
  expect(describeUploadError({ code: 'weird' })).toBe('上傳失敗，請稍後再試。')
  expect(describeUploadError(null)).toBe('上傳失敗，請稍後再試。')
  expect(describeUploadError(undefined)).toBe('上傳失敗，請稍後再試。')
})
