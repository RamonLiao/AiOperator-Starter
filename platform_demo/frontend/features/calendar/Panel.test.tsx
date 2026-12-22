/// <reference types="vite/client" />
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'

vi.mock('./api', () => ({ listEvents: vi.fn(), createEvent: vi.fn(), getEvent: vi.fn(), newEventId: vi.fn() }))

import opsYaml from '../../../ops.yaml?raw'
import { ApiError } from '../../api'
import * as api from './api'
import Panel from './Panel'

const EV = { title: '和客戶開會', all_day: false, date: '2026-12-14', end_date: '2026-12-14', start_time: '09:00', end_time: '10:30' }

let ids: string[]
beforeEach(() => {
  ids = []
  vi.mocked(api.listEvents).mockReset().mockResolvedValue([])
  vi.mocked(api.createEvent).mockReset()
  vi.mocked(api.getEvent).mockReset()
  vi.mocked(api.newEventId).mockReset().mockImplementation(() => {
    const id = `id${ids.length + 1}`.padEnd(5, '0')
    ids.push(id)
    return id
  })
})
afterEach(() => {
  vi.useRealTimers()
  cleanup()
})

const titleBox = () => screen.getByRole('textbox', { name: '標題' }) as HTMLInputElement
const dateBox = () => screen.getByLabelText('日期') as HTMLInputElement
const startBox = () => screen.getByLabelText('開始時間') as HTMLInputElement
const endBox = () => screen.getByLabelText('結束時間') as HTMLInputElement
const trigger = () => screen.getByRole('button', { name: '新增行程' }) as HTMLButtonElement
const confirm = () => fireEvent.click(screen.getByRole('button', { name: '確認送出' }))

// 確認框的內容（ConfirmAction 的 summary）；斷言只看這裡，免得輸入框裡的字也被算進去
const summary = () => document.getElementById(screen.getByRole('button', { name: '確認送出' }).getAttribute('aria-describedby') ?? '')?.textContent ?? ''

function fill(title = ' 和客戶開會 ', date = '2026-12-14', start = '09:00', end = '10:30') {
  fireEvent.change(titleBox(), { target: { value: title } })
  fireEvent.change(dateBox(), { target: { value: date } })
  fireEvent.change(startBox(), { target: { value: start } })
  fireEvent.change(endBox(), { target: { value: end } })
}

function deferred<T>() {
  let resolve!: (v: T) => void
  let reject!: (e: unknown) => void
  const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej })
  return { promise, resolve, reject }
}

it('漂移守衛：ops.yaml 的 /events 讀寫與 calendar.events 權限', () => {
  expect(opsYaml).toMatch(/path: \/events, kind: read, conn: gcal/)
  expect(opsYaml).toMatch(/path: \/events, kind: write, conn: gcal/)
  expect(opsYaml).toMatch(/path: \/event, kind: read, conn: gcal/)
  expect(opsYaml).toMatch(/^google_scopes:\n(  - [a-z.]+\n)*  - calendar\.events$/m)
})

it('預設日期用台北時間算，不看瀏覽器的時區', () => {
  // 為什麼重要：UTC 16:30 在台北已是隔天 00:30；用本機時區（或 UTC）會預設成前一天
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date('2026-12-16T17:30:00Z'))
  render(<Panel locked={false} />)
  expect(dateBox().value).toBe('2026-12-17')
})

it('開啟時列出接下來的行程（純文字）；全天行程顯示全天', async () => {
  vi.mocked(api.listEvents).mockResolvedValue([EV, { ...EV, title: '<img src=x onerror=alert(1)>', all_day: true, start_time: null, end_time: null, end_date: '2026-12-16' }])
  render(<Panel locked={false} />)
  await screen.findByText('和客戶開會')
  expect(screen.getByText('<img src=x onerror=alert(1)>')).toBeTruthy()
  expect(document.querySelector('img')).toBeNull()
  expect(document.body.textContent).toContain('全天')
  expect(document.body.textContent).toContain('09:00–10:30')
})

it('空清單說明沒有接下來的行程；讀取失敗顯示原因並可重新載入', async () => {
  vi.mocked(api.listEvents).mockRejectedValueOnce(new Error('請先連結 Google　請到平台的「我的連線」連結 Google 帳號後再試。'))
  render(<Panel locked={false} />)
  const a = await screen.findByRole('alert')
  expect(a.textContent).toContain('我的連線')
  fireEvent.click(screen.getByRole('button', { name: '重新載入' }))
  await screen.findByText(/沒有接下來的行程/)
  expect(screen.queryByRole('alert')).toBeNull()
})

it('只有空白的標題視為沒填；結束不晚於開始、缺日期時間 → 停用並說明', () => {
  render(<Panel locked={false} />)
  fill('   ')
  expect(trigger().disabled).toBe(true)
  fill('標題', '2026-12-14', '10:00', '10:00')
  expect(trigger().disabled).toBe(true)
  expect(document.body.textContent).toContain('結束時間要晚於開始時間')
  fill('標題', '2026-12-14', '10:00', '09:00')
  expect(trigger().disabled).toBe(true)
  fill('標題', '', '09:00', '10:00')
  expect(trigger().disabled).toBe(true)
  fill('標題', '2026-12-14', '09:00', '10:00')
  expect(trigger().disabled).toBe(false)
})

it('確認前先顯示標題、日期、時間（台北時間）並說明不邀請任何人；送出的與顯示的是同一份', async () => {
  vi.mocked(api.createEvent).mockResolvedValue({ created: true, event: null })
  render(<Panel locked={false} />)
  fill()
  fireEvent.click(trigger())
  expect(api.createEvent).not.toHaveBeenCalled()
  const shown = summary()
  for (const t of ['標題：和客戶開會', '日期：2026-12-14（台北時間）', '時間：09:00–10:30（台北時間）', '不會邀請']) expect(shown).toContain(t)
  confirm()
  await waitFor(() => expect(api.createEvent).toHaveBeenCalledTimes(1))
  expect(api.createEvent).toHaveBeenCalledWith({ title: '和客戶開會', date: '2026-12-14', start_time: '09:00', end_time: '10:30' }, ids[0])
})

it('失敗後同一份內容再送：沿用同一個 event_id；改了內容才換新的', async () => {
  // 為什麼重要：第一次逾時但其實已建立，Google 靠同一個 id 去重；每次換 id 就會建出兩個行程
  vi.mocked(api.createEvent).mockRejectedValue(new Error('行程可能已建立，請先按確認有沒有建立'))
  render(<Panel locked={false} />)
  fill()
  fireEvent.click(trigger())
  confirm()
  await screen.findByRole('alert')
  fireEvent.click(trigger())
  confirm()
  await waitFor(() => expect(api.createEvent).toHaveBeenCalledTimes(2))
  expect(vi.mocked(api.createEvent).mock.calls[1][1]).toBe(vi.mocked(api.createEvent).mock.calls[0][1])
  expect(api.newEventId).toHaveBeenCalledTimes(1)
  // 只差前後空白＝同一份實際內容，仍沿用
  fireEvent.change(titleBox(), { target: { value: '  和客戶開會' } })
  fireEvent.click(trigger())
  confirm()
  await waitFor(() => expect(api.createEvent).toHaveBeenCalledTimes(3))
  expect(vi.mocked(api.createEvent).mock.calls[2][1]).toBe(vi.mocked(api.createEvent).mock.calls[0][1])
  // 改內容 → 換新的
  fireEvent.change(endBox(), { target: { value: '11:00' } })
  fireEvent.click(trigger())
  confirm()
  await waitFor(() => expect(api.createEvent).toHaveBeenCalledTimes(4))
  expect(vi.mocked(api.createEvent).mock.calls[3][1]).not.toBe(vi.mocked(api.createEvent).mock.calls[0][1])
})

it('成功後：清掉標題、重新載入清單、下一份內容用新的 event_id', async () => {
  vi.mocked(api.createEvent).mockResolvedValue({ created: true, event: null })
  render(<Panel locked={false} />)
  await waitFor(() => expect(api.listEvents).toHaveBeenCalledTimes(1))
  fill()
  fireEvent.click(trigger())
  confirm()
  await screen.findByText(/已新增行程/)
  await waitFor(() => expect(api.listEvents).toHaveBeenCalledTimes(2))
  expect(titleBox().value).toBe('')
  fill()
  fireEvent.click(trigger())
  confirm()
  await waitFor(() => expect(api.createEvent).toHaveBeenCalledTimes(2))
  expect(vi.mocked(api.createEvent).mock.calls[1][1]).not.toBe(vi.mocked(api.createEvent).mock.calls[0][1])
})

it('處理中停用所有輸入；連點確認只送一次', async () => {
  const d = deferred<{ created: true; event: null }>()
  vi.mocked(api.createEvent).mockReturnValue(d.promise)
  render(<Panel locked={false} />)
  fill()
  fireEvent.click(trigger())
  const ok = screen.getByRole('button', { name: '確認送出' })
  fireEvent.click(ok)
  fireEvent.click(ok)
  await waitFor(() => expect(titleBox().disabled).toBe(true))
  expect(screen.getByRole('status', { name: '新增中…' }).textContent).toContain('完成前請不要重新整理或關閉頁面')
  expect(dateBox().disabled && startBox().disabled && endBox().disabled).toBe(true)
  d.resolve({ created: true, event: null })
  await screen.findByText(/已新增行程/)
  expect(api.createEvent).toHaveBeenCalledTimes(1)
})

it('建立失敗：顯示原因、輸入保留、不自動重送', async () => {
  vi.mocked(api.createEvent).mockRejectedValue(new Error('Google 回應逾時，行程可能已建立，請先按重新載入確認'))
  render(<Panel locked={false} />)
  fill()
  fireEvent.click(trigger())
  confirm()
  expect((await screen.findByRole('alert')).textContent).toContain('可能已建立')
  expect(titleBox().value).toBe(' 和客戶開會 ')
  expect(api.createEvent).toHaveBeenCalledTimes(1)
})

it('locked 時新增鈕停用', () => {
  render(<Panel locked />)
  fill()
  expect(trigger().disabled).toBe(true)
})

it('逾時後面板被隱藏再顯示（切走分頁再回來）：同一份內容重送用同一個 event_id', async () => {
  // 為什麼重要：切走分頁不卸載面板，event_id 才不會遺失；遺失的話使用者重送會建出第二個行程
  vi.mocked(api.createEvent).mockRejectedValue(new Error('這個行程可能已建立，請先按「重新載入」確認。'))
  const { container } = render(<div id="host"><Panel locked={false} /></div>)
  const host = container.querySelector('#host') as HTMLElement
  fill()
  fireEvent.click(trigger())
  confirm()
  await screen.findByRole('alert')
  host.hidden = true
  host.hidden = false
  fireEvent.click(trigger())
  confirm()
  await waitFor(() => expect(api.createEvent).toHaveBeenCalledTimes(2))
  expect(vi.mocked(api.createEvent).mock.calls[1][1]).toBe(vi.mocked(api.createEvent).mock.calls[0][1])
  expect(api.newEventId).toHaveBeenCalledTimes(1)
})

it('文案：說明「重送不會重複」只在沒重新整理、內容沒改過時成立', () => {
  render(<Panel locked={false} />)
  const t = document.body.textContent ?? ''
  expect(t).toMatch(/沒有重新整理/)
  expect(t).toMatch(/內容也沒改過/)
})

const CREATED = { ...EV, link: 'https://www.google.com/calendar/event?eid=ABC' }

it('預設時間是台北時間「下一個整點起 1 小時」，不是已經過去的今天 09:00', () => {
  // 為什麼重要：預設的今天 09:00 可能已過，建立後不會出現在「接下來的行程」，使用者會以為沒建立而重送
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date('2026-12-16T05:20:00Z')) // 台北 13:20
  render(<Panel locked={false} />)
  expect([dateBox().value, startBox().value, endBox().value]).toEqual(['2026-12-16', '14:00', '15:00'])
})

it('建立成功直接顯示該行程（標題、時間、網址），不靠清單；網址是可選取文字', async () => {
  // 為什麼重要：清單只列「現在之後」的 10 筆，剛建的行程可能不在裡面
  vi.mocked(api.createEvent).mockResolvedValue({ created: true, event: CREATED })
  render(<Panel locked={false} />)
  fill()
  fireEvent.click(trigger())
  confirm()
  const done = (await screen.findByText(/已新增行程/)).closest('div')!
  expect(done.textContent).toContain('和客戶開會')
  expect(done.textContent).toContain('2026-12-14　09:00–10:30')
  expect((screen.getByLabelText(/行程網址（複製後/) as HTMLInputElement).value).toBe(CREATED.link)
  expect(document.querySelector('a')).toBeNull()
})

it('結果不確定：出現「確認有沒有建立」，用同一個 event_id 查；查到就當成功並顯示行程', async () => {
  vi.mocked(api.createEvent).mockRejectedValue(new Error('這個行程可能已建立，請先按「確認有沒有建立」。'))
  vi.mocked(api.getEvent).mockResolvedValue({ found: true, event: CREATED })
  render(<Panel locked={false} />)
  expect(screen.queryByRole('button', { name: '確認有沒有建立' })).toBeNull()
  fill()
  fireEvent.click(trigger())
  confirm()
  await screen.findByRole('alert')
  fireEvent.click(screen.getByRole('button', { name: '確認有沒有建立' }))
  await screen.findByText(/這個行程已經建立/)
  expect(api.getEvent).toHaveBeenCalledWith(ids[0])
  expect(screen.queryByRole('alert')).toBeNull()
  expect(screen.queryByRole('button', { name: '確認有沒有建立' })).toBeNull()
  expect(titleBox().value).toBe('')
})

it('確認結果是沒有建立：明說沒有建立；再送仍沿用同一個 event_id', async () => {
  vi.mocked(api.createEvent).mockRejectedValue(new Error('這個行程可能已建立'))
  vi.mocked(api.getEvent).mockResolvedValue({ found: false, event: null })
  render(<Panel locked={false} />)
  fill()
  fireEvent.click(trigger())
  confirm()
  await screen.findByRole('alert')
  fireEvent.click(screen.getByRole('button', { name: '確認有沒有建立' }))
  await screen.findByText(/Google 日曆上沒有這個行程/)
  expect(titleBox().value).toBe(' 和客戶開會 ')
  fireEvent.click(trigger())
  confirm()
  await waitFor(() => expect(api.createEvent).toHaveBeenCalledTimes(2))
  expect(vi.mocked(api.createEvent).mock.calls[1][1]).toBe(ids[0])
})

it('確認本身失敗：說無法確認，保留確認鈕可再按，不說成功也不說沒建立', async () => {
  vi.mocked(api.createEvent).mockRejectedValue(new Error('這個行程可能已建立'))
  vi.mocked(api.getEvent).mockRejectedValue(new Error('回應逾時，請稍後再試。'))
  render(<Panel locked={false} />)
  fill()
  fireEvent.click(trigger())
  confirm()
  await screen.findByRole('alert')
  fireEvent.click(screen.getByRole('button', { name: '確認有沒有建立' }))
  await waitFor(() => expect(screen.getAllByRole('alert').map((a) => a.textContent).join()).toContain('無法確認有沒有建立：回應逾時'))
  expect(screen.getByRole('button', { name: '確認有沒有建立' })).toBeTruthy()
  expect(document.body.textContent).not.toMatch(/已經建立|沒有建立。/)
})

it('409 行程已被刪除（event_cancelled）：顯示說明、換新的 event_id，使用者再按一次即可，不顯示確認鈕', async () => {
  // 為什麼重要：已刪除行程的 id 仍算「已存在」；沿用它永遠建不起來
  vi.mocked(api.createEvent)
    .mockRejectedValueOnce(new ApiError('這個行程代號對應的行程已被刪除，沒有建立新的行程。', 409, 'event_cancelled'))
    .mockResolvedValueOnce({ created: true, event: CREATED })
  render(<Panel locked={false} />)
  fill()
  fireEvent.click(trigger())
  confirm()
  expect((await screen.findByRole('alert')).textContent).toContain('已被刪除')
  expect(screen.queryByRole('button', { name: '確認有沒有建立' })).toBeNull()
  fireEvent.click(trigger())
  confirm()
  await screen.findByText(/已新增行程/)
  expect(vi.mocked(api.createEvent).mock.calls[1][1]).not.toBe(vi.mocked(api.createEvent).mock.calls[0][1])
})

it('確認過程中（查詢進行中）輸入與新增鈕都停用', async () => {
  vi.mocked(api.createEvent).mockRejectedValue(new Error('這個行程可能已建立'))
  const d = deferred<{ found: boolean; event: null }>()
  vi.mocked(api.getEvent).mockReturnValue(d.promise)
  render(<Panel locked={false} />)
  fill()
  fireEvent.click(trigger())
  confirm()
  await screen.findByRole('alert')
  fireEvent.click(screen.getByRole('button', { name: '確認有沒有建立' }))
  await waitFor(() => expect(titleBox().disabled).toBe(true))
  expect(trigger().disabled).toBe(true)
  d.resolve({ found: false, event: null })
  await screen.findByText(/Google 日曆上沒有這個行程/)
})

// 失敗後使用者可以改輸入；查到「已建立」時只清掉還是原本送出的標題，新打的字要留著
async function failThenEditTitle(newTitle: string | null) {
  vi.mocked(api.createEvent).mockRejectedValue(new ApiError('Google 服務暫時無法使用。', 502))
  render(<Panel locked={false} />)
  fill()
  fireEvent.click(trigger())
  confirm()
  await screen.findByRole('alert')
  if (newTitle !== null) fireEvent.change(titleBox(), { target: { value: newTitle } })
}

it('查到已建立：標題沒改 → 清掉', async () => {
  vi.mocked(api.getEvent).mockResolvedValue({ found: true, event: CREATED })
  await failThenEditTitle(null)
  fireEvent.click(screen.getByRole('button', { name: '確認有沒有建立' }))
  await screen.findByText(/這個行程已經建立/)
  expect(titleBox().value).toBe('')
})

it('查到已建立：確認前使用者已改打新標題 → 不清掉，新標題保留', async () => {
  // 為什麼重要：清掉使用者剛打的字，等於吃掉他的輸入
  vi.mocked(api.getEvent).mockResolvedValue({ found: true, event: CREATED })
  await failThenEditTitle('下一個行程')
  fireEvent.click(screen.getByRole('button', { name: '確認有沒有建立' }))
  await screen.findByText(/這個行程已經建立/)
  expect(titleBox().value).toBe('下一個行程')
})

it('查到已建立：標題只多了頭尾空白（送出的值相同）→ 仍清掉', async () => {
  vi.mocked(api.getEvent).mockResolvedValue({ found: true, event: CREATED })
  await failThenEditTitle('  和客戶開會')
  fireEvent.click(screen.getByRole('button', { name: '確認有沒有建立' }))
  await screen.findByText(/這個行程已經建立/)
  expect(titleBox().value).toBe('')
})

it('查到已建立：日期與時間欄不被重設（沿用使用者的值）', async () => {
  vi.mocked(api.getEvent).mockResolvedValue({ found: true, event: CREATED })
  await failThenEditTitle(null)
  fireEvent.change(startBox(), { target: { value: '13:00' } })
  fireEvent.change(endBox(), { target: { value: '14:00' } })
  fireEvent.click(screen.getByRole('button', { name: '確認有沒有建立' }))
  await screen.findByText(/這個行程已經建立/)
  expect([dateBox().value, startBox().value, endBox().value]).toEqual(['2026-12-14', '13:00', '14:00'])
})

it.each([
  ['400', new ApiError('Google 不接受這次送出的內容，請確認後再試。', 400)],
  ['403', new ApiError('Google 拒絕這次操作。', 403)],
  ['409 已刪除', new ApiError('這個行程代號對應的行程已被刪除。', 409, 'event_cancelled')],
  ['409 連線', new ApiError('請先連結 Google', 409)],
  ['503 送出前擋下', new ApiError('服務暫時無法使用，請稍後再試。', 503)],
])('確定沒有建立（%s）：沒有「確認有沒有建立」鈕', async (_n, err) => {
  // 為什麼重要：確定沒建立還叫人確認，會讓人以為可能已重複；且確認一定查不到
  vi.mocked(api.createEvent).mockRejectedValue(err)
  render(<Panel locked={false} />)
  fill()
  fireEvent.click(trigger())
  confirm()
  await screen.findByRole('alert')
  expect(screen.queryByRole('button', { name: '確認有沒有建立' })).toBeNull()
})

it.each([
  ['500', new ApiError('Google 服務暫時無法使用。', 500)],
  ['502', new ApiError('Google 服務暫時無法使用。', 502)],
  ['504', new ApiError('回應逾時，這次操作可能已完成，請先確認再重試。', 504)],
  ['斷線', new ApiError('連線中斷，這次操作可能已完成，請先確認再重試。', 0)],
])('結果不確定（%s）：有「確認有沒有建立」鈕', async (_n, err) => {
  vi.mocked(api.createEvent).mockRejectedValue(err)
  render(<Panel locked={false} />)
  fill()
  fireEvent.click(trigger())
  confirm()
  await screen.findByRole('alert')
  expect(screen.getByRole('button', { name: '確認有沒有建立' })).toBeTruthy()
})

it('確定沒建立的失敗之後再按新增遇到不確定：確認鈕才出現；再成功後又消失', async () => {
  vi.mocked(api.createEvent)
    .mockRejectedValueOnce(new ApiError('Google 不接受', 400))
    .mockRejectedValueOnce(new ApiError('Google 服務暫時無法使用。', 502))
    .mockResolvedValueOnce({ created: true, event: CREATED })
  render(<Panel locked={false} />)
  fill()
  for (let i = 0; i < 2; i++) {
    fireEvent.click(trigger())
    confirm()
    await waitFor(() => expect(api.createEvent).toHaveBeenCalledTimes(i + 1))
    await screen.findByRole('alert')
    if (i === 0) expect(screen.queryByRole('button', { name: '確認有沒有建立' })).toBeNull()
  }
  expect(screen.getByRole('button', { name: '確認有沒有建立' })).toBeTruthy()
  fireEvent.click(trigger())
  confirm()
  await screen.findByText(/已新增行程/)
  expect(screen.queryByRole('button', { name: '確認有沒有建立' })).toBeNull()
})

// 不確定跟著同一個 event_id 走：先不確定、再按一次得到確定失敗，行程可能早已建立，確認鈕不能消失
async function firstThenSecond(first: ApiError, second: ApiError) {
  vi.mocked(api.createEvent).mockRejectedValueOnce(first).mockRejectedValueOnce(second)
  render(<Panel locked={false} />)
  fill()
  for (let i = 0; i < 2; i++) {
    fireEvent.click(trigger())
    confirm()
    await waitFor(() => expect(api.createEvent).toHaveBeenCalledTimes(i + 1))
    await screen.findByRole('alert')
  }
}
const checkBtn = () => screen.queryByRole('button', { name: '確認有沒有建立' })

it.each([
  ['502→403', new ApiError('暫時無法使用', 502), new ApiError('Google 拒絕這次操作。', 403)],
  ['502→503', new ApiError('暫時無法使用', 502), new ApiError('服務暫時無法使用，請稍後再試。', 503)],
  ['504→連線 409', new ApiError('逾時', 504), new ApiError('請先連結 Google', 409)],
])('先不確定、再確定失敗（%s）：確認鈕仍在，按下去查得到結果，並提醒先確認上一次', async (_n, first, second) => {
  // 為什麼重要：第一次的行程可能已建立；鈕消失後改標題再送會重複建立
  await firstThenSecond(first, second)
  expect(checkBtn()).not.toBeNull()
  expect(document.body.textContent).toContain('先前那次')
  vi.mocked(api.getEvent).mockResolvedValue({ found: true, event: CREATED })
  fireEvent.click(checkBtn()!)
  await screen.findByText(/這個行程已經建立/)
  expect(api.getEvent).toHaveBeenCalledWith(ids[0])
  expect(checkBtn()).toBeNull()
})

it('先不確定、再 409 已刪除：換新代號，確認鈕消失', async () => {
  await firstThenSecond(new ApiError('暫時無法使用', 502), new ApiError('行程已被刪除。', 409, 'event_cancelled'))
  expect(checkBtn()).toBeNull()
})

it('確定失敗（400→403）：沒有確認鈕，也沒有「先前那次」提醒', async () => {
  await firstThenSecond(new ApiError('不接受', 400), new ApiError('拒絕', 403))
  expect(checkBtn()).toBeNull()
  expect(document.body.textContent).not.toContain('先前那次')
})

it('先不確定、改了內容再送得到確定失敗：換了新代號，確認鈕不再出現', async () => {
  vi.mocked(api.createEvent).mockRejectedValueOnce(new ApiError('x', 502)).mockRejectedValueOnce(new ApiError('拒絕', 403))
  render(<Panel locked={false} />)
  fill()
  fireEvent.click(trigger())
  confirm()
  await screen.findByRole('alert')
  fireEvent.change(titleBox(), { target: { value: '另一個行程' } })
  fireEvent.click(trigger())
  confirm()
  await waitFor(() => expect(api.createEvent).toHaveBeenCalledTimes(2))
  await waitFor(() => expect(screen.getByRole('alert').textContent).toContain('拒絕'))
  expect(checkBtn()).toBeNull()
})

it('確認得到「沒有建立」後：確認鈕消失', async () => {
  vi.mocked(api.getEvent).mockResolvedValue({ found: false, event: null })
  await firstThenSecond(new ApiError('x', 502), new ApiError('x', 504))
  fireEvent.click(checkBtn()!)
  await screen.findByText(/Google 日曆上沒有這個行程/)
  expect(checkBtn()).toBeNull()
})
