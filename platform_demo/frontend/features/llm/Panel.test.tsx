/// <reference types="vite/client" />
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'

vi.mock('./api', () => ({ askLlm: vi.fn() }))

import opsYaml from '../../../ops.yaml?raw'
import * as api from './api'
import Panel, { CAP_EST_USD, EST_USD } from './Panel'

const line = opsYaml.split('\n').find((l) => l.includes('path: /llm,'))!
const opsNum = (k: string) => line.match(new RegExp('[ ,{]' + k + ': ([0-9.]+)'))?.[1]

beforeEach(() => {
  vi.mocked(api.askLlm).mockReset()
})
afterEach(cleanup)

const type = (v: string) => fireEvent.change(screen.getByRole('textbox', { name: /要問的內容/ }), { target: { value: v } })
const open = () => fireEvent.click(screen.getByRole('button', { name: '送出給模型（會扣點）' }))
const confirm = () => fireEvent.click(screen.getByRole('button', { name: '確認送出' }))

it('漂移守衛：金額常數與確認框都等於 ops.yaml 的 POST /llm', () => {
  expect(EST_USD).toBe(opsNum('est_usd'))
  expect(CAP_EST_USD).toBe(opsNum('cap_est_usd'))
  render(<Panel locked={false} />)
  type('你好')
  open()
  const text = document.body.textContent ?? ''
  expect(text).toContain('項目 US$' + opsNum('est_usd'))
  expect(text).toContain('預估約 US$' + opsNum('cap_est_usd'))
})

it('確認前就說明輸出上限：最多約 1000 token', () => {
  render(<Panel locked={false} />)
  expect(document.body.textContent).toContain('最多約 1000 token')
})

it('未按確認不呼叫；確認框先顯示要送出的文字', async () => {
  vi.mocked(api.askLlm).mockResolvedValue('回答')
  render(<Panel locked={false} />)
  type('請問今天天氣')
  open()
  expect(screen.getByText(/將送出/).textContent).toContain('請問今天天氣')
  expect(api.askLlm).not.toHaveBeenCalled()
  confirm()
  await waitFor(() => expect(api.askLlm).toHaveBeenCalledWith('請問今天天氣'))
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
  open()
  const ok = screen.getByRole('button', { name: '確認送出' })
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
  open()
  confirm()
  expect((await screen.findByRole('alert')).textContent).toContain(msg)
})

it('模型輸出當純文字顯示', async () => {
  vi.mocked(api.askLlm).mockResolvedValue('<img src=x onerror=alert(1)> **粗**')
  render(<Panel locked={false} />)
  type('x')
  open()
  confirm()
  await screen.findByText(/<img src=x onerror=alert\(1\)>/)
  expect(document.querySelector('img')).toBeNull()
})

// ---- 舊錯誤與舊結果不留在新輸入旁 ----

it('失敗後改輸入：舊錯誤馬上消失', async () => {
  vi.mocked(api.askLlm).mockRejectedValue(new Error('模型暫時無法回答。請稍後再試。'))
  render(<Panel locked={false} />)
  type('你好')
  open()
  confirm()
  await screen.findByRole('alert')
  type('你好嗎')
  expect(screen.queryByRole('alert')).toBeNull()
})

it('成功後改輸入：舊回答不留在新內容旁；處理中輸入框停用', async () => {
  let done!: (v: unknown) => void
  vi.mocked(api.askLlm).mockReturnValue(new Promise((r) => (done = r)) as never)
  render(<Panel locked={false} />)
  type('你好')
  open()
  confirm()
  expect((screen.getByRole('textbox', { name: /要問的內容/ }) as HTMLTextAreaElement).disabled).toBe(true)
  done('舊回答內容')
  await screen.findByText('舊回答內容')
  type('你好嗎')
  expect(screen.queryByText('舊回答內容')).toBeNull()
})
