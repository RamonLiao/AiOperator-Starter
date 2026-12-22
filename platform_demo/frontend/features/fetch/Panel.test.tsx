/// <reference types="vite/client" />
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'

vi.mock('./api', () => ({ fetchPage: vi.fn() }))

import opsYaml from '../../../ops.yaml?raw'
import * as api from './api'
import Panel, { EST_USD } from './Panel'

const line = opsYaml.split('\n').find((l) => l.includes('path: /fetch,'))!
const opsNum = (k: string) => line.match(new RegExp('[ ,{]' + k + ': ([0-9.]+)'))?.[1]

beforeEach(() => {
  vi.mocked(api.fetchPage).mockReset()
})
afterEach(cleanup)

const type = (v: string) => fireEvent.change(screen.getByRole('textbox', { name: /網址/ }), { target: { value: v } })
const open = () => fireEvent.click(screen.getByRole('button', { name: '抓取網頁（會收項目費）' }))
const confirm = () => fireEvent.click(screen.getByRole('button', { name: '確認送出' }))

it('漂移守衛：項目費等於 ops.yaml，且 ops.yaml 沒有 cap_est_usd', () => {
  expect(EST_USD).toBe(opsNum('est_usd'))
  expect(opsNum('cap_est_usd')).toBeUndefined()
  render(<Panel locked={false} />)
  type('https://a.example')
  open()
  const text = document.body.textContent ?? ''
  expect(text).toContain('這個能力本身不收費，只收項目費 US$' + opsNum('est_usd'))
  expect(text).not.toContain('預估約')
})

it('未按確認不呼叫；確認後才送', async () => {
  vi.mocked(api.fetchPage).mockResolvedValue({ final_url: 'https://a.example/', status: 200, content_type: 'text/html', text: 'hi' })
  render(<Panel locked={false} />)
  type('https://a.example')
  open()
  expect(screen.getByText(/https:\/\/a\.example/)).toBeTruthy()
  expect(api.fetchPage).not.toHaveBeenCalled()
  confirm()
  await waitFor(() => expect(api.fetchPage).toHaveBeenCalledWith('https://a.example'))
})

it('不是 http／https 開頭、空白、超過 2048 字都停用按鈕', () => {
  render(<Panel locked={false} />)
  const btn = () => screen.getByRole('button', { name: '抓取網頁（會收項目費）' }) as HTMLButtonElement
  for (const bad of ['', '  ', 'ftp://a.example', 'a.example', 'javascript:alert(1)', 'https://' + 'a'.repeat(2041)]) {
    type(bad)
    expect(btn().disabled).toBe(true)
  }
  type('http://a.example')
  expect(btn().disabled).toBe(false)
})

it('送出中再按不重送', async () => {
  let done!: (v: unknown) => void
  vi.mocked(api.fetchPage).mockReturnValue(new Promise((r) => (done = r)) as never)
  render(<Panel locked={false} />)
  type('https://a.example')
  open()
  const ok = screen.getByRole('button', { name: '確認送出' })
  fireEvent.click(ok)
  fireEvent.click(ok)
  fireEvent.click(await screen.findByRole('button', { name: '抓取中…' }))
  expect(api.fetchPage).toHaveBeenCalledTimes(1)
  done({ final_url: 'x', status: 200, content_type: '', text: '' })
})

it.each([
  ['402', '點數不足，這次不會扣點。請先儲值後再試。'],
  ['429', '目前同時使用的人太多，這次不會扣點。請稍後再試。'],
])('%s 的說明顯示在 role="alert"', async (_s, msg) => {
  vi.mocked(api.fetchPage).mockRejectedValue(new Error(msg))
  render(<Panel locked={false} />)
  type('https://a.example')
  open()
  confirm()
  expect((await screen.findByRole('alert')).textContent).toContain(msg)
})

it('抓回的網頁文字當純文字顯示：不產生元素、不執行', async () => {
  // 為什麼重要：網頁內容是第三方的，用 HTML 渲染等於讓任何網站在工具頁裡執行程式
  vi.mocked(api.fetchPage).mockResolvedValue({
    final_url: 'https://a.example/',
    status: 200,
    content_type: 'text/html',
    text: '<img src=x onerror=alert(1)><script>alert(2)</script><a href="javascript:alert(3)">x</a>',
  })
  render(<Panel locked={false} />)
  type('https://a.example')
  open()
  confirm()
  await screen.findByText(/<script>alert\(2\)<\/script>/)
  expect(document.querySelector('img')).toBeNull()
  expect(document.querySelector('script')).toBeNull()
  expect(document.querySelector('a')).toBeNull()
})

it('顯示最終網址與狀態碼', async () => {
  vi.mocked(api.fetchPage).mockResolvedValue({ final_url: 'https://a.example/home', status: 404, content_type: 'text/html', text: '' })
  render(<Panel locked={false} />)
  type('https://a.example')
  open()
  confirm()
  await screen.findByText(/https:\/\/a\.example\/home/)
  expect(screen.getByText(/404/)).toBeTruthy()
})

// ---- 說明停用原因、舊錯誤與舊結果不留在新輸入旁 ----

it('網址格式不符時，輸入框用 aria-describedby 連到停用原因（讀屏讀得到）；空白且沒輸入時不提示', () => {
  render(<Panel locked={false} />)
  const input = screen.getByRole('textbox', { name: /網址/ })
  expect(input.getAttribute('aria-describedby')).toBeNull()
  expect(screen.queryByText(/網址要以 http/)).toBeNull()
  type('example.com')
  const id = input.getAttribute('aria-describedby')
  expect(id).toBeTruthy()
  expect(document.getElementById(id!)?.textContent).toMatch(/網址要以 http:\/\/ 或 https:\/\/ 開頭/)
  type('https://a.example')
  expect(input.getAttribute('aria-describedby')).toBeNull()
})

it('失敗後改輸入：舊錯誤馬上消失（不等下一次送出）', async () => {
  vi.mocked(api.fetchPage).mockRejectedValue(new Error('無法連到這個網址。請檢查網址後再試。'))
  render(<Panel locked={false} />)
  type('https://a.example')
  open()
  confirm()
  await screen.findByRole('alert')
  type('https://b.example')
  expect(screen.queryByRole('alert')).toBeNull()
})

it('成功後改輸入：舊結果不留在新網址旁；處理中輸入框停用', async () => {
  let done!: (v: unknown) => void
  vi.mocked(api.fetchPage).mockReturnValue(new Promise((r) => (done = r)) as never)
  render(<Panel locked={false} />)
  type('https://a.example')
  open()
  confirm()
  expect((screen.getByRole('textbox', { name: /網址/ }) as HTMLInputElement).disabled).toBe(true)
  done({ final_url: 'https://a.example/', status: 200, content_type: 'text/html', text: '舊頁面內容' })
  await screen.findByText('舊頁面內容')
  type('https://b.example')
  expect(screen.queryByText('舊頁面內容')).toBeNull()
})
