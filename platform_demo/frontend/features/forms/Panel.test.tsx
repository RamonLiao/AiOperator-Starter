/// <reference types="vite/client" />
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'

vi.mock('./api', async () => {
  const actual = await vi.importActual<typeof import('./api')>('./api')
  return { ...actual, createForm: vi.fn() }
})

import opsYaml from '../../../ops.yaml?raw'
import * as api from './api'
import Panel from './Panel'

const EDIT = 'https://docs.google.com/forms/d/abc/edit'
const RESP = 'https://docs.google.com/forms/d/e/abc/viewform'
const CREATED = { edit_url: EDIT, responder_url: RESP, published: true }

beforeEach(() => {
  vi.mocked(api.createForm).mockReset()
})
afterEach(cleanup)

const titleBox = () => screen.getByRole('textbox', { name: '表單標題' }) as HTMLInputElement
const qBox = (n: number) => screen.getByRole('textbox', { name: `第 ${n} 題的題目` }) as HTMLInputElement
const optBox = (n: number) => screen.getByRole('textbox', { name: `第 ${n} 題的選項（一行一個）` }) as HTMLTextAreaElement
const trigger = () => screen.getByRole('button', { name: '建立並發布表單' }) as HTMLButtonElement
const confirm = () => fireEvent.click(screen.getByRole('button', { name: '確認送出' }))

// 確認框的內容（ConfirmAction 的 summary）；斷言只看這裡，免得輸入框裡的字也被算進去
const summary = () => document.getElementById(screen.getByRole('button', { name: '確認送出' }).getAttribute('aria-describedby') ?? '')?.textContent ?? ''

function fill(title = ' 活動報名表 ', q1 = ' 你的姓名 ') {
  fireEvent.change(titleBox(), { target: { value: title } })
  fireEvent.change(qBox(1), { target: { value: q1 } })
}

function deferred<T>() {
  let resolve!: (v: T) => void
  let reject!: (e: unknown) => void
  const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej })
  return { promise, resolve, reject }
}

it('漂移守衛：ops.yaml 的 /forms 與 forms.body 權限', () => {
  expect(opsYaml).toMatch(/path: \/forms, kind: write, conn: gdrive/)
  expect(opsYaml).toMatch(/^google_scopes:\n(  - [a-z.]+\n)*  - forms\.body$/m)
})

it('只有空白的標題或題目視為沒填：停用建立鈕', () => {
  render(<Panel locked={false} />)
  expect(trigger().disabled).toBe(true)
  fill('   ', '   ')
  expect(trigger().disabled).toBe(true)
  fill('標題', '   ')
  expect(trigger().disabled).toBe(true)
  fill('   ', '題目')
  expect(trigger().disabled).toBe(true)
  fill('標題', '題目')
  expect(trigger().disabled).toBe(false)
})

it('單選題要 2 到 10 個不重複的選項（空行不算），否則停用並說明', () => {
  render(<Panel locked={false} />)
  fill('標題', '題目')
  fireEvent.change(screen.getByRole('combobox', { name: '第 1 題的題型' }), { target: { value: 'choice' } })
  for (const bad of ['', '紅', '紅\n\n  \n', '紅\n紅', Array.from({ length: 11 }, (_, i) => `選${i}`).join('\n'), '紅\n' + 'x'.repeat(101)]) {
    fireEvent.change(optBox(1), { target: { value: bad } })
    expect(trigger().disabled).toBe(true)
  }
  fireEvent.change(optBox(1), { target: { value: '紅\n\n 藍 ' } })
  expect(trigger().disabled).toBe(false)
})

it('確認前先顯示完整內容；未確認不呼叫；確認後送出的與確認框顯示的是同一份', async () => {
  // 為什麼重要：確認框是使用者唯一能擋下的時機，顯示的必須就是實際送出的
  vi.mocked(api.createForm).mockResolvedValue(CREATED)
  render(<Panel locked={false} />)
  fill()
  fireEvent.click(screen.getByRole('button', { name: '加一題' }))
  fireEvent.change(qBox(2), { target: { value: ' 喜歡的顏色 ' } })
  fireEvent.change(screen.getByRole('combobox', { name: '第 2 題的題型' }), { target: { value: 'choice' } })
  fireEvent.change(optBox(2), { target: { value: ' 紅 \n\n藍' } })
  fireEvent.click(trigger())
  expect(api.createForm).not.toHaveBeenCalled()
  const shown = summary()
  for (const t of ['標題：活動報名表', '你的姓名（簡答）', '喜歡的顏色（單選：紅、藍）']) expect(shown).toContain(t)
  confirm()
  await waitFor(() => expect(api.createForm).toHaveBeenCalledTimes(1))
  expect(api.createForm).toHaveBeenCalledWith('活動報名表', [
    { title: '你的姓名', type: 'short' },
    { title: '喜歡的顏色', type: 'choice', options: ['紅', '藍'] },
  ])
})

it('處理中停用所有輸入與按鈕；連點確認只送一次', async () => {
  const d = deferred<typeof CREATED>()
  vi.mocked(api.createForm).mockReturnValue(d.promise)
  render(<Panel locked={false} />)
  fill()
  fireEvent.click(trigger())
  const ok = screen.getByRole('button', { name: '確認送出' })
  fireEvent.click(ok)
  fireEvent.click(ok)
  await waitFor(() => expect(titleBox().disabled).toBe(true))
  expect(screen.getByRole('status', { name: '建立中…' }).textContent).toContain('完成前請不要重新整理或關閉頁面')
  for (const el of [...screen.getAllByRole('textbox'), ...screen.getAllByRole('combobox'), ...screen.getAllByRole('button')]) {
    expect((el as HTMLInputElement).disabled).toBe(true)
  }
  d.resolve(CREATED)
  await screen.findByDisplayValue(RESP)
  expect(api.createForm).toHaveBeenCalledTimes(1)
})

it('成功：填答網址與編輯網址是可選取的文字、不是連結；建立後不能再建，要按重新開始', async () => {
  vi.mocked(api.createForm).mockResolvedValue(CREATED)
  render(<Panel locked={false} />)
  fill()
  fireEvent.click(trigger())
  confirm()
  expect((await screen.findByDisplayValue(RESP) as HTMLInputElement).readOnly).toBe(true)
  expect((screen.getByDisplayValue(EDIT) as HTMLInputElement).readOnly).toBe(true)
  expect(document.querySelector('a')).toBeNull()
  expect(trigger().disabled).toBe(true)
  fireEvent.click(screen.getByRole('button', { name: '重新開始' }))
  expect(titleBox().value).toBe('')
  expect(screen.queryByDisplayValue(RESP)).toBeNull()
  expect(trigger().disabled).toBe(true)
})

it('已建立但沒發布：顯示原因與編輯網址，輸入鎖住、不能再按建立', async () => {
  // 為什麼重要：這時表單已在雲端硬碟；再按建立會多出另一份
  vi.mocked(api.createForm).mockRejectedValue(new api.PartialError('表單已建立也加好題目，但尚未發布（Google 拒絕這次操作）。不要重按建立。', EDIT))
  render(<Panel locked={false} />)
  fill()
  fireEvent.click(trigger())
  confirm()
  const a = await screen.findByRole('alert')
  expect(a.textContent).toContain('尚未發布')
  expect((screen.getByDisplayValue(EDIT) as HTMLInputElement).readOnly).toBe(true)
  expect(screen.queryByDisplayValue(RESP)).toBeNull()
  expect(trigger().disabled).toBe(true)
  expect(titleBox().disabled).toBe(true)
  expect(document.querySelector('a')).toBeNull()
})

it('已建立但拿不到編輯網址：說明到雲端硬碟找，仍不能再按建立', async () => {
  vi.mocked(api.createForm).mockRejectedValue(new api.PartialError('表單已建立，但尚未發布。請到 Google 雲端硬碟找這份表單。', null))
  render(<Panel locked={false} />)
  fill()
  fireEvent.click(trigger())
  confirm()
  expect((await screen.findByRole('alert')).textContent).toContain('雲端硬碟')
  expect(document.querySelectorAll('input[readonly]').length).toBe(0)
  expect(trigger().disabled).toBe(true)
})

it('結果不確定（可能已建立）：顯示原因、輸入保留、不自動重送；使用者可自行再試', async () => {
  vi.mocked(api.createForm).mockRejectedValue(new Error('表單可能已建立，請先到 Google 雲端硬碟確認有沒有，再決定要不要重新建立'))
  render(<Panel locked={false} />)
  fill()
  fireEvent.click(trigger())
  confirm()
  expect((await screen.findByRole('alert')).textContent).toContain('可能已建立')
  expect(titleBox().value).toBe(' 活動報名表 ')
  expect(api.createForm).toHaveBeenCalledTimes(1)
  expect(trigger().disabled).toBe(false)
})

it('說明建立後的權限範圍與建立沒有防重複', () => {
  render(<Panel locked={false} />)
  const t = document.body.textContent ?? ''
  expect(t).toContain('雲端硬碟')
  expect(t).toContain('防重複')
})

it('locked 時建立鈕停用、輸入停用', () => {
  render(<Panel locked />)
  expect(trigger().disabled).toBe(true)
  expect(titleBox().disabled).toBe(true)
})
