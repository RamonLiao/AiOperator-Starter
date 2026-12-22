import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'

vi.mock('./api', () => ({ listSamples: vi.fn(), downloadSamples: vi.fn() }))

import * as api from './api'
import Panel from './Panel'

const ROWS = [
  { sku: 'A-001', name: '資料夾', qty: 12, note: '' },
  { sku: 'A-002', name: '標籤紙', qty: 30, note: '缺貨補單' },
  { sku: 'A-003', name: '公式示範', qty: 1, note: '=1+1' },
]

beforeEach(() => {
  vi.mocked(api.listSamples).mockReset()
  vi.mocked(api.downloadSamples).mockReset()
})
afterEach(cleanup)

it('有資料：顯示表格', async () => {
  vi.mocked(api.listSamples).mockResolvedValue(ROWS)
  render(<Panel locked={false} />)
  fireEvent.click(screen.getByRole('button', { name: '載入範例資料' }))
  await screen.findByText('A-002')
  expect(api.listSamples).toHaveBeenCalledWith('ok')
  expect(screen.getAllByRole('row')).toHaveLength(4)
})

it('沒有資料：顯示空畫面而不是錯誤', async () => {
  vi.mocked(api.listSamples).mockResolvedValue([])
  render(<Panel locked={false} />)
  fireEvent.click(screen.getByRole('radio', { name: '沒有資料' }))
  fireEvent.click(screen.getByRole('button', { name: '載入範例資料' }))
  await screen.findByText(/目前沒有資料/)
  expect(api.listSamples).toHaveBeenCalledWith('empty')
  expect(screen.queryByRole('alert')).toBeNull()
})

it('讀取失敗：role=alert 顯示原因與下一步，可重試', async () => {
  vi.mocked(api.listSamples).mockRejectedValueOnce(new Error('範例資料暫時無法讀取。請稍後再試。'))
  render(<Panel locked={false} />)
  fireEvent.click(screen.getByRole('radio', { name: '讀取失敗' }))
  fireEvent.click(screen.getByRole('button', { name: '載入範例資料' }))
  const alert = await screen.findByRole('alert')
  expect(alert.textContent).toContain('請稍後再試')
  vi.mocked(api.listSamples).mockResolvedValueOnce(ROWS)
  fireEvent.click(screen.getByRole('radio', { name: '有資料' }))
  fireEvent.click(screen.getByRole('button', { name: '載入範例資料' }))
  await screen.findByText('A-001')
  expect(screen.queryByRole('alert')).toBeNull()
})

it('下載 CSV：fetch → blob → createObjectURL → 點擊 <a download>', async () => {
  const blob = new Blob(['x'], { type: 'text/csv' })
  vi.mocked(api.downloadSamples).mockResolvedValue(blob)
  const create = vi.fn(() => 'blob:fake')
  const revoke = vi.fn()
  Object.assign(URL, { createObjectURL: create, revokeObjectURL: revoke })
  const clicked: HTMLAnchorElement[] = []
  const spy = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) { clicked.push(this) })
  render(<Panel locked={false} />)
  fireEvent.click(screen.getByRole('button', { name: '下載 CSV' }))
  await waitFor(() => expect(clicked).toHaveLength(1))
  expect(create).toHaveBeenCalledWith(blob)
  expect(clicked[0].download).toMatch(/\.csv$/)
  expect(clicked[0].href).toBe('blob:fake')
  spy.mockRestore()
})

it('下載失敗：顯示 role=alert', async () => {
  vi.mocked(api.downloadSamples).mockRejectedValue(new Error('下載失敗。請稍後再試。'))
  render(<Panel locked={false} />)
  fireEvent.click(screen.getByRole('button', { name: '下載 CSV' }))
  expect((await screen.findByRole('alert')).textContent).toContain('下載失敗')
})

// ---- 改選情境不留前一個情境的結果、下載說明、觸控範圍 ----

function deferredRows() {
  let resolve!: (v: typeof ROWS) => void
  const promise = new Promise<typeof ROWS>((res) => { resolve = res })
  return { promise, resolve }
}

it('載入很慢時改選別的情境：舊回應晚到不蓋掉新畫面', async () => {
  // 為什麼重要：畫面上選的是「沒有資料」，卻顯示「有資料」的 3 列，使用者會以為選項沒作用
  const slow = deferredRows()
  vi.mocked(api.listSamples).mockReturnValueOnce(slow.promise as never)
  render(<Panel locked={false} />)
  fireEvent.click(screen.getByRole('button', { name: '載入範例資料' }))
  expect(screen.getByText('載入中…')).toBeTruthy()
  fireEvent.click(screen.getByRole('radio', { name: '沒有資料' }))
  expect(screen.queryByText('載入中…')).toBeNull()
  expect((screen.getByRole('button', { name: '載入範例資料' }) as HTMLButtonElement).disabled).toBe(false)
  slow.resolve(ROWS)
  await new Promise((r) => setTimeout(r, 20))
  expect(screen.queryByText('A-001')).toBeNull()
  expect(screen.queryByRole('table')).toBeNull()
})

it('改選情境：畫面不留前一個情境的結果與錯誤', async () => {
  vi.mocked(api.listSamples).mockResolvedValueOnce(ROWS)
  render(<Panel locked={false} />)
  fireEvent.click(screen.getByRole('button', { name: '載入範例資料' }))
  await screen.findByText('A-001')
  fireEvent.click(screen.getByRole('radio', { name: '沒有資料' }))
  expect(screen.queryByText('A-001')).toBeNull()

  vi.mocked(api.listSamples).mockRejectedValueOnce(new Error('範例資料暫時無法讀取。請稍後再試。'))
  fireEvent.click(screen.getByRole('radio', { name: '讀取失敗' }))
  fireEvent.click(screen.getByRole('button', { name: '載入範例資料' }))
  await screen.findByRole('alert')
  fireEvent.click(screen.getByRole('radio', { name: '有資料' }))
  expect(screen.queryByRole('alert')).toBeNull()
})

it('下載 CSV 旁寫明：內容固定是 3 列範例，與上方選的情境無關', () => {
  render(<Panel locked={false} />)
  expect(screen.getByText(/下載內容固定是 3 列範例，與上方選的情境無關/)).toBeTruthy()
})

it('單選鈕整列可點、高度至少 44px（手機觸控）', () => {
  render(<Panel locked={false} />)
  for (const name of ['有資料', '沒有資料', '讀取失敗']) {
    const label = screen.getByRole('radio', { name }).closest('label')!
    expect(label.className).toContain('min-h-11')
    expect(label.className).toContain('px-')
  }
})
