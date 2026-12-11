import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'

vi.mock('./api', () => ({
  listFolders: vi.fn(),
  createFolder: vi.fn(),
}))

import * as api from './api'
import Page from './Page'

const F1 = { id: 'f1', name: '專案甲', url: 'https://drive.google.com/drive/folders/f1', created_at: '2026-12-06T01:02:03.000Z' }
const F2 = { id: 'f2', name: '專案乙', url: 'https://drive.google.com/drive/folders/f2', created_at: '2026-12-07T01:02:03.000Z' }

beforeEach(() => {
  vi.mocked(api.listFolders).mockReset()
  vi.mocked(api.listFolders).mockResolvedValue([])
  vi.mocked(api.createFolder).mockReset()
})
afterEach(cleanup)

function type(text: string) {
  fireEvent.change(screen.getByRole('textbox', { name: '資料夾名稱' }), { target: { value: text } })
}
const createBtn = () => screen.getByRole('button', { name: /建立資料夾|建立中…/ }) as HTMLButtonElement

it('載入時先顯示「載入中…」，清單回來後顯示資料夾名稱、建立時間與網址', async () => {
  vi.mocked(api.listFolders).mockResolvedValue([F1])
  render(<Page locked={false} />)
  expect(screen.getByText('載入中…')).toBeTruthy()
  await screen.findByText('專案甲')
  expect(screen.queryByText('載入中…')).toBeNull()
  expect(screen.getByText(/建立時間：/)).toBeTruthy()
  expect((screen.getByDisplayValue(F1.url) as HTMLInputElement).readOnly).toBe(true)
})

it('網址只以可複製的文字顯示，不放會在沙箱裡另開分頁的連結', async () => {
  // 為什麼重要：項目頁的 iframe 沒有 allow-popups-to-escape-sandbox，另開的分頁會繼承沙箱而無法使用雲端硬碟
  vi.mocked(api.listFolders).mockResolvedValue([F1])
  const { container } = render(<Page locked={false} />)
  await screen.findByText('專案甲')
  expect(container.querySelector('a')).toBeNull()
})

it('清單是空的時顯示提示', async () => {
  render(<Page locked={false} />)
  await screen.findByText(/還沒有資料夾/)
})

it('清單載入失敗時用 role="alert" 顯示後端的中文原因（含平台的 409）', async () => {
  vi.mocked(api.listFolders).mockRejectedValue(new Error('請先連結 Google'))
  render(<Page locked={false} />)
  const alert = await screen.findByRole('alert')
  expect(alert.textContent).toBe('請先連結 Google')
  expect(screen.queryByText(/還沒有資料夾/)).toBeNull()
})

it('載入失敗後按「重新載入」會再讀一次', async () => {
  vi.mocked(api.listFolders).mockRejectedValueOnce(new Error('Google 服務暫時無法使用，請稍後再試')).mockResolvedValue([F1])
  render(<Page locked={false} />)
  await screen.findByRole('alert')
  fireEvent.click(screen.getByRole('button', { name: '重新載入' }))
  await screen.findByText('專案甲')
  expect(api.listFolders).toHaveBeenCalledTimes(2)
})

it('建立成功：用去掉頭尾空白的名稱呼叫、顯示已建立、清空輸入並更新清單', async () => {
  vi.mocked(api.createFolder).mockResolvedValue(F2)
  vi.mocked(api.listFolders).mockResolvedValueOnce([F1]).mockResolvedValue([F2, F1])
  render(<Page locked={false} />)
  await screen.findByText('專案甲')
  type('  專案乙  ')
  fireEvent.click(createBtn())
  await screen.findByText('已建立「專案乙」')
  expect(api.createFolder).toHaveBeenCalledWith('專案乙')
  await waitFor(() => expect(screen.getAllByText(/^專案[甲乙]$/).map((e) => e.textContent)).toEqual(['專案乙', '專案甲']))
  expect((screen.getByRole('textbox', { name: '資料夾名稱' }) as HTMLInputElement).value).toBe('')
})

it('建立失敗時用 role="alert" 顯示原因，輸入的名稱保留', async () => {
  vi.mocked(api.createFolder).mockRejectedValue(new Error('Google 授權已失效，請重新連結 Google 後再試'))
  render(<Page locked={false} />)
  await waitFor(() => expect(api.listFolders).toHaveBeenCalled())
  type('專案乙')
  fireEvent.click(createBtn())
  const alert = await screen.findByRole('alert')
  expect(alert.textContent).toContain('Google 授權已失效')
  expect((screen.getByRole('textbox', { name: '資料夾名稱' }) as HTMLInputElement).value).toBe('專案乙')
  expect(screen.queryByText(/^已建立「/)).toBeNull()
})

it('送出中按鈕改字並停用，連點只送一次', async () => {
  let done!: (f: typeof F2) => void
  vi.mocked(api.createFolder).mockReturnValue(new Promise((r) => (done = r)))
  render(<Page locked={false} />)
  await waitFor(() => expect(api.listFolders).toHaveBeenCalled())
  type('專案乙')
  fireEvent.click(createBtn())
  const busy = (await screen.findByRole('button', { name: '建立中…' })) as HTMLButtonElement
  expect(busy.disabled).toBe(true)
  fireEvent.click(busy)
  expect(api.createFolder).toHaveBeenCalledTimes(1)
  done(F2)
  await screen.findByText('已建立「專案乙」')
})

it('名稱是空的（或只有空白）時不能送出', async () => {
  render(<Page locked={false} />)
  await waitFor(() => expect(api.listFolders).toHaveBeenCalled())
  expect(createBtn().disabled).toBe(true)
  type('   ')
  expect(createBtn().disabled).toBe(true)
  type('專案乙')
  expect(createBtn().disabled).toBe(false)
})

it('locked 時建立鈕停用', async () => {
  render(<Page locked={true} />)
  await waitFor(() => expect(api.listFolders).toHaveBeenCalled())
  type('有內容也不能送出')
  expect(createBtn().disabled).toBe(true)
})
