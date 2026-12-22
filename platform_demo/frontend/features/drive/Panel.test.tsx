/// <reference types="vite/client" />
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'

vi.mock('./api', () => ({ listFolders: vi.fn(), createFolder: vi.fn() }))

import opsYaml from '../../../ops.yaml?raw'
import * as api from './api'
import Panel from './Panel'

const F1 = { name: '報表', url: 'https://drive.google.com/drive/folders/f1', created_at: '2026-12-01T00:00:00Z' }

beforeEach(() => {
  vi.mocked(api.listFolders).mockReset().mockResolvedValue([])
  vi.mocked(api.createFolder).mockReset()
})
afterEach(cleanup)

const nameBox = () => screen.getByRole('textbox', { name: /資料夾名稱/ }) as HTMLInputElement
const open = () => fireEvent.click(screen.getByRole('button', { name: '建立資料夾' }))

it('漂移守衛：ops.yaml 的兩支 API 與 drive.file 權限', () => {
  expect(opsYaml).toMatch(/path: \/folders, kind: read, conn: gdrive/)
  expect(opsYaml).toMatch(/path: \/folders, kind: write, conn: gdrive/)
  expect(opsYaml).toMatch(/^google_scopes:\n(  - [a-z.]+\n)*  - drive\.file$/m)
})

it('開啟時列出資料夾；網址是可選取的文字，不是連結', async () => {
  vi.mocked(api.listFolders).mockResolvedValue([F1])
  render(<Panel locked={false} />)
  await screen.findByText('報表')
  expect((screen.getByDisplayValue(F1.url) as HTMLInputElement).readOnly).toBe(true)
  expect(document.querySelector('a')).toBeNull()
})

it('資料夾名稱是第三方內容，當純文字顯示', async () => {
  vi.mocked(api.listFolders).mockResolvedValue([{ ...F1, name: '<img src=x onerror=alert(1)>' }])
  render(<Panel locked={false} />)
  await screen.findByText('<img src=x onerror=alert(1)>')
  expect(document.querySelector('img')).toBeNull()
})

it('空清單說明還沒有資料夾', async () => {
  render(<Panel locked={false} />)
  await screen.findByText(/還沒有/)
})

it('清單讀取遇到平台 409：直接顯示說明與到「我的連線」，可重新整理', async () => {
  vi.mocked(api.listFolders).mockRejectedValueOnce(new Error('請先連結 Google　請到平台的「我的連線」連結 Google 帳號後再試。'))
  render(<Panel locked={false} />)
  const a = await screen.findByRole('alert')
  expect(a.textContent).toContain('請先連結 Google')
  expect(a.textContent).toContain('我的連線')
  vi.mocked(api.listFolders).mockResolvedValue([F1])
  fireEvent.click(screen.getByRole('button', { name: '重新整理清單' }))
  await screen.findByText('報表')
  expect(screen.queryByRole('alert')).toBeNull()
})

it('建立前先顯示名稱並確認：未確認不呼叫；確認後只送一次，並重新整理清單', async () => {
  vi.mocked(api.createFolder).mockResolvedValue(F1)
  render(<Panel locked={false} />)
  await waitFor(() => expect(api.listFolders).toHaveBeenCalledTimes(1))
  fireEvent.change(nameBox(), { target: { value: ' 報表 ' } })
  open()
  expect(screen.getAllByText(/報表/).length).toBeGreaterThan(0)
  expect(api.createFolder).not.toHaveBeenCalled()
  const ok = screen.getByRole('button', { name: '確認送出' })
  fireEvent.click(ok)
  fireEvent.click(ok)
  await waitFor(() => expect(api.createFolder).toHaveBeenCalledTimes(1))
  expect(api.createFolder).toHaveBeenCalledWith('報表')
  await waitFor(() => expect(api.listFolders).toHaveBeenCalledTimes(2))
  expect(nameBox().value).toBe('')
})

it('空白、太長的名稱停用建立鈕', () => {
  render(<Panel locked={false} />)
  const btn = () => screen.getByRole('button', { name: '建立資料夾' }) as HTMLButtonElement
  for (const bad of ['', '   ', 'x'.repeat(101)]) {
    fireEvent.change(nameBox(), { target: { value: bad } })
    expect(btn().disabled).toBe(true)
  }
  fireEvent.change(nameBox(), { target: { value: 'x'.repeat(100) } })
  expect(btn().disabled).toBe(false)
})

it('建立失敗（可能已建立）：顯示原因、輸入保留、不自動重送', async () => {
  vi.mocked(api.createFolder).mockRejectedValue(new Error('Google 沒有明確回應，這個資料夾可能已經建立。請先重新整理清單確認'))
  render(<Panel locked={false} />)
  fireEvent.change(nameBox(), { target: { value: '保留' } })
  open()
  fireEvent.click(screen.getByRole('button', { name: '確認送出' }))
  const a = await screen.findByRole('alert')
  expect(a.textContent).toContain('可能已經建立')
  expect(nameBox().value).toBe('保留')
  expect(api.createFolder).toHaveBeenCalledTimes(1)
})

it('說明授權是整包、以整個平台為單位，標記只是過濾', () => {
  render(<Panel locked={false} />)
  const t = document.body.textContent ?? ''
  expect(t).toContain('整個平台')
  expect(t).toContain('過濾')
})

it('locked 時建立鈕停用', () => {
  render(<Panel locked />)
  fireEvent.change(nameBox(), { target: { value: 'a' } })
  expect((screen.getByRole('button', { name: '建立資料夾' }) as HTMLButtonElement).disabled).toBe(true)
})

it('建立處理中顯示「完成前請不要重新整理或關閉頁面」', async () => {
  let done!: () => void
  vi.mocked(api.createFolder).mockReturnValue(new Promise((res) => { done = () => res(F1) }))
  render(<Panel locked={false} />)
  await waitFor(() => expect(api.listFolders).toHaveBeenCalledTimes(1))
  fireEvent.change(nameBox(), { target: { value: '報表' } })
  open()
  fireEvent.click(screen.getByRole('button', { name: '確認送出' }))
  expect((await screen.findByRole('status', { name: '建立中…' })).textContent).toContain('完成前請不要重新整理或關閉頁面')
  done()
  await waitFor(() => expect(api.listFolders).toHaveBeenCalledTimes(2))
})
