/// <reference types="vite/client" />
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'

vi.mock('./api', () => ({
  getNote: vi.fn(),
  listNotes: vi.fn(),
  saveNote: vi.fn(),
  summarize: vi.fn(),
}))

import * as api from './api'
import Page from './Page'

const DAY = /^\d{4}-\d{2}-\d{2}$/

beforeEach(() => {
  vi.mocked(api.getNote).mockReset()
  vi.mocked(api.getNote).mockResolvedValue('早上的記事') // 當天已有記事，整理按鈕才能按
  vi.mocked(api.saveNote).mockReset()
  vi.mocked(api.summarize).mockReset()
})
afterEach(() => {
  cleanup()
  vi.useRealTimers()
})

const TRIGGER = '整理摘要（會扣點）'
const trigger = () => screen.getByRole('button', { name: TRIGGER }) as HTMLButtonElement
// 讀回記事之前按鈕不能按，所以先等它啟用
const run = async () => {
  await waitFor(() => expect(trigger().disabled).toBe(false))
  fireEvent.click(trigger())
}

function write(text: string) {
  fireEvent.change(screen.getByRole('textbox'), { target: { value: text } })
}

it('儲存後呼叫 saveNote 並顯示已儲存', async () => {
  vi.mocked(api.saveNote).mockResolvedValue()
  render(<Page locked={false} />)
  write('完成報價單')
  fireEvent.click(screen.getByRole('button', { name: '儲存' }))
  await screen.findByText('已儲存')
  expect(api.saveNote).toHaveBeenCalledWith(expect.stringMatching(DAY), '完成報價單')
})

it('儲存失敗時用 role="alert" 顯示原因', async () => {
  vi.mocked(api.saveNote).mockRejectedValue(new Error('這天的內容太長，無法儲存。請刪減內容後再儲存。'))
  render(<Page locked={false} />)
  write('很長的內容')
  fireEvent.click(screen.getByRole('button', { name: '儲存' }))
  const alert = await screen.findByRole('alert')
  expect(alert.textContent).toContain('太長')
})

it('整理摘要按一下就送出，頁面沒有自己的確認與金額', async () => {
  // 為什麼重要：確認框與點數由平台顯示；項目再做一次會讓使用者連按兩次，自己寫的數字也會和平台對不起來
  vi.mocked(api.summarize).mockResolvedValue('- 完成報價單')
  const { container } = render(<Page locked={false} />)
  await run()
  expect(api.summarize).toHaveBeenCalledWith(expect.stringMatching(DAY))
  expect(screen.queryByRole('button', { name: /確認|取消/ })).toBeNull()
  await screen.findByText('- 完成報價單')
  expect(container.textContent).not.toMatch(/US\$|\d\s*點/)
})

it('使用者在平台確認框取消：按鈕恢復、不顯示錯誤、上一次的摘要還在', async () => {
  // 為什麼重要：取消是使用者的選擇，顯示成失敗會讓人以為壞了；上次花點數整理的結果也不該因此消失
  vi.mocked(api.summarize).mockResolvedValueOnce('- 舊摘要').mockResolvedValueOnce(null)
  render(<Page locked={false} />)
  await run()
  await screen.findByText('- 舊摘要')
  await run()
  await waitFor(() => expect(trigger().disabled).toBe(false))
  expect(api.summarize).toHaveBeenCalledTimes(2)
  expect(screen.queryByRole('alert')).toBeNull()
  expect(screen.queryByRole('status', { name: '整理中' })).toBeNull()
  expect(screen.getByText('- 舊摘要')).toBeTruthy()
})

it('送出進行中按鈕停用，連點只送一次', async () => {
  // 為什麼重要：沒有自己的確認步驟後，停用是項目端唯一擋連點的地方
  let done!: (s: string) => void
  vi.mocked(api.summarize).mockReturnValue(new Promise<string>((r) => (done = r)))
  render(<Page locked={false} />)
  await run()
  expect(trigger().disabled).toBe(true)
  fireEvent.click(trigger())
  expect(api.summarize).toHaveBeenCalledTimes(1)
  done('- 完成')
  await screen.findByText('- 完成')
})


it('locked 時兩顆按鈕都停用', async () => {
  // 先等整理按鈕啟用：讀回前本來就停用，不等的話守不住 locked
  const { rerender } = render(<Page locked={false} />)
  write('有內容也不能儲存')
  await waitFor(() => expect(trigger().disabled).toBe(false))
  rerender(<Page locked={true} />)
  expect((screen.getByRole('button', { name: '儲存' }) as HTMLButtonElement).disabled).toBe(true)
  expect(trigger().disabled).toBe(true)
})

it('儲存進行中按鈕停用並顯示「儲存中…」，避免連點重複送出', async () => {
  let done!: () => void
  vi.mocked(api.saveNote).mockReturnValue(new Promise<void>((r) => (done = r)))
  render(<Page locked={false} />)
  write('完成報價單')
  fireEvent.click(screen.getByRole('button', { name: '儲存' }))
  const busy = (await screen.findByRole('button', { name: '儲存中…' })) as HTMLButtonElement
  expect(busy.disabled).toBe(true)
  fireEvent.click(busy)
  expect(api.saveNote).toHaveBeenCalledTimes(1)
  done()
  await screen.findByText('已儲存')
  expect((screen.getByRole('button', { name: '儲存' }) as HTMLButtonElement).disabled).toBe(false)
})


it('再次整理失敗時不留著上一次的摘要', async () => {
  vi.mocked(api.summarize).mockResolvedValueOnce('- 舊摘要').mockRejectedValueOnce(new Error('整理失敗，請稍後再試。'))
  render(<Page locked={false} />)
  for (let i = 0; i < 2; i++) {
    await run()
    if (i === 0) await screen.findByText('- 舊摘要')
  }
  await screen.findByRole('alert')
  expect(screen.queryByText('- 舊摘要')).toBeNull()
})

it('開頁讀回今天已存的記事並填入文字框', async () => {
  // 為什麼重要：只寫不讀會讓使用者以為內容沒存到，重開頁後再存一次就把舊內容蓋掉
  vi.mocked(api.getNote).mockResolvedValue('早上完成報價單')
  render(<Page locked={false} />)
  await waitFor(() => expect((screen.getByRole('textbox') as HTMLTextAreaElement).value).toBe('早上完成報價單'))
  expect(api.getNote).toHaveBeenCalledWith(expect.stringMatching(DAY))
})

it('讀回完成前使用者已輸入的字不被覆蓋', async () => {
  let done!: (t: string) => void
  vi.mocked(api.getNote).mockReturnValue(new Promise<string>((r) => (done = r)))
  render(<Page locked={false} />)
  write('我先打的字')
  done('舊內容')
  await new Promise((r) => setTimeout(r, 0))
  expect((screen.getByRole('textbox') as HTMLTextAreaElement).value).toBe('我先打的字')
})

it('讀回失敗時顯示一行提示，仍可輸入與儲存', async () => {
  vi.mocked(api.getNote).mockRejectedValue(new Error('x'))
  vi.mocked(api.saveNote).mockResolvedValue()
  render(<Page locked={false} />)
  await screen.findByText(/讀不到先前儲存的內容/)
  write('照樣能寫')
  fireEvent.click(screen.getByRole('button', { name: '儲存' }))
  await screen.findByText('已儲存')
})

it('先儲存失敗、再儲存成功：只剩「已儲存」，舊錯誤清掉', async () => {
  vi.mocked(api.saveNote).mockRejectedValueOnce(new Error('儲存服務暫時無法使用。請稍後再試。')).mockResolvedValueOnce()
  render(<Page locked={false} />)
  write('內容')
  fireEvent.click(screen.getByRole('button', { name: '儲存' }))
  await screen.findByRole('alert')
  fireEvent.click(screen.getByRole('button', { name: '儲存' }))
  await screen.findByText('已儲存')
  expect(screen.queryByRole('alert')).toBeNull()
})

it('摘要失敗的錯誤，在下一次儲存開始時清掉', async () => {
  vi.mocked(api.summarize).mockRejectedValue(new Error('摘要服務暫時無法使用，這次不會扣點。請稍後再試。'))
  vi.mocked(api.saveNote).mockResolvedValue()
  render(<Page locked={false} />)
  await run()
  await screen.findByRole('alert')
  write('內容')
  fireEvent.click(screen.getByRole('button', { name: '儲存' }))
  await screen.findByText('已儲存')
  expect(screen.queryByRole('alert')).toBeNull()
})

it('儲存失敗的錯誤，在按「整理摘要」時清掉', async () => {
  vi.mocked(api.saveNote).mockRejectedValue(new Error('儲存失敗'))
  vi.mocked(api.summarize).mockResolvedValue(null)
  render(<Page locked={false} />)
  write('內容')
  fireEvent.click(screen.getByRole('button', { name: '儲存' }))
  await screen.findByRole('alert')
  await run()
  expect(screen.queryByRole('alert')).toBeNull()
  await waitFor(() => expect(trigger().disabled).toBe(false))
})


it('locked 切換 false→true→false，未儲存的輸入保留', () => {
  const { rerender } = render(<Page locked={false} />)
  write('還沒存的內容')
  rerender(<Page locked={true} />)
  rerender(<Page locked={false} />)
  expect((screen.getByRole('textbox') as HTMLTextAreaElement).value).toBe('還沒存的內容')
})

it('整理摘要遇到 402：顯示不扣點說明，按鈕仍可再按（頁面自己處理 402，不鎖定）', async () => {
  // 為什麼重要：平台目前一律傳 locked=false，點數不足只會回 402；頁面不處理就變成一個沒說明的失敗
  vi.mocked(api.summarize).mockRejectedValue(new Error('點數不足，這次不會扣點。請先儲值後再試。'))
  render(<Page locked={false} />)
  await run()
  const alert = await screen.findByRole('alert')
  expect(alert.textContent).toContain('點數不足')
  expect((screen.getByRole('button', { name: '整理摘要（會扣點）' }) as HTMLButtonElement).disabled).toBe(false)
})

it('整理摘要逾時（504）：畫面顯示「可能已扣」', async () => {
  vi.mocked(api.summarize).mockRejectedValue(new Error('整理摘要逾時，這次可能已扣少量點數。請稍後再試。'))
  render(<Page locked={false} />)
  await run()
  const alert = await screen.findByRole('alert')
  expect(alert.textContent).toContain('可能已扣')
})

it('整理中顯示轉圈圖示，role=status 名稱為「整理中」，完成後消失', async () => {
  let done!: (s: string) => void
  vi.mocked(api.summarize).mockReturnValue(new Promise<string>((r) => (done = r)))
  render(<Page locked={false} />)
  await run()
  const status = await screen.findByRole('status', { name: '整理中' })
  expect(status.textContent).toContain('整理中…')
  expect(status.querySelector('svg.animate-spin')).not.toBeNull()
  done('- 完成')
  await screen.findByText('- 完成')
  expect(screen.queryByRole('status', { name: '整理中' })).toBeNull()
})

it.each([
  ['完成', '- 完成'],
  ['使用者取消', null],
])('整理結束（%s）後焦點回到「整理摘要（會扣點）」', async (_name, result) => {
  // 為什麼重要：按鈕在送出期間停用，焦點會掉到 body；鍵盤與讀屏使用者要從頭 Tab
  let done!: (s: string | null) => void
  vi.mocked(api.summarize).mockReturnValue(new Promise<string | null>((r) => (done = r)))
  render(<Page locked={false} />)
  await waitFor(() => expect(trigger().disabled).toBe(false))
  trigger().focus()
  await run()
  // jsdom 不會像瀏覽器一樣讓停用的按鈕失焦，用「聚焦後移除」的元素把焦點丟回 body
  const tmp = document.body.appendChild(document.createElement('button'))
  tmp.focus()
  tmp.remove()
  expect(document.activeElement).not.toBe(trigger())
  done(result)
  await waitFor(() => expect(document.activeElement).toBe(trigger()))
})

it('再次整理處理中不顯示上一次的摘要，避免被當成這次的結果', async () => {
  vi.mocked(api.summarize).mockResolvedValueOnce('- 舊摘要').mockReturnValueOnce(new Promise<string>(() => {}))
  render(<Page locked={false} />)
  await run()
  await screen.findByText('- 舊摘要')
  await run()
  await screen.findByRole('status', { name: '整理中' })
  expect(screen.queryByText('- 舊摘要')).toBeNull()
})

const NO_NOTE = '這一天還沒有儲存的記事，先儲存再整理'
const settle = () => new Promise((r) => setTimeout(r, 0))

// 為什麼重要（以下幾支）：按下整理會先跳平台的扣點確認框；明知沒有記事還讓人按，使用者確認扣點後才被告知做不了
it('當天沒有已儲存的記事：整理按鈕不能按、旁邊說明原因，只打字沒儲存也一樣', async () => {
  vi.mocked(api.getNote).mockResolvedValue('')
  render(<Page locked={false} />)
  const reason = await screen.findByText(NO_NOTE)
  write('打了還沒存')
  expect(trigger().disabled).toBe(true)
  expect(trigger().getAttribute('aria-describedby')).toBe(reason.id)
  fireEvent.click(trigger())
  expect(api.summarize).not.toHaveBeenCalled()
})

it('讀取記事中不能按，也還不下「沒有記事」的結論', () => {
  vi.mocked(api.getNote).mockReturnValue(new Promise<string>(() => {}))
  render(<Page locked={false} />)
  expect(trigger().disabled).toBe(true)
  expect(screen.queryByText(NO_NOTE)).toBeNull()
})

it('當天已有記事：可以按，有未儲存的修改也照舊可以按', async () => {
  render(<Page locked={false} />)
  await waitFor(() => expect(trigger().disabled).toBe(false))
  write('改了還沒存')
  expect(trigger().disabled).toBe(false)
  expect(screen.queryByText(NO_NOTE)).toBeNull()
})

it('讀取失敗時不知道有沒有記事：仍可按（後端會再檢查），不逼使用者覆寫舊內容', async () => {
  vi.mocked(api.getNote).mockRejectedValue(new Error('x'))
  render(<Page locked={false} />)
  await screen.findByText(/讀不到先前儲存的內容/)
  expect(trigger().disabled).toBe(false)
  expect(screen.queryByText(NO_NOTE)).toBeNull()
})

it('儲存成功後才啟用；儲存失敗維持不能按', async () => {
  vi.mocked(api.getNote).mockResolvedValue('')
  vi.mocked(api.saveNote).mockRejectedValueOnce(new Error('儲存失敗')).mockResolvedValueOnce()
  render(<Page locked={false} />)
  await screen.findByText(NO_NOTE)
  write('今天的內容')
  fireEvent.click(screen.getByRole('button', { name: '儲存' }))
  await screen.findByRole('alert')
  expect(trigger().disabled).toBe(true)
  fireEvent.click(screen.getByRole('button', { name: '儲存' }))
  await screen.findByText('已儲存')
  expect(trigger().disabled).toBe(false)
  expect(screen.queryByText(NO_NOTE)).toBeNull()
})

it('儲存比讀回早完成：較舊的「沒有記事」不可把按鈕又停用', async () => {
  let done!: (t: string) => void
  vi.mocked(api.getNote).mockReturnValue(new Promise<string>((r) => (done = r)))
  vi.mocked(api.saveNote).mockResolvedValue()
  render(<Page locked={false} />)
  write('搶先存')
  fireEvent.click(screen.getByRole('button', { name: '儲存' }))
  await screen.findByText('已儲存')
  done('')
  await settle()
  expect(trigger().disabled).toBe(false)
})

it('換日之後重新判斷：新的一天讀回前不能按，沒有記事就說明原因', async () => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date(2026, 11, 7, 12))
  let done!: (t: string) => void
  vi.mocked(api.getNote)
    .mockResolvedValueOnce('昨天的記事')
    .mockReturnValueOnce(new Promise<string>((r) => (done = r)))
  const { rerender } = render(<Page locked={false} />)
  await waitFor(() => expect(trigger().disabled).toBe(false))
  vi.setSystemTime(new Date(2026, 11, 8, 12))
  rerender(<Page locked={false} />)
  expect(trigger().disabled).toBe(true)
  done('')
  await screen.findByText(NO_NOTE)
  expect(trigger().disabled).toBe(true)
  expect(api.getNote).toHaveBeenLastCalledWith('2026-12-08')
})

it('儲存進行中不能整理：此時整理到的是舊內容，照樣扣點', async () => {
  let done!: () => void
  vi.mocked(api.saveNote).mockReturnValue(new Promise<void>((r) => (done = r)))
  render(<Page locked={false} />)
  await waitFor(() => expect(trigger().disabled).toBe(false))
  write('改過的內容')
  fireEvent.click(screen.getByRole('button', { name: '儲存' }))
  expect(trigger().disabled).toBe(true)
  fireEvent.click(trigger())
  expect(api.summarize).not.toHaveBeenCalled()
  done()
  await screen.findByText('已儲存')
  expect(trigger().disabled).toBe(false)
})

const noNoteError = () => Object.assign(new Error('這一天還沒有記事。請先在步驟一儲存內容，再整理摘要。'), { name: 'NoNote' })

it('整理回「當天沒有記事」後停用並說明原因，儲存成功才再啟用', async () => {
  // 為什麼重要：讀取失敗時按鈕是開著的；已知沒有記事還讓人按，每按一次都先被要求確認扣點
  vi.mocked(api.getNote).mockRejectedValue(new Error('x'))
  vi.mocked(api.summarize).mockRejectedValue(noNoteError())
  vi.mocked(api.saveNote).mockResolvedValue()
  render(<Page locked={false} />)
  await run()
  await screen.findByText(NO_NOTE)
  expect(trigger().disabled).toBe(true)
  write('補寫')
  fireEvent.click(screen.getByRole('button', { name: '儲存' }))
  await screen.findByText('已儲存')
  expect(trigger().disabled).toBe(false)
  expect(screen.queryByText(NO_NOTE)).toBeNull()
})

it('其他整理失敗不停用按鈕', async () => {
  vi.mocked(api.summarize).mockRejectedValue(new Error('摘要服務暫時無法使用'))
  render(<Page locked={false} />)
  await run()
  await screen.findByRole('alert')
  expect(trigger().disabled).toBe(false)
  expect(screen.queryByText(NO_NOTE)).toBeNull()
})

it('整理期間已儲存成功：較晚回來的「沒有記事」不停用按鈕', async () => {
  let fail!: (e: Error) => void
  vi.mocked(api.summarize).mockReturnValue(new Promise<string>((_r, j) => (fail = j)))
  vi.mocked(api.saveNote).mockResolvedValue()
  render(<Page locked={false} />)
  await run()
  write('整理期間存的')
  fireEvent.click(screen.getByRole('button', { name: '儲存' }))
  await screen.findByText('已儲存')
  fail(noNoteError())
  await screen.findByRole('alert')
  expect(trigger().disabled).toBe(false)
})
