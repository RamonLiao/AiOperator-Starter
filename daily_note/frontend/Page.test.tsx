import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'

vi.mock('./api', () => ({
  getNote: vi.fn(),
  listNotes: vi.fn(),
  saveNote: vi.fn(),
  summarize: vi.fn(),
}))

import * as api from './api'
import Page from './Page'

const DAY = /^\d{4}-\d{2}-\d{2}$/

beforeEach(() => {
  vi.mocked(api.getNote).mockReset()
  vi.mocked(api.getNote).mockResolvedValue('')
  vi.mocked(api.saveNote).mockReset()
  vi.mocked(api.summarize).mockReset()
})
afterEach(cleanup)

function write(text: string) {
  fireEvent.change(screen.getByRole('textbox'), { target: { value: text } })
}

it('儲存後呼叫 saveNote 並顯示已儲存', async () => {
  vi.mocked(api.saveNote).mockResolvedValue()
  render(<Page locked={false} />)
  write('完成報價單')
  fireEvent.click(screen.getByRole('button', { name: '儲存' }))
  await screen.findByText('已儲存')
  expect(api.saveNote).toHaveBeenCalledWith(expect.stringMatching(DAY), '完成報價單')
})

it('儲存失敗時用 role="alert" 顯示原因', async () => {
  vi.mocked(api.saveNote).mockRejectedValue(new Error('這天的內容太長，無法儲存。請刪減內容後再儲存。'))
  render(<Page locked={false} />)
  write('很長的內容')
  fireEvent.click(screen.getByRole('button', { name: '儲存' }))
  const alert = await screen.findByRole('alert')
  expect(alert.textContent).toContain('太長')
})

it('整理摘要先顯示確認，確認後才呼叫 summarize 並顯示結果', async () => {
  vi.mocked(api.summarize).mockResolvedValue('- 完成報價單')
  render(<Page locked={false} />)
  fireEvent.click(screen.getByRole('button', { name: '整理摘要（會扣點）' }))
  expect(screen.getByText(/會扣點數/)).toBeTruthy()
  expect(api.summarize).not.toHaveBeenCalled()
  fireEvent.click(screen.getByRole('button', { name: '確認送出' }))
  await waitFor(() => expect(screen.getByText('- 完成報價單')).toBeTruthy())
  expect(api.summarize).toHaveBeenCalledWith(expect.stringMatching(DAY))
})

it('locked 時兩顆按鈕都停用', () => {
  render(<Page locked={true} />)
  write('有內容也不能儲存')
  const save = screen.getByRole('button', { name: '儲存' }) as HTMLButtonElement
  const sum = screen.getByRole('button', { name: '整理摘要（會扣點）' }) as HTMLButtonElement
  expect(save.disabled).toBe(true)
  expect(sum.disabled).toBe(true)
})

it('儲存進行中按鈕停用並顯示「儲存中…」，避免連點重複送出', async () => {
  let done!: () => void
  vi.mocked(api.saveNote).mockReturnValue(new Promise<void>((r) => (done = r)))
  render(<Page locked={false} />)
  write('完成報價單')
  fireEvent.click(screen.getByRole('button', { name: '儲存' }))
  const busy = (await screen.findByRole('button', { name: '儲存中…' })) as HTMLButtonElement
  expect(busy.disabled).toBe(true)
  fireEvent.click(busy)
  expect(api.saveNote).toHaveBeenCalledTimes(1)
  done()
  await screen.findByText('已儲存')
  expect((screen.getByRole('button', { name: '儲存' }) as HTMLButtonElement).disabled).toBe(false)
})

it('確認面板開著時 locked 變成 true，「確認送出」要停用', () => {
  const { rerender } = render(<Page locked={false} />)
  fireEvent.click(screen.getByRole('button', { name: '整理摘要（會扣點）' }))
  const confirm = () => screen.getByRole('button', { name: '確認送出' }) as HTMLButtonElement
  expect(confirm().disabled).toBe(false)
  rerender(<Page locked={true} />)
  expect(confirm().disabled).toBe(true)
})

it('再次整理失敗時不留著上一次的摘要', async () => {
  vi.mocked(api.summarize).mockResolvedValueOnce('- 舊摘要').mockRejectedValueOnce(new Error('整理失敗，請稍後再試。'))
  render(<Page locked={false} />)
  for (let i = 0; i < 2; i++) {
    fireEvent.click(screen.getByRole('button', { name: '整理摘要（會扣點）' }))
    fireEvent.click(screen.getByRole('button', { name: '確認送出' }))
    if (i === 0) await screen.findByText('- 舊摘要')
  }
  await screen.findByRole('alert')
  expect(screen.queryByText('- 舊摘要')).toBeNull()
})

it('開頁讀回今天已存的記事並填入文字框', async () => {
  // 為什麼重要：只寫不讀會讓使用者以為內容沒存到，重開頁後再存一次就把舊內容蓋掉
  vi.mocked(api.getNote).mockResolvedValue('早上完成報價單')
  render(<Page locked={false} />)
  await waitFor(() => expect((screen.getByRole('textbox') as HTMLTextAreaElement).value).toBe('早上完成報價單'))
  expect(api.getNote).toHaveBeenCalledWith(expect.stringMatching(DAY))
})

it('讀回完成前使用者已輸入的字不被覆蓋', async () => {
  let done!: (t: string) => void
  vi.mocked(api.getNote).mockReturnValue(new Promise<string>((r) => (done = r)))
  render(<Page locked={false} />)
  write('我先打的字')
  done('舊內容')
  await new Promise((r) => setTimeout(r, 0))
  expect((screen.getByRole('textbox') as HTMLTextAreaElement).value).toBe('我先打的字')
})

it('讀回失敗時顯示一行提示，仍可輸入與儲存', async () => {
  vi.mocked(api.getNote).mockRejectedValue(new Error('x'))
  vi.mocked(api.saveNote).mockResolvedValue()
  render(<Page locked={false} />)
  await screen.findByText(/讀不到先前儲存的內容/)
  write('照樣能寫')
  fireEvent.click(screen.getByRole('button', { name: '儲存' }))
  await screen.findByText('已儲存')
})

it('先儲存失敗、再儲存成功：只剩「已儲存」，舊錯誤清掉', async () => {
  vi.mocked(api.saveNote).mockRejectedValueOnce(new Error('儲存服務暫時無法使用。請稍後再試。')).mockResolvedValueOnce()
  render(<Page locked={false} />)
  write('內容')
  fireEvent.click(screen.getByRole('button', { name: '儲存' }))
  await screen.findByRole('alert')
  fireEvent.click(screen.getByRole('button', { name: '儲存' }))
  await screen.findByText('已儲存')
  expect(screen.queryByRole('alert')).toBeNull()
})

it('摘要失敗的錯誤，在下一次儲存開始時清掉', async () => {
  vi.mocked(api.summarize).mockRejectedValue(new Error('摘要服務暫時無法使用，這次不會扣點。請稍後再試。'))
  vi.mocked(api.saveNote).mockResolvedValue()
  render(<Page locked={false} />)
  fireEvent.click(screen.getByRole('button', { name: '整理摘要（會扣點）' }))
  fireEvent.click(screen.getByRole('button', { name: '確認送出' }))
  await screen.findByRole('alert')
  write('內容')
  fireEvent.click(screen.getByRole('button', { name: '儲存' }))
  await screen.findByText('已儲存')
  expect(screen.queryByRole('alert')).toBeNull()
})

it('儲存失敗的錯誤，在按「整理摘要」與「取消」時清掉', async () => {
  vi.mocked(api.saveNote).mockRejectedValue(new Error('儲存失敗'))
  render(<Page locked={false} />)
  write('內容')
  fireEvent.click(screen.getByRole('button', { name: '儲存' }))
  await screen.findByRole('alert')
  fireEvent.click(screen.getByRole('button', { name: '整理摘要（會扣點）' }))
  expect(screen.queryByRole('alert')).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: '儲存' }))
  await screen.findByRole('alert')
  fireEvent.click(screen.getByRole('button', { name: '取消' }))
  expect(screen.queryByRole('alert')).toBeNull()
})

it('locked 切換 false→true→false，未儲存的輸入保留', () => {
  const { rerender } = render(<Page locked={false} />)
  write('還沒存的內容')
  rerender(<Page locked={true} />)
  rerender(<Page locked={false} />)
  expect((screen.getByRole('textbox') as HTMLTextAreaElement).value).toBe('還沒存的內容')
})
