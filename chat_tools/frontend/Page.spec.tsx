import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'

vi.mock('./api', () => ({ send: vi.fn(), answer: vi.fn() }))

import * as api from './api'
import Page from './Page'

const H = [{ type: 'message', role: 'user', content: 'x' }]
const PENDING = { history: H, reply: '', pending: [{ call_id: 'call_1', summary: '新增記事：買牛奶' }] }

beforeEach(() => {
  vi.mocked(api.send).mockReset()
  vi.mocked(api.answer).mockReset()
})
afterEach(cleanup)

const type = (text: string) => fireEvent.change(screen.getByRole('textbox', { name: '訊息' }), { target: { value: text } })
const click = (name: string) => fireEvent.click(screen.getByRole('button', { name }))

it('送出後顯示回覆，下一句帶著上一次的 history', async () => {
  vi.mocked(api.send).mockResolvedValue({ history: H, reply: '週三要開會', pending: [] })
  render(<Page locked={false} />)
  type('我什麼時候開會')
  click('送出')
  await screen.findByText('週三要開會')
  type('還有呢')
  click('送出')
  expect(vi.mocked(api.send).mock.calls[1]).toEqual([H, '還有呢'])
})

it('要寫入時先列出內容，按確認才送出確認', async () => {
  vi.mocked(api.send).mockResolvedValue(PENDING)
  vi.mocked(api.answer).mockResolvedValue({ history: H, reply: '記好了', pending: [] })
  render(<Page locked={false} />)
  type('記買牛奶')
  click('送出')
  await screen.findByText('新增記事：買牛奶')
  expect(api.answer).not.toHaveBeenCalled()
  click('確認')
  await screen.findByText('記好了')
  expect(api.answer).toHaveBeenCalledWith(H, true)
  expect(screen.queryByRole('group', { name: '等待確認' })).toBeNull()
})

it('按取消送出 false', async () => {
  vi.mocked(api.send).mockResolvedValue(PENDING)
  vi.mocked(api.answer).mockResolvedValue({ history: H, reply: '好的，已取消。如果剛才按過確認，請先查一下是否已經寫入。', pending: [] })
  render(<Page locked={false} />)
  type('記買牛奶')
  click('送出')
  await screen.findByText('新增記事：買牛奶')
  click('取消')
  await screen.findByText(/已取消/)
  expect(api.answer).toHaveBeenCalledWith(H, false)
})

it('錯誤用中文顯示在頁內，輸入的內容保留', async () => {
  vi.mocked(api.send).mockRejectedValue(new Error('點數不足，請先儲值後再試。'))
  render(<Page locked={false} />)
  type('hi')
  click('送出')
  expect((await screen.findByRole('alert')).textContent).toBe('點數不足，請先儲值後再試。')
  expect((screen.getByRole('textbox', { name: '訊息' }) as HTMLTextAreaElement).value).toBe('hi')
})

it('locked 時不能送出', () => {
  render(<Page locked />)
  type('hi')
  expect((screen.getByRole('button', { name: '送出' }) as HTMLButtonElement).disabled).toBe(true)
})
