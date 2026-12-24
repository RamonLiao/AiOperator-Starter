/// <reference types="vite/client" />
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'

vi.mock('./api', () => ({ askLlm: vi.fn() }))

import { ApiError } from '../../api'
import * as api from './api'
import Panel from './Panel'


beforeEach(() => {
  vi.mocked(api.askLlm).mockReset()
})
afterEach(cleanup)

const type = (v: string) => fireEvent.change(screen.getByRole('textbox', { name: /要問的內容/ }), { target: { value: v } })
const send = () => fireEvent.click(screen.getByRole('button', { name: '送出給模型（會扣點）' }))

it('送出前就說明輸出上限：最多約 1000 token', () => {
  render(<Panel locked={false} />)
  expect(document.body.textContent).toContain('最多約 1000 token')
})

it('按一下就送出（扣點確認由平台負責）；頁面不寫金額，仍說明內容會送到 OpenAI', async () => {
  // 為什麼重要：拿掉確認框後，資料送到哪裡的說明不能跟著消失
  vi.mocked(api.askLlm).mockResolvedValue('回答')
  render(<Panel locked={false} />)
  expect(document.body.textContent).toContain('OpenAI')
  type('請問今天天氣')
  send()
  expect(api.askLlm).toHaveBeenCalledWith('請問今天天氣')
  expect(screen.queryByRole('button', { name: '確認送出' })).toBeNull()
  expect(document.body.textContent).not.toContain('US$')
  await screen.findByText('回答')
})

it('空白或超過 4000 字停用按鈕', () => {
  render(<Panel locked={false} />)
  const btn = () => screen.getByRole('button', { name: '送出給模型（會扣點）' }) as HTMLButtonElement
  type('  \n ')
  expect(btn().disabled).toBe(true)
  type('a'.repeat(4001))
  expect(btn().disabled).toBe(true)
  type('a'.repeat(4000))
  expect(btn().disabled).toBe(false)
})

it('送出中再按不重送', async () => {
  let done!: (v: string) => void
  vi.mocked(api.askLlm).mockReturnValue(new Promise((r) => (done = r)))
  render(<Panel locked={false} />)
  type('x')
  const ok = screen.getByRole('button', { name: '送出給模型（會扣點）' })
  fireEvent.click(ok)
  fireEvent.click(ok)
  fireEvent.click(await screen.findByRole('button', { name: '回答中…' }))
  expect(api.askLlm).toHaveBeenCalledTimes(1)
  done('ok')
})

it.each([
  ['402', '點數不足，這次不會扣點。請先儲值後再試。'],
  ['429', '目前同時使用的人太多，這次不會扣點。請稍後再試。'],
])('%s 的說明顯示在 role="alert"', async (_s, msg) => {
  vi.mocked(api.askLlm).mockRejectedValue(new Error(msg))
  render(<Panel locked={false} />)
  type('x')
  send()
  expect((await screen.findByRole('alert')).textContent).toContain(msg)
})

it('模型輸出當純文字顯示', async () => {
  vi.mocked(api.askLlm).mockResolvedValue('<img src=x onerror=alert(1)> **粗**')
  render(<Panel locked={false} />)
  type('x')
  send()
  await screen.findByText(/<img src=x onerror=alert\(1\)>/)
  expect(document.querySelector('img')).toBeNull()
})

// ---- 舊錯誤與舊結果不留在新輸入旁 ----

it('失敗後改輸入：舊錯誤馬上消失', async () => {
  vi.mocked(api.askLlm).mockRejectedValue(new Error('模型暫時無法回答。請稍後再試。'))
  render(<Panel locked={false} />)
  type('你好')
  send()
  await screen.findByRole('alert')
  type('你好嗎')
  expect(screen.queryByRole('alert')).toBeNull()
})

it('成功後改輸入：舊回答不留在新內容旁；處理中輸入框停用', async () => {
  let done!: (v: unknown) => void
  vi.mocked(api.askLlm).mockReturnValue(new Promise((r) => (done = r)) as never)
  render(<Panel locked={false} />)
  type('你好')
  send()
  expect((screen.getByRole('textbox', { name: /要問的內容/ }) as HTMLTextAreaElement).disabled).toBe(true)
  done('舊回答內容')
  await screen.findByText('舊回答內容')
  type('你好嗎')
  expect(screen.queryByText('舊回答內容')).toBeNull()
})

// ---- 使用者在平台的確認框按了取消（或逾時）----

it('charge_declined：按鈕恢復、不顯示錯誤、上一次的結果照舊', async () => {
  // 為什麼重要：取消不是錯誤；跳紅字或清掉結果，使用者會以為壞了或已經扣點
  vi.mocked(api.askLlm).mockResolvedValueOnce('舊回答').mockRejectedValueOnce(new ApiError('已取消，沒有扣點', 428, 'charge_declined'))
  render(<Panel locked={false} />)
  type('x')
  send()
  await screen.findByText('舊回答')
  send()
  await waitFor(() => expect(api.askLlm).toHaveBeenCalledTimes(2))
  await waitFor(() => expect((screen.getByRole('button', { name: '送出給模型（會扣點）' }) as HTMLButtonElement).disabled).toBe(false))
  expect(screen.queryByRole('alert')).toBeNull()
  expect(screen.queryByText(/已取消|扣點失敗/)).toBeNull()
  expect(screen.getByText('舊回答')).toBeTruthy()
})
