/// <reference types="vite/client" />
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'

vi.mock('./api', () => ({ readImage: vi.fn() }))
vi.mock('./resize', () => ({ resizeForOcr: vi.fn() }))

import opsYaml from '../../../ops.yaml?raw'
import * as api from './api'
import Panel, { CAP_EST_USD, EST_USD } from './Panel'
import { resizeForOcr } from './resize'

const line = opsYaml.split('\n').find((l) => l.includes('path: /ocr,'))!
const opsNum = (k: string) => line.match(new RegExp('[ ,{]' + k + ': ([0-9.]+)'))?.[1]
const IMG = { b64: 'QUJD', mime: 'image/jpeg' as const }

beforeEach(() => {
  vi.mocked(api.readImage).mockReset()
  vi.mocked(resizeForOcr).mockReset()
  vi.mocked(resizeForOcr).mockResolvedValue(IMG)
})
afterEach(cleanup)

const pick = (name = 'a.jpg') => {
  const input = screen.getByLabelText(/選擇圖片/) as HTMLInputElement
  fireEvent.change(input, { target: { files: [new File(['x'], name, { type: 'image/jpeg' })] } })
}
const open = () => fireEvent.click(screen.getByRole('button', { name: '辨識文字（會扣點）' }))
const confirm = () => fireEvent.click(screen.getByRole('button', { name: '確認送出' }))
const trigger = () => screen.getByRole('button', { name: '辨識文字（會扣點）' }) as HTMLButtonElement

it('漂移守衛：金額常數與確認框都等於 ops.yaml 的 POST /ocr', async () => {
  expect(EST_USD).toBe(opsNum('est_usd'))
  expect(CAP_EST_USD).toBe(opsNum('cap_est_usd'))
  render(<Panel locked={false} />)
  pick()
  await waitFor(() => expect(trigger().disabled).toBe(false))
  open()
  const text = document.body.textContent ?? ''
  expect(text).toContain('項目 US$' + opsNum('est_usd'))
  expect(text).toContain('預估約 US$' + opsNum('cap_est_usd'))
})

it('沒選圖片時按鈕停用；選圖後先縮圖，按確認才送出縮好的結果', async () => {
  vi.mocked(api.readImage).mockResolvedValue('發票')
  render(<Panel locked={false} />)
  expect(trigger().disabled).toBe(true)
  pick()
  await waitFor(() => expect(trigger().disabled).toBe(false))
  expect(resizeForOcr).toHaveBeenCalledTimes(1)
  open()
  expect(api.readImage).not.toHaveBeenCalled()
  confirm()
  await waitFor(() => expect(api.readImage).toHaveBeenCalledWith(IMG))
  await screen.findByText('發票')
})

it('縮完仍過大：顯示說明、不能送出', async () => {
  // 為什麼重要：硬送只會被閘道擋下，使用者看到的是看不懂的錯誤
  vi.mocked(resizeForOcr).mockRejectedValue(new Error('圖片仍然太大，請裁切後再試。'))
  render(<Panel locked={false} />)
  pick()
  expect((await screen.findByRole('alert')).textContent).toContain('圖片仍然太大，請裁切後再試。')
  expect(trigger().disabled).toBe(true)
  expect(api.readImage).not.toHaveBeenCalled()
})

it('改選另一張圖：舊圖縮完晚回來不能蓋掉新圖', async () => {
  let first!: (v: typeof IMG) => void
  vi.mocked(resizeForOcr)
    .mockReturnValueOnce(new Promise((r) => (first = r)))
    .mockResolvedValueOnce({ b64: 'TkVX', mime: 'image/jpeg' })
  vi.mocked(api.readImage).mockResolvedValue('x')
  render(<Panel locked={false} />)
  pick('old.jpg')
  pick('new.jpg')
  await waitFor(() => expect(trigger().disabled).toBe(false))
  first(IMG)
  await new Promise((r) => setTimeout(r, 0))
  open()
  confirm()
  await waitFor(() => expect(api.readImage).toHaveBeenCalledWith({ b64: 'TkVX', mime: 'image/jpeg' }))
})

it('縮圖進行中按鈕停用', async () => {
  let done!: (v: typeof IMG) => void
  vi.mocked(resizeForOcr).mockReturnValue(new Promise((r) => (done = r)))
  render(<Panel locked={false} />)
  pick()
  expect(trigger().disabled).toBe(true)
  done(IMG)
  await waitFor(() => expect(trigger().disabled).toBe(false))
})

it('送出中再按不重送', async () => {
  let done!: (v: string) => void
  vi.mocked(api.readImage).mockReturnValue(new Promise((r) => (done = r)))
  render(<Panel locked={false} />)
  pick()
  await waitFor(() => expect(trigger().disabled).toBe(false))
  open()
  const ok = screen.getByRole('button', { name: '確認送出' })
  fireEvent.click(ok)
  fireEvent.click(ok)
  fireEvent.click(await screen.findByRole('button', { name: '辨識中…' }))
  expect(api.readImage).toHaveBeenCalledTimes(1)
  done('ok')
})

it.each([
  ['402', '點數不足，這次不會扣點。請先儲值後再試。'],
  ['429', '目前同時使用的人太多，這次不會扣點。請稍後再試。'],
])('%s 的說明顯示在 role="alert"', async (_s, msg) => {
  vi.mocked(api.readImage).mockRejectedValue(new Error(msg))
  render(<Panel locked={false} />)
  pick()
  await waitFor(() => expect(trigger().disabled).toBe(false))
  open()
  confirm()
  expect((await screen.findByRole('alert')).textContent).toContain(msg)
})

it('不顯示預覽圖、不產生 data: 圖片；辨識結果當純文字', async () => {
  // 為什麼重要：預覽要用內嵌或暫存網址的圖片，工具頁規範禁用；使用者的圖也不該多一份在 DOM 裡
  vi.mocked(api.readImage).mockResolvedValue('<img src=x onerror=alert(1)>')
  render(<Panel locked={false} />)
  pick()
  await waitFor(() => expect(trigger().disabled).toBe(false))
  open()
  confirm()
  await screen.findByText(/<img src=x/)
  expect(document.querySelector('img')).toBeNull()
  expect(document.body.innerHTML).not.toMatch(new RegExp('da' + 'ta:|blo' + 'b:'))
})

it('確認框說明圖片會先縮小、身分資料先遮罩', async () => {
  render(<Panel locked={false} />)
  pick()
  await waitFor(() => expect(trigger().disabled).toBe(false))
  open()
  expect(document.body.textContent).toMatch(/遮罩/)
})

it('縮圖中與辨識中：檔案欄停用，完成後恢復', async () => {
  // 為什麼重要：處理中換圖，舊圖的文字會顯示在新圖旁，使用者會把它當成新圖的結果
  const fileInput = () => screen.getByLabelText(/選擇圖片/) as HTMLInputElement
  let resized!: (v: typeof IMG) => void
  vi.mocked(resizeForOcr).mockReturnValue(new Promise((r) => (resized = r)))
  let done!: (v: string) => void
  vi.mocked(api.readImage).mockReturnValue(new Promise((r) => (done = r)))
  render(<Panel locked={false} />)
  expect(fileInput().disabled).toBe(false)
  pick()
  await waitFor(() => expect(fileInput().disabled).toBe(true))
  resized(IMG)
  await waitFor(() => expect(fileInput().disabled).toBe(false))
  open()
  confirm()
  await waitFor(() => expect(fileInput().disabled).toBe(true))
  done('舊圖文字')
  await screen.findByText('舊圖文字')
  expect(fileInput().disabled).toBe(false)
})

it('選新圖：舊圖的辨識錯誤一起清掉', async () => {
  vi.mocked(api.readImage).mockRejectedValue(new Error('辨識失敗，這次不會扣點。'))
  render(<Panel locked={false} />)
  pick('old.jpg')
  await waitFor(() => expect(trigger().disabled).toBe(false))
  open()
  confirm()
  expect((await screen.findByRole('alert')).textContent).toContain('辨識失敗')
  pick('new.jpg')
  await waitFor(() => expect(screen.queryByRole('alert')).toBeNull())
})
