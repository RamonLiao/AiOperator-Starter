/// <reference types="vite/client" />
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'

vi.mock('./api', () => ({ searchPlaces: vi.fn() }))

import { ApiError } from '../../api'
import * as api from './api'
import Panel from './Panel'


beforeEach(() => {
  vi.mocked(api.searchPlaces).mockReset()
})
afterEach(cleanup)

const type = (name: RegExp, v: string) => fireEvent.change(screen.getByRole('textbox', { name }), { target: { value: v } })
const fill = () => {
  type(/要找的地點/, '咖啡店')
  type(/地區/, '台北市')
}
const send = () => fireEvent.click(screen.getByRole('button', { name: '搜尋地點（會扣點）' }))

it('按一下就送出兩個欄位（扣點確認由平台負責）；頁面不寫金額，仍說明送到 Google 地圖', async () => {
  vi.mocked(api.searchPlaces).mockResolvedValue([])
  render(<Panel locked={false} />)
  expect(document.body.textContent).toContain('Google 地圖')
  fill()
  send()
  expect(api.searchPlaces).toHaveBeenCalledWith('咖啡店', '台北市')
  expect(screen.queryByRole('button', { name: '確認送出' })).toBeNull()
  expect(document.body.textContent).not.toContain('US$')
  await screen.findByText(/沒有找到地點/)
})

it('地區少於 2 字、關鍵字空白、過長都停用按鈕', () => {
  render(<Panel locked={false} />)
  const btn = () => screen.getByRole('button', { name: '搜尋地點（會扣點）' }) as HTMLButtonElement
  expect(btn().disabled).toBe(true)
  type(/要找的地點/, '咖啡')
  type(/地區/, '台')
  expect(btn().disabled).toBe(true)
  type(/地區/, '台北')
  expect(btn().disabled).toBe(false)
  type(/要找的地點/, 'a'.repeat(101))
  expect(btn().disabled).toBe(true)
  type(/要找的地點/, '咖啡')
  type(/地區/, 'a'.repeat(201))
  expect(btn().disabled).toBe(true)
})

it('送出中再按不重送', async () => {
  let done!: (v: never[]) => void
  vi.mocked(api.searchPlaces).mockReturnValue(new Promise((r) => (done = r)))
  render(<Panel locked={false} />)
  fill()
  const ok = screen.getByRole('button', { name: '搜尋地點（會扣點）' })
  fireEvent.click(ok)
  fireEvent.click(ok)
  fireEvent.click(await screen.findByRole('button', { name: '搜尋中…' }))
  expect(api.searchPlaces).toHaveBeenCalledTimes(1)
  done([])
})

it.each([
  ['402', '點數不足，這次不會扣點。請先儲值後再試。'],
  ['429', '目前同時使用的人太多，這次不會扣點。請稍後再試。'],
])('%s 的說明顯示在 role="alert"', async (_s, msg) => {
  vi.mocked(api.searchPlaces).mockRejectedValue(new Error(msg))
  render(<Panel locked={false} />)
  fill()
  send()
  expect((await screen.findByRole('alert')).textContent).toContain(msg)
})

it('地圖連結只有 http／https 才是連結，帶 rel="noreferrer"；內容當純文字', async () => {
  vi.mocked(api.searchPlaces).mockResolvedValue([
    { name: 'A 咖啡', address: '台北市', rating: 4.5, review_count: 10, google_maps_url: 'https://maps.example/a' },
    { name: '<b>B</b>', address: '', rating: null, review_count: null, google_maps_url: 'javascript:alert(1)' },
  ])
  render(<Panel locked={false} />)
  fill()
  send()
  await screen.findByText('A 咖啡')
  const links = Array.from(document.querySelectorAll('a'))
  expect(links.map((a) => a.getAttribute('href'))).toEqual(['https://maps.example/a'])
  expect(links[0].getAttribute('rel')).toContain('noreferrer')
  expect(screen.getByText('<b>B</b>')).toBeTruthy()
  expect(document.querySelector('b')).toBeNull()
})

// ---- 說明停用原因、舊錯誤與舊結果不留在新輸入旁 ----

const loc = () => screen.getByRole('textbox', { name: /地區/ }) as HTMLInputElement

it('地區少於 2 個字：地區輸入框用 aria-describedby 連到原因；空白且沒輸入時不提示；夠長就消失', () => {
  render(<Panel locked={false} />)
  expect(loc().getAttribute('aria-describedby')).toBeNull()
  expect(screen.queryByText(/地區至少要 2 個字/)).toBeNull()
  type(/地區/, '北')
  const id = loc().getAttribute('aria-describedby')
  expect(id).toBeTruthy()
  expect(document.getElementById(id!)?.textContent).toMatch(/地區至少要 2 個字/)
  type(/地區/, '台北')
  expect(loc().getAttribute('aria-describedby')).toBeNull()
  expect(screen.queryByText(/地區至少要 2 個字/)).toBeNull()
})

it('失敗後改輸入：舊錯誤馬上消失', async () => {
  vi.mocked(api.searchPlaces).mockRejectedValue(new Error('地點搜尋暫時無法使用。請稍後再試。'))
  render(<Panel locked={false} />)
  fill()
  send()
  await screen.findByRole('alert')
  type(/要找的地點/, '茶館')
  expect(screen.queryByRole('alert')).toBeNull()
})

it('成功後改輸入：舊結果不留在新輸入旁；處理中輸入框停用', async () => {
  let done!: (v: unknown) => void
  vi.mocked(api.searchPlaces).mockReturnValue(new Promise((r) => (done = r)) as never)
  render(<Panel locked={false} />)
  fill()
  send()
  expect(loc().disabled).toBe(true)
  done([{ name: '舊店家名稱', address: '', rating: null, review_count: null, google_maps_url: '' }])
  await screen.findByText('舊店家名稱')
  type(/地區/, '新竹市')
  expect(screen.queryByText('舊店家名稱')).toBeNull()
})

// ---- 使用者在平台的確認框按了取消（或逾時）----

it('charge_declined：按鈕恢復、不顯示錯誤、上一次的結果照舊', async () => {
  // 為什麼重要：取消不是錯誤；跳紅字或清掉結果，使用者會以為壞了或已經扣點
  vi.mocked(api.searchPlaces).mockResolvedValueOnce([{ name: '舊地點', address: '', rating: null, review_count: null, google_maps_url: '' }]).mockRejectedValueOnce(new ApiError('已取消，沒有扣點', 428, 'charge_declined'))
  render(<Panel locked={false} />)
  fill()
  send()
  await screen.findByText('舊地點')
  send()
  await waitFor(() => expect(api.searchPlaces).toHaveBeenCalledTimes(2))
  await waitFor(() => expect((screen.getByRole('button', { name: '搜尋地點（會扣點）' }) as HTMLButtonElement).disabled).toBe(false))
  expect(screen.queryByRole('alert')).toBeNull()
  expect(screen.queryByText(/已取消|扣點失敗/)).toBeNull()
  expect(screen.getByText('舊地點')).toBeTruthy()
})
