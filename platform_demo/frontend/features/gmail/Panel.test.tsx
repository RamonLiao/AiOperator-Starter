/// <reference types="vite/client" />
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'

vi.mock('./api', () => ({ sendMail: vi.fn() }))

import opsYaml from '../../../ops.yaml?raw'
import * as api from './api'
import Panel from './Panel'

beforeEach(() => {
  vi.mocked(api.sendMail).mockReset()
})
afterEach(cleanup)

const toBox = () => screen.getByRole('textbox', { name: '收件人' }) as HTMLInputElement
const subjectBox = () => screen.getByRole('textbox', { name: '主旨' }) as HTMLInputElement
const bodyBox = () => screen.getByRole('textbox', { name: '內容' }) as HTMLTextAreaElement
const trigger = () => screen.getByRole('button', { name: '寄出' }) as HTMLButtonElement
const confirm = () => fireEvent.click(screen.getByRole('button', { name: '確認送出' }))

// 確認框的內容（ConfirmAction 的 summary）；斷言只看這裡，免得輸入框裡的字也被算進去
const summary = () => document.getElementById(screen.getByRole('button', { name: '確認送出' }).getAttribute('aria-describedby') ?? '')?.textContent ?? ''

function fill(to = ' someone@example.com ', subject = ' 週五的會議改期 ', body = '  您好，\r\n會議改到下週一。  ') {
  fireEvent.change(toBox(), { target: { value: to } })
  fireEvent.change(subjectBox(), { target: { value: subject } })
  fireEvent.change(bodyBox(), { target: { value: body } })
}

function deferred<T>() {
  let resolve!: (v: T) => void
  let reject!: (e: unknown) => void
  const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej })
  return { promise, resolve, reject }
}

it('漂移守衛：ops.yaml 的 /mail 與 gmail.send 權限', () => {
  expect(opsYaml).toMatch(/path: \/mail, kind: write, conn: gmail/)
  expect(opsYaml).toMatch(/^google_scopes:\n(  - [a-z.]+\n)*  - gmail\.send$/m)
})

it('任何一欄只有空白都視為沒填：停用寄出鈕', () => {
  render(<Panel locked={false} />)
  expect(trigger().disabled).toBe(true)
  fill('   ', '主旨', '內容')
  expect(trigger().disabled).toBe(true)
  fill('a@example.com', '   ', '內容')
  expect(trigger().disabled).toBe(true)
  fill('a@example.com', '主旨', ' \n\t ')
  expect(trigger().disabled).toBe(true)
  fill('a@example.com', '主旨', '內容')
  expect(trigger().disabled).toBe(false)
})

it.each(['a@example.com,b@example.com', 'a@example.com b@example.com', '小明 <a@example.com>', 'a@example', '王小明@example.com', '=?utf-8?q?a?=@example.com', 'a@b@example.com'])(
  '收件人「%s」不是單一個 Email：停用寄出鈕並說明',
  (to) => {
    render(<Panel locked={false} />)
    fill(to, '主旨', '內容')
    expect(trigger().disabled).toBe(true)
    expect(document.body.textContent).toContain('單一個 Email')
  },
)

it.each(['=?utf-8?q?a?=', '週五 =?utf-8?b?5ZGo?= 會議', 'a=?b'])('主旨「%s」含 =?：停用寄出鈕並說明（後端同樣回 400）', (subject) => {
  render(<Panel locked={false} />)
  fill('a@example.com', subject, '內容')
  expect(trigger().disabled).toBe(true)
  expect(document.body.textContent).toContain('主旨不能包含「=?」')
})

it('主旨改掉 =? 後恢復可寄', () => {
  render(<Panel locked={false} />)
  fill('a@example.com', 'a=?b', '內容')
  expect(trigger().disabled).toBe(true)
  fill('a@example.com', 'a 週五', '內容')
  expect(trigger().disabled).toBe(false)
})

it('主旨超過 200 字、內容超過 5000 字：停用並說明', () => {
  render(<Panel locked={false} />)
  fill('a@example.com', 'x'.repeat(201), '內容')
  expect(trigger().disabled).toBe(true)
  fill('a@example.com', 'x'.repeat(200), 'y'.repeat(5001))
  expect(trigger().disabled).toBe(true)
  fill('a@example.com', 'x'.repeat(200), 'y'.repeat(5000))
  expect(trigger().disabled).toBe(false)
})

it('確認前先顯示收件人、主旨與完整內容；未確認不寄；送出的與確認框顯示的是同一份', async () => {
  // 為什麼重要：寄出後無法收回，確認框顯示的必須就是實際寄出的
  vi.mocked(api.sendMail).mockResolvedValue({ sent: true })
  render(<Panel locked={false} />)
  fill()
  fireEvent.click(trigger())
  expect(api.sendMail).not.toHaveBeenCalled()
  const shown = summary()
  for (const t of ['收件人：someone@example.com', '主旨：週五的會議改期', '您好，\n會議改到下週一。']) expect(shown).toContain(t)
  expect(shown).toContain('無法收回')
  confirm()
  await waitFor(() => expect(api.sendMail).toHaveBeenCalledTimes(1))
  expect(api.sendMail).toHaveBeenCalledWith('someone@example.com', '週五的會議改期', '您好，\n會議改到下週一。')
})

it('取消不寄；確認框開著時改內容，確認框跟著變，送出的仍與顯示一致', async () => {
  vi.mocked(api.sendMail).mockResolvedValue({ sent: true })
  render(<Panel locked={false} />)
  fill('a@example.com', '主旨', '舊內容')
  fireEvent.click(trigger())
  fireEvent.click(screen.getByRole('button', { name: '取消' }))
  expect(api.sendMail).not.toHaveBeenCalled()
  fireEvent.click(trigger())
  fireEvent.change(bodyBox(), { target: { value: '新內容' } })
  expect(summary()).toContain('新內容')
  expect(summary()).not.toContain('舊內容')
  confirm()
  await waitFor(() => expect(api.sendMail).toHaveBeenCalledWith('a@example.com', '主旨', '新內容'))
})

it('處理中停用所有輸入；連點確認只寄一次；成功後清空並說明', async () => {
  const d = deferred<{ sent: true }>()
  vi.mocked(api.sendMail).mockReturnValue(d.promise)
  render(<Panel locked={false} />)
  fill('a@example.com', '主旨', '內容')
  fireEvent.click(trigger())
  const ok = screen.getByRole('button', { name: '確認送出' })
  fireEvent.click(ok)
  fireEvent.click(ok)
  await waitFor(() => expect(toBox().disabled).toBe(true))
  expect(screen.getByRole('status', { name: '寄出中…' }).textContent).toContain('完成前請不要重新整理或關閉頁面')
  expect(subjectBox().disabled && bodyBox().disabled).toBe(true)
  d.resolve({ sent: true })
  await screen.findByText(/已交給 Gmail 寄出/)
  expect(api.sendMail).toHaveBeenCalledTimes(1)
  expect(toBox().value + subjectBox().value + bodyBox().value).toBe('')
})

it('寄出結果不確定（可能已寄出）：顯示原因、內容保留、不自動重寄', async () => {
  vi.mocked(api.sendMail).mockRejectedValue(new Error('Google 沒有明確回應，這封信可能已寄出。請先到 Gmail 的寄件備份確認，再決定要不要重寄。'))
  render(<Panel locked={false} />)
  fill('a@example.com', '主旨', '內容')
  fireEvent.click(trigger())
  confirm()
  expect((await screen.findByRole('alert')).textContent).toContain('可能已寄出')
  expect(toBox().value).toBe('a@example.com')
  expect(bodyBox().value).toBe('內容')
  expect(api.sendMail).toHaveBeenCalledTimes(1)
})

it('說明寄件人是使用者連結的 Google 帳號（讀不到寄件人，不顯示地址），且只能寄一位', () => {
  render(<Panel locked={false} />)
  const t = document.body.textContent ?? ''
  expect(t).toContain('你連結的 Google 帳號')
  expect(t).toContain('一位收件人')
})

it('locked 時寄出鈕停用', () => {
  render(<Panel locked />)
  fill('a@example.com', '主旨', '內容')
  expect(trigger().disabled).toBe(true)
})
