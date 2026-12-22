/// <reference types="vite/client" />
import { afterEach, expect, it, vi } from 'vitest'
import opsYaml from '../../../ops.yaml?raw'
import { ApiError, describeUploadError, discardPending, inspectFile, keepFile, listFiles, listPending, removeSaved, uploadFile, uploadSupported } from './api'

const BASE = '/v1/vendor/platform_demo'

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

// 為什麼重要：沒登記在 ops.yaml 的 API，上平台後會被閘道擋掉（404），本機測試卻是綠的；改了任一邊這裡會先紅
it('ops.yaml 登記了前端會呼叫的六支 API，kind 對（讀 read、其餘 write）', () => {
  for (const [method, path, kind] of [
    ['POST', '/files/inspect', 'write'], ['POST', '/files/keep', 'write'], ['GET', '/files/saved', 'read'],
    ['GET', '/files/pending', 'read'], ['POST', '/files/discard', 'write'], ['POST', '/files/remove', 'write'],
  ]) {
    expect(opsYaml).toMatch(new RegExp(`method: ${method}, path: ${path}, kind: ${kind}`))
  }
})

it('inspectFile 以 POST 送 JSON {file_id}', async () => {
  reply(200, { size: 3, sha256: 'ab' })
  expect(await inspectFile('fid')).toEqual({ size: 3, sha256: 'ab' })
  const [url, init] = vi.mocked(fetch).mock.calls[0] as [string, RequestInit]
  expect(url).toBe(BASE + '/files/inspect')
  expect(init.method).toBe('POST')
  expect(JSON.parse(init.body as string)).toEqual({ file_id: 'fid' })
})

it('keepFile 以 POST 送 JSON {file_id, name}', async () => {
  reply(200, { path: 'a.pdf', size: 3, created_at: 't' })
  await keepFile('fid', 'a.pdf')
  const [url, init] = vi.mocked(fetch).mock.calls[0] as [string, RequestInit]
  expect(url).toBe(BASE + '/files/keep')
  expect(JSON.parse(init.body as string)).toEqual({ file_id: 'fid', name: 'a.pdf' })
})

it('listFiles 取 {files}、listPending 以 GET 取清單', async () => {
  reply(200, { files: [{ path: 'a', size: 1, created_at: 't' }], truncated: true })
  const saved = await listFiles()
  expect(saved.files[0].path).toBe('a')
  expect(saved.truncated).toBe(true)
  reply(200, { files: [] }) // 後端沒給就當沒有被截斷
  expect((await listFiles()).truncated).toBe(false)
  expect(vi.mocked(fetch).mock.calls[0][0]).toBe(BASE + '/files/saved')
  reply(200, { pending: [{ file_id: 'f', name: 'a', size: 1, created_at: 't', expires_at: 't' }], truncated: false })
  expect((await listPending()).pending[0].file_id).toBe('f')
  const [url, init] = vi.mocked(fetch).mock.calls[0] as [string, RequestInit | undefined]
  expect(url).toBe(BASE + '/files/pending')
  expect(init).toBeUndefined()
})

it('discardPending 只送 {file_id}；removeSaved 只送 {path}', async () => {
  // 為什麼重要：刪暫存與刪已保存是兩種不同的刪法，欄位混了就會刪錯東西
  reply(200, { deleted: 1 })
  await discardPending('fid')
  let [url, init] = vi.mocked(fetch).mock.calls[0] as [string, RequestInit]
  expect(url).toBe(BASE + '/files/discard')
  expect(init.method).toBe('POST')
  expect(JSON.parse(init.body as string)).toEqual({ file_id: 'fid' })
  await removeSaved('a.pdf')
  ;[url, init] = vi.mocked(fetch).mock.calls[1] as [string, RequestInit]
  expect(url).toBe(BASE + '/files/remove')
  expect(JSON.parse(init.body as string)).toEqual({ path: 'a.pdf' })
})

it('錯誤帶 HTTP 狀態碼（404 代表檔案已不存在）', async () => {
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
  [503, '登入狀態已過期，請重新整理頁面後再操作一次。'],
])('錯誤 %i：顯示後端 detail 原句', async (status, detail) => {
  reply(status, { detail })
  await expect(keepFile('fid', 'a')).rejects.toThrow(detail)
})

it('沒有 detail（平台閘道自己擋下）時不丟出英文代碼', async () => {
  reply(429, { error: 'rate_limited' })
  const e = await listFiles().catch((x) => x)
  expect(e.message).toMatch(/[一-鿿]/)
  expect(e.message).not.toContain('rate_limited')
})

// 為什麼重要：寫入遇到 5xx，檔案可能其實已保存或已刪除；說「失敗」會讓使用者重按而重複操作
it.each([
  ['保存', () => keepFile('fid', 'a')],
  ['刪除暫存檔', () => discardPending('fid')],
  ['刪除已保存檔', () => removeSaved('a')],
])('%s遇到 5xx：說「無法確定是否完成」，要使用者先確認清單', async (_n, run) => {
  for (const status of [500, 502]) {
    reply(status, { detail: '服務暫時無法使用，請稍後再試。' })
    const e = await run().catch((x) => x)
    expect(e).toBeInstanceOf(ApiError)
    expect(e.status).toBe(status)
    expect(e.message).toContain('無法確定')
    expect(e.message).not.toContain('失敗')
  }
})

it('讀取（inspect、清單）遇到 5xx 保留原句；寫入的 4xx 也保留原句', async () => {
  reply(502, { detail: '服務暫時無法使用，請稍後再試。' })
  await expect(inspectFile('fid')).rejects.toThrow('服務暫時無法使用，請稍後再試。')
  await expect(listFiles()).rejects.toThrow('服務暫時無法使用，請稍後再試。')
  reply(409, { detail: '已經有同名的檔案，請換一個檔名再保存。' })
  await expect(keepFile('fid', 'a')).rejects.toThrow('已經有同名的檔案')
})

it('寫入斷線或逾時：說可能已完成、請先確認', async () => {
  vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new TypeError('x')))
  expect((await removeSaved('a').catch((e) => e)).message).toContain('可能已完成')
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

// 讀取沒有副作用：inspectFile 失敗時不能說「可能已完成」；keepFile 是寫入，仍要說
const failures: [string, () => void][] = [
  ['斷線', () => vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new TypeError('Failed to fetch')))],
  ['504', () => reply(504, { error: 'frame_fetch_failed' })],
  ['2xx 但不是 JSON', () => vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: true, status: 200, json: async () => { throw new SyntaxError('Unexpected token <') } }))],
]

it.each(failures)('inspectFile 失敗（%s）：只讀取，不說「可能已完成」', async (_n, setup) => {
  setup()
  const e = await inspectFile('fid').catch((x) => x)
  expect(e).toBeInstanceOf(ApiError)
  expect(e.message).not.toContain('可能已完成')
})

it.each(failures)('keepFile 失敗（%s）：仍說這次操作可能已完成', async (_n, setup) => {
  setup()
  const e = await keepFile('fid', 'a.pdf').catch((x) => x)
  expect(e).toBeInstanceOf(ApiError)
  expect(e.message).toContain('可能已完成')
})
