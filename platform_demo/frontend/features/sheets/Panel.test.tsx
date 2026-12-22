/// <reference types="vite/client" />
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'

vi.mock('./api', () => ({ readSheet: vi.fn(), appendRow: vi.fn() }))

import opsYaml from '../../../ops.yaml?raw'
import { ApiError } from '../../api'
import * as api from './api'
import Panel from './Panel'

const URL_OK = 'https://docs.google.com/spreadsheets/d/1AbCdEfGhIjKlMnOpQrStUvWxYz0123456789/edit'
const DATA = { title: '我的表', rows: [['姓名', '數量'], ['小明', '3']] }

beforeEach(() => {
  vi.mocked(api.readSheet).mockReset()
  vi.mocked(api.appendRow).mockReset()
})
afterEach(cleanup)

const typeUrl = (v: string) => fireEvent.change(screen.getByRole('textbox', { name: /試算表網址/ }), { target: { value: v } })
const readBtn = () => screen.getByRole('button', { name: '讀取前 10 列' }) as HTMLButtonElement
async function readOk(data = DATA) {
  vi.mocked(api.readSheet).mockResolvedValue(data)
  render(<Panel locked={false} />)
  typeUrl(URL_OK)
  fireEvent.click(readBtn())
  await screen.findByText(/試算表：/)
}
const cell = (n: number) => screen.getByRole('textbox', { name: `第 ${n} 欄` }) as HTMLInputElement

it('漂移守衛：ops.yaml 的兩支 API 與權限範圍', () => {
  expect(opsYaml).toMatch(/path: \/sheet\/read, kind: read, conn: gsheets/)
  expect(opsYaml).toMatch(/path: \/sheet\/append, kind: write, conn: gsheets/)
  expect(opsYaml).toMatch(/^google_scopes:\n(  - [a-z.]+\n)*  - spreadsheets$/m)
})

it('網址不是 Google 試算表開頭、含 @、空白 → 停用讀取鈕，不呼叫', () => {
  render(<Panel locked={false} />)
  for (const bad of ['', '  ', 'https://evil.example/spreadsheets/d/' + 'a'.repeat(30), 'https://docs.google.com@evil.example/spreadsheets/d/' + 'a'.repeat(30), 'https://docs.google.com/spreadsheets/d/short', URL_OK + '?next=a@b', URL_OK + '/' + 'x'.repeat(2100)]) {
    typeUrl(bad)
    expect(readBtn().disabled).toBe(true)
  }
  typeUrl(URL_OK)
  expect(readBtn().disabled).toBe(false)
  expect(api.readSheet).not.toHaveBeenCalled()
})

it('讀取：送出去頭尾空白，標題與列以純文字顯示', async () => {
  vi.mocked(api.readSheet).mockResolvedValue({ title: '<b>表</b>', rows: [['<img src=x onerror=alert(1)>', '=1+1']] })
  render(<Panel locked={false} />)
  typeUrl('  ' + URL_OK + '  ')
  fireEvent.click(readBtn())
  await screen.findByText(/<b>表<\/b>/)
  expect(api.readSheet).toHaveBeenCalledWith(URL_OK)
  expect(screen.getByText('<img src=x onerror=alert(1)>')).toBeTruthy()
  expect(document.querySelector('img')).toBeNull()
  expect(document.querySelector('b')).toBeNull()
})

it('網址與讀到的內容都不是連結（沙箱分頁用不了 Google）', async () => {
  await readOk()
  expect(document.querySelector('a')).toBeNull()
})

it('讀取前、讀取失敗：看不到新增區塊的送出鈕', async () => {
  vi.mocked(api.readSheet).mockRejectedValue(new Error('x'))
  render(<Panel locked={false} />)
  expect(screen.queryByRole('button', { name: '新增一列' })).toBeNull()
  typeUrl(URL_OK)
  fireEvent.click(readBtn())
  await screen.findByRole('alert')
  expect(screen.queryByRole('button', { name: '新增一列' })).toBeNull()
})

it('平台 409：直接顯示 detail 與到「我的連線」的說明，在 role="alert"', async () => {
  vi.mocked(api.readSheet).mockRejectedValue(new ApiError('請先連結 Google　請到平台的「我的連線」連結 Google 帳號後再試。', 409))
  render(<Panel locked={false} />)
  typeUrl(URL_OK)
  fireEvent.click(readBtn())
  const a = await screen.findByRole('alert')
  expect(a.textContent).toContain('請先連結 Google')
  expect(a.textContent).toContain('我的連線')
})

it('新增一列：欄數跟讀到的最寬那列一樣，最多 8 欄', async () => {
  await readOk({ title: 't', rows: [['a'], ['b', 'c', 'd', 'e', 'f', 'g', 'h', 'i', 'j']] })
  expect(screen.getAllByRole('textbox', { name: /^第 \d 欄$/ })).toHaveLength(8)
  cleanup()
  await readOk({ title: 't2', rows: [] })
  expect(screen.getAllByRole('textbox', { name: /^第 \d 欄$/ })).toHaveLength(1)
})

it('新增前先顯示內容並確認：未確認不呼叫；確認後只送一次，成功後清空輸入', async () => {
  // 為什麼重要：寫進別人也看得到的試算表是動作無法收回的；先看到內容才按確認
  await readOk()
  vi.mocked(api.appendRow).mockResolvedValue({ ok: true, updated_range: null })
  fireEvent.change(cell(1), { target: { value: '=1+1' } })
  fireEvent.change(cell(2), { target: { value: '5' } })
  fireEvent.click(screen.getByRole('button', { name: '新增一列' }))
  expect(screen.getAllByText(/=1\+1/).length).toBeGreaterThan(0)
  expect(screen.getAllByText(/我的表/).length).toBeGreaterThan(1)
  expect(api.appendRow).not.toHaveBeenCalled()
  const ok = screen.getByRole('button', { name: '確認送出' })
  fireEvent.click(ok)
  fireEvent.click(ok)
  await waitFor(() => expect(api.appendRow).toHaveBeenCalledTimes(1))
  expect(api.appendRow).toHaveBeenCalledWith(URL_OK, ['=1+1', '5'])
  await screen.findByText(/已新增一列/)
  await waitFor(() => expect(cell(1).value).toBe(''))
})

it('全部格子都是空的：不能新增', async () => {
  await readOk()
  expect((screen.getByRole('button', { name: '新增一列' }) as HTMLButtonElement).disabled).toBe(true)
  fireEvent.change(cell(1), { target: { value: 'x' } })
  expect((screen.getByRole('button', { name: '新增一列' }) as HTMLButtonElement).disabled).toBe(false)
})

it('改網址：舊的讀取結果與新增區塊立刻消失，不留在新網址旁', async () => {
  // 為什麼重要：舊表的內容放在新網址旁，使用者會以為寫的是新那份
  await readOk()
  typeUrl(URL_OK.replace('1AbC', '2ZyX'))
  expect(screen.queryByText(/我的表/)).toBeNull()
  expect(screen.queryByRole('button', { name: '新增一列' })).toBeNull()
})

it('新增失敗：顯示原因，輸入保留，不自動重送', async () => {
  await readOk()
  vi.mocked(api.appendRow).mockRejectedValue(new Error('Google 沒有明確回應，這一列可能已經寫入。請先重新讀取確認'))
  fireEvent.change(cell(1), { target: { value: '保留我' } })
  fireEvent.click(screen.getByRole('button', { name: '新增一列' }))
  fireEvent.click(screen.getByRole('button', { name: '確認送出' }))
  const a = await screen.findByRole('alert')
  expect(a.textContent).toContain('可能已經寫入')
  // 結果不確定時附上試算表網址，讓使用者能直接去 Google 看（以可選取文字顯示，不是連結）
  expect((screen.getByLabelText(/試算表網址（複製後/) as HTMLInputElement).value).toBe(URL_OK)
  expect(cell(1).value).toBe('保留我')
  expect(api.appendRow).toHaveBeenCalledTimes(1)
})

it('新增進行中不能改網址（結果對應關係不能在送出時變）', async () => {
  await readOk()
  let done!: (v: unknown) => void
  vi.mocked(api.appendRow).mockReturnValue(new Promise((r) => (done = r)) as never)
  fireEvent.change(cell(1), { target: { value: 'x' } })
  fireEvent.click(screen.getByRole('button', { name: '新增一列' }))
  fireEvent.click(screen.getByRole('button', { name: '確認送出' }))
  await waitFor(() => expect((screen.getByRole('textbox', { name: /試算表網址/ }) as HTMLInputElement).disabled).toBe(true))
  done({ ok: true })
})

it('locked 時全部停用', async () => {
  render(<Panel locked />)
  typeUrl(URL_OK)
  expect(readBtn().disabled).toBe(true)
})

const URL_B = URL_OK.replace('1AbC', '2ZyX')

it('讀取中網址欄停用（第一層）', async () => {
  // 為什麼重要：讀取中改網址，回來的表格會對不上欄位裡的網址
  let done!: (v: unknown) => void
  vi.mocked(api.readSheet).mockReturnValue(new Promise((r) => (done = r)) as never)
  render(<Panel locked={false} />)
  typeUrl(URL_OK)
  fireEvent.click(readBtn())
  await waitFor(() => expect((screen.getByRole('textbox', { name: /試算表網址/ }) as HTMLInputElement).disabled).toBe(true))
  done(DATA)
  await screen.findByText(/試算表：/)
  expect((screen.getByRole('textbox', { name: /試算表網址/ }) as HTMLInputElement).disabled).toBe(false)
})

it('讀取中網址被改成別的：舊網址的結果不套用（第二層，不靠欄位停用）', async () => {
  let done!: (v: unknown) => void
  vi.mocked(api.readSheet).mockReturnValue(new Promise((r) => (done = r)) as never)
  render(<Panel locked={false} />)
  typeUrl(URL_OK)
  fireEvent.click(readBtn())
  typeUrl(URL_B) // fireEvent 不受 disabled 擋，直接模擬「欄位沒停用」的情況
  done(DATA)
  await waitFor(() => expect(readBtn().disabled).toBe(false))
  expect(screen.queryByText(/試算表：/)).toBeNull()
  expect(screen.queryByRole('button', { name: '新增一列' })).toBeNull()
})

it('確認框列出實際要寫入的網址與內容，與送出的完全相同', async () => {
  await readOk()
  vi.mocked(api.appendRow).mockResolvedValue({ ok: true, updated_range: null })
  fireEvent.change(cell(1), { target: { value: '甲' } })
  fireEvent.change(cell(2), { target: { value: '乙' } })
  fireEvent.click(screen.getByRole('button', { name: '新增一列' }))
  const text = document.body.textContent ?? ''
  expect(text).toContain('試算表網址：' + URL_OK)
  expect(text).toContain('甲｜乙')
  fireEvent.click(screen.getByRole('button', { name: '確認送出' }))
  await waitFor(() => expect(api.appendRow).toHaveBeenCalledWith(URL_OK, ['甲', '乙']))
})

it('新增處理中顯示「完成前請不要重新整理或關閉頁面」', async () => {
  await readOk()
  let done!: () => void
  vi.mocked(api.appendRow).mockReturnValue(new Promise((res) => { done = () => res({ ok: true, updated_range: null }) }))
  fireEvent.change(cell(1), { target: { value: 'a' } })
  fireEvent.click(screen.getByRole('button', { name: '新增一列' }))
  fireEvent.click(screen.getByRole('button', { name: '確認送出' }))
  expect((await screen.findByRole('status', { name: '新增中…' })).textContent).toContain('完成前請不要重新整理或關閉頁面')
  done()
  await screen.findByText(/已新增一列/)
})

it('只有空白的格子視同空白：不能新增；確認框與實際寫入的值都已去頭尾空白', async () => {
  // 為什麼重要：後端會去空白，若畫面顯示的與寫入的不同，使用者確認的不是實際寫進去的內容
  await readOk()
  vi.mocked(api.appendRow).mockResolvedValue({ ok: true, updated_range: null })
  fireEvent.change(cell(1), { target: { value: '   ' } })
  fireEvent.change(cell(2), { target: { value: '　 ' } })
  expect((screen.getByRole('button', { name: '新增一列' }) as HTMLButtonElement).disabled).toBe(true)
  fireEvent.change(cell(1), { target: { value: '  甲  ' } })
  fireEvent.change(cell(2), { target: { value: ' ' } })
  fireEvent.click(screen.getByRole('button', { name: '新增一列' }))
  const text = document.body.textContent ?? ''
  expect(text).toContain('甲｜（空白）')
  fireEvent.click(screen.getByRole('button', { name: '確認送出' }))
  await waitFor(() => expect(api.appendRow).toHaveBeenCalledWith(URL_OK, ['甲', '']))
})

// ---- 網址錯誤說明、360 寬不橫向超出 ----

it('網址不符：說明要貼什麼並附網址格式例子；讀屏讀得到（aria-describedby）；空白時不提示', () => {
  // 為什麼重要：舊說明只寫「且不含 @」，新手看不出要貼哪一段、長什麼樣子
  render(<Panel locked={false} />)
  const input = screen.getByRole('textbox', { name: /試算表網址/ })
  expect(input.getAttribute('aria-describedby')).toBeNull()
  typeUrl('https://docs.google.com/spreadsheets/d/abc123/edit')
  const id = input.getAttribute('aria-describedby')
  expect(id).toBeTruthy()
  const hint = document.getElementById(id!)!.textContent ?? ''
  expect(hint).toContain('https://docs.google.com/spreadsheets/d/')
  expect(hint).toMatch(/瀏覽器網址列/)
  expect(hint).not.toContain('且不含 @')
  typeUrl(URL_OK)
  expect(input.getAttribute('aria-describedby')).toBeNull()
})

it('網址說明文字的標籤可在任意位置換行（長網址不會把手機 360 寬頁面撐出橫向捲軸）', () => {
  render(<Panel locked={false} />)
  const label = screen.getByText(/試算表網址（https/)
  expect(label.className).toMatch(/break-(all|words)|wrap-anywhere/)
})

async function appendWith(result: { ok: true; updated_range: string | null }) {
  await readOk()
  vi.mocked(api.appendRow).mockResolvedValue(result)
  fireEvent.change(cell(1), { target: { value: 'x' } })
  fireEvent.click(screen.getByRole('button', { name: '新增一列' }))
  fireEvent.click(screen.getByRole('button', { name: '確認送出' }))
  return screen.findByText(/已新增一列/)
}

it('新增成功：顯示 Google 回報的實際寫入範圍與試算表網址，不叫人去前 10 列找', async () => {
  // 為什麼重要：新列加在資料最下方，不一定在前 10 列；叫人看前 10 列會讓人以為沒寫進去而重送
  const done = await appendWith({ ok: true, updated_range: "'工作表1'!A12:B12" })
  expect(done.closest('p')!.textContent).toContain("'工作表1'!A12:B12")
  expect(document.body.textContent).not.toMatch(/再按「讀取前 10 列」/)
  expect((screen.getByLabelText(/試算表網址（複製後/) as HTMLInputElement).value).toBe(URL_OK)
  expect(document.body.textContent).not.toContain('不是從 A 欄')
})

it('新增成功但 Google 沒回範圍：照實說不知道位置，叫人捲到最下面確認', async () => {
  const done = await appendWith({ ok: true, updated_range: null })
  expect(done.closest('p')!.textContent).toContain('沒有回報')
  expect(done.closest('p')!.textContent).toContain('最下面')
})

it.each(["'工作表1'!C12:D12", "工作表1!B3"])('實際寫入不是從 A 欄開始（%s）：照實顯示範圍並提醒檢查', async (range) => {
  // 為什麼重要：寫進錯的欄位時，使用者要知道去檢查，而不是以為資料對齊了
  const done = await appendWith({ ok: true, updated_range: range })
  const t = done.closest('p')!.textContent!
  expect(t).toContain(range)
  expect(t).toContain('不是從 A 欄開始')
})

it('A 欄開頭的範圍（含工作表名稱裡有 ! 與數字）不誤報', async () => {
  const done = await appendWith({ ok: true, updated_range: "'B!2 表'!A5:H5" })
  expect(done.closest('p')!.textContent).not.toContain('不是從 A 欄開始')
})
