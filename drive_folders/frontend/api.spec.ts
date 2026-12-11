/// <reference types="vite/client" />
import { afterEach, expect, it, vi } from 'vitest'
import opsYaml from '../ops.yaml?raw'
import { createFolder, listFolders } from './api'

function reply(status: number, body: unknown) {
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: status < 400, status, json: async () => body }))
}
afterEach(() => vi.unstubAllGlobals())

const FOLDER = { id: 'f1', name: '專案甲', url: 'https://drive.google.com/drive/folders/f1', created_at: '2026-12-06T01:02:03.000Z' }

// 為什麼重要：路徑前綴要和 ops.yaml 一致，否則上平台後全部 404；改了任一邊這裡會先紅
it('fetch 的路徑前綴與 ops.yaml 的 prefix 相同', async () => {
  const prefix = /^prefix:\s*(\S+)/m.exec(opsYaml)![1]
  reply(200, { folders: [] })
  await listFolders()
  expect(vi.mocked(fetch).mock.calls[0][0]).toBe(prefix + '/folders')
})

it('createFolder 以 POST 送 JSON {name}', async () => {
  reply(200, FOLDER)
  expect(await createFolder('專案甲')).toEqual(FOLDER)
  const [url, init] = vi.mocked(fetch).mock.calls[0] as [string, RequestInit]
  expect(url).toBe('/v1/vendor/drive_folders/folders')
  expect(init.method).toBe('POST')
  expect(JSON.parse(init.body as string)).toEqual({ name: '專案甲' })
})

it('listFolders 回傳 folders 陣列', async () => {
  reply(200, { folders: [FOLDER] })
  expect(await listFolders()).toEqual([FOLDER])
})

// 為什麼重要：平台的 409「請先連結 Google」與後端的中文錯誤都放在 detail，使用者要看得到原句
it.each([
  [409, '請先連結 Google'],
  [409, 'Google 授權已失效，請重新連結 Google 後再試'],
  [507, 'Google 雲端硬碟空間不足，請清出空間後再試'],
  [400, '資料夾名稱最多 100 個字，請縮短後再試。'],
])('狀態 %i 有 detail 時原樣顯示', async (status, detail) => {
  reply(status, { detail })
  await expect(createFolder('x')).rejects.toThrow(detail)
})

// 為什麼重要：前端以 detail 文字顯示，不依賴狀態碼——401 若出現（平台的登入過期）也不能被說成 Google 授權問題
it('沒有 detail 時依狀態碼給中文說明；401 不是 Google 授權失效', async () => {
  reply(401, {})
  await expect(listFolders()).rejects.toThrow('操作失敗，請稍後再試。')
  reply(409, {})
  await expect(listFolders()).rejects.toThrow('請先連結 Google')
  reply(504, { error: 'x' })
  await expect(listFolders()).rejects.toThrow('Google 回應逾時，請稍後再試')
})

it('不認得的錯誤不外洩英文代碼，顯示通用說明', async () => {
  reply(500, { error: 'boom' })
  await expect(listFolders()).rejects.toThrow('操作失敗，請稍後再試。')
})

it('body 不是 JSON 也不會丟出英文的解析錯誤', async () => {
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: false, status: 502, json: async () => { throw new Error('x') } }))
  await expect(listFolders()).rejects.toThrow('操作失敗，請稍後再試。')
})
