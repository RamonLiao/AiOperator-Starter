/// <reference types="vite/client" />
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'

vi.mock('./api', () => ({ searchWeb: vi.fn() }))

import { ApiError } from '../../api'
import * as api from './api'
import Panel from './Panel'


beforeEach(() => {
  vi.mocked(api.searchWeb).mockReset()
})
afterEach(cleanup)

const type = (v: string) => fireEvent.change(screen.getByRole('textbox', { name: /搜尋關鍵字/ }), { target: { value: v } })
const send = () => fireEvent.click(screen.getByRole('button', { name: '搜尋（會扣點）' }))

it('按一下就送出（扣點確認由平台負責），送出輸入框的內容；頁面不寫金額、不自己再問', async () => {
  // 為什麼重要：項目自己再問一次，使用者會連按兩個確認框；自己寫的金額和平台算的會不一樣
  vi.mocked(api.searchWeb).mockResolvedValue([])
  render(<Panel locked={false} />)
  type('台北 咖啡')
  send()
  expect(api.searchWeb).toHaveBeenCalledWith('台北 咖啡')
  expect(screen.queryByRole('button', { name: '確認送出' })).toBeNull()
  expect(document.body.textContent).not.toContain('US$')
  expect(document.body.textContent).toContain('Brave')
  await screen.findByText(/沒有找到結果/)
})

it('空白或過長時按鈕停用；locked 也停用', () => {
  const { rerender } = render(<Panel locked={false} />)
  const btn = () => screen.getByRole('button', { name: '搜尋（會扣點）' }) as HTMLButtonElement
  expect(btn().disabled).toBe(true)
  type('   ')
  expect(btn().disabled).toBe(true)
  type('a'.repeat(201))
  expect(btn().disabled).toBe(true)
  type('ok')
  expect(btn().disabled).toBe(false)
  rerender(<Panel locked={true} />)
  expect(btn().disabled).toBe(true)
})

it('送出中再按不重送', async () => {
  // 為什麼重要：每次呼叫都扣點，連點不能變成兩次扣款
  let done!: (v: never[]) => void
  vi.mocked(api.searchWeb).mockReturnValue(new Promise((r) => (done = r)))
  render(<Panel locked={false} />)
  type('x')
  const ok = screen.getByRole('button', { name: '搜尋（會扣點）' })
  fireEvent.click(ok)
  fireEvent.click(ok)
  const busy = (await screen.findByRole('button', { name: '搜尋中…' })) as HTMLButtonElement
  expect(busy.disabled).toBe(true)
  fireEvent.click(busy)
  expect(api.searchWeb).toHaveBeenCalledTimes(1)
  done([])
  await waitFor(() => expect((screen.getByRole('button', { name: '搜尋（會扣點）' }) as HTMLButtonElement).disabled).toBe(false))
})

it.each([
  ['402', '點數不足，這次不會扣點。請先儲值後再試。'],
  ['429', '目前同時使用的人太多，這次不會扣點。請稍後再試。'],
])('%s 的說明分別顯示在 role="alert"', async (_s, msg) => {
  vi.mocked(api.searchWeb).mockRejectedValue(new Error(msg))
  render(<Panel locked={false} />)
  type('x')
  send()
  expect((await screen.findByRole('alert')).textContent).toContain(msg)
})

it('搜尋結果網址只有 http／https 才做成連結，且帶 rel="noreferrer"', async () => {
  // 為什麼重要：搜尋結果是第三方內容；javascript: 連結點下去就是 XSS
  vi.mocked(api.searchWeb).mockResolvedValue([
    { title: '安全', url: 'https://a.example/x', snippet: 's1' },
    { title: '也安全', url: 'http://b.example/', snippet: 's2' },
    { title: '危險', url: 'javascript:alert(1)', snippet: 's3' },
    { title: '資料', url: 'da' + 'ta:text/html,x', snippet: 's4' },
    { title: '大小寫', url: 'JAVASCRIPT:alert(1)', snippet: 's5' },
  ])
  render(<Panel locked={false} />)
  type('x')
  send()
  await screen.findByText('安全')
  const links = Array.from(document.querySelectorAll('a'))
  expect(links.map((a) => a.getAttribute('href'))).toEqual(['https://a.example/x', 'http://b.example/'])
  for (const a of links) expect(a.getAttribute('rel')).toContain('noreferrer')
  expect(screen.getByText('危險')).toBeTruthy() // 標題仍顯示成文字
})

it('標題與摘要當純文字顯示，不解析 HTML', async () => {
  vi.mocked(api.searchWeb).mockResolvedValue([{ title: '<img src=x onerror=alert(1)>', url: 'https://a.example', snippet: '<b>粗</b>' }])
  render(<Panel locked={false} />)
  type('x')
  send()
  await screen.findByText('<b>粗</b>')
  expect(document.querySelector('img')).toBeNull()
  expect(document.querySelector('b')).toBeNull()
})

it('沒有結果時說明，而不是空白', async () => {
  vi.mocked(api.searchWeb).mockResolvedValue([])
  render(<Panel locked={false} />)
  type('x')
  send()
  await screen.findByText(/沒有找到結果/)
})

it('再次搜尋失敗時不留著上一次的結果', async () => {
  vi.mocked(api.searchWeb)
    .mockResolvedValueOnce([{ title: '舊結果', url: 'https://a.example', snippet: '' }])
    .mockRejectedValueOnce(new Error('網頁搜尋回應逾時，這次可能已扣少量點數。請稍後再試。'))
  render(<Panel locked={false} />)
  type('x')
  for (let i = 0; i < 2; i++) {
    send()
    if (i === 0) await screen.findByText('舊結果')
  }
  await screen.findByRole('alert')
  expect(screen.queryByText('舊結果')).toBeNull()
})

// ---- 舊錯誤與舊結果不留在新輸入旁 ----

it('失敗後改輸入：舊錯誤馬上消失', async () => {
  vi.mocked(api.searchWeb).mockRejectedValue(new Error('搜尋暫時無法使用。請稍後再試。'))
  render(<Panel locked={false} />)
  type('咖啡')
  send()
  await screen.findByRole('alert')
  type('茶')
  expect(screen.queryByRole('alert')).toBeNull()
})

it('成功後改輸入：舊結果不留在新關鍵字旁；處理中輸入框停用', async () => {
  let done!: (v: unknown) => void
  vi.mocked(api.searchWeb).mockReturnValue(new Promise((r) => (done = r)) as never)
  render(<Panel locked={false} />)
  type('咖啡')
  send()
  expect((screen.getByRole('textbox', { name: /搜尋關鍵字/ }) as HTMLInputElement).disabled).toBe(true)
  done([{ title: '舊結果標題', url: 'https://a.example', snippet: 's' }])
  await screen.findByText('舊結果標題')
  type('茶')
  expect(screen.queryByText('舊結果標題')).toBeNull()
})

// ---- 使用者在平台的確認框按了取消（或逾時）----

it('charge_declined：按鈕恢復、不顯示錯誤、上一次的結果照舊', async () => {
  // 為什麼重要：取消不是錯誤；跳紅字或清掉結果，使用者會以為壞了或已經扣點
  vi.mocked(api.searchWeb).mockResolvedValueOnce([{ title: '舊結果', url: 'https://a.example', snippet: '' }]).mockRejectedValueOnce(new ApiError('已取消，沒有扣點', 428, 'charge_declined'))
  render(<Panel locked={false} />)
  type('x')
  send()
  await screen.findByText('舊結果')
  send()
  await waitFor(() => expect(api.searchWeb).toHaveBeenCalledTimes(2))
  await waitFor(() => expect((screen.getByRole('button', { name: '搜尋（會扣點）' }) as HTMLButtonElement).disabled).toBe(false))
  expect(screen.queryByRole('alert')).toBeNull()
  expect(screen.queryByText(/已取消|扣點失敗/)).toBeNull()
  expect(screen.getByText('舊結果')).toBeTruthy()
})
