/// <reference types="vite/client" />
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'

vi.mock('./api', () => ({
  getNote: vi.fn(),
  listNotes: vi.fn(),
  saveNote: vi.fn(),
  summarize: vi.fn(),
}))

import opsYaml from '../ops.yaml?raw'
import * as api from './api'
import Page, { CAP_EST_USD, EST_USD } from './Page'

const DAY = /^\d{4}-\d{2}-\d{2}$/

beforeEach(() => {
  vi.mocked(api.getNote).mockReset()
  vi.mocked(api.getNote).mockResolvedValue('')
  vi.mocked(api.saveNote).mockReset()
  vi.mocked(api.summarize).mockReset()
})
afterEach(cleanup)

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

it('整理摘要先顯示確認，確認後才呼叫 summarize 並顯示結果', async () => {
  vi.mocked(api.summarize).mockResolvedValue('- 完成報價單')
  render(<Page locked={false} />)
  fireEvent.click(screen.getByRole('button', { name: '整理摘要（會扣點）' }))
  expect(screen.getByText(/會扣點數/)).toBeTruthy()
  expect(api.summarize).not.toHaveBeenCalled()
  fireEvent.click(screen.getByRole('button', { name: '確認送出' }))
  await waitFor(() => expect(screen.getByText('- 完成報價單')).toBeTruthy())
  expect(api.summarize).toHaveBeenCalledWith(expect.stringMatching(DAY))
})

it('locked 時兩顆按鈕都停用', () => {
  render(<Page locked={true} />)
  write('有內容也不能儲存')
  const save = screen.getByRole('button', { name: '儲存' }) as HTMLButtonElement
  const sum = screen.getByRole('button', { name: '整理摘要（會扣點）' }) as HTMLButtonElement
  expect(save.disabled).toBe(true)
  expect(sum.disabled).toBe(true)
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

it('確認面板開著時 locked 變成 true，「確認送出」要停用', () => {
  const { rerender } = render(<Page locked={false} />)
  fireEvent.click(screen.getByRole('button', { name: '整理摘要（會扣點）' }))
  const confirm = () => screen.getByRole('button', { name: '確認送出' }) as HTMLButtonElement
  expect(confirm().disabled).toBe(false)
  rerender(<Page locked={true} />)
  expect(confirm().disabled).toBe(true)
})

it('再次整理失敗時不留著上一次的摘要', async () => {
  vi.mocked(api.summarize).mockResolvedValueOnce('- 舊摘要').mockRejectedValueOnce(new Error('整理失敗，請稍後再試。'))
  render(<Page locked={false} />)
  for (let i = 0; i < 2; i++) {
    fireEvent.click(screen.getByRole('button', { name: '整理摘要（會扣點）' }))
    fireEvent.click(screen.getByRole('button', { name: '確認送出' }))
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
  fireEvent.click(screen.getByRole('button', { name: '整理摘要（會扣點）' }))
  fireEvent.click(screen.getByRole('button', { name: '確認送出' }))
  await screen.findByRole('alert')
  write('內容')
  fireEvent.click(screen.getByRole('button', { name: '儲存' }))
  await screen.findByText('已儲存')
  expect(screen.queryByRole('alert')).toBeNull()
})

it('儲存失敗的錯誤，在按「整理摘要」與「取消」時清掉', async () => {
  vi.mocked(api.saveNote).mockRejectedValue(new Error('儲存失敗'))
  render(<Page locked={false} />)
  write('內容')
  fireEvent.click(screen.getByRole('button', { name: '儲存' }))
  await screen.findByRole('alert')
  fireEvent.click(screen.getByRole('button', { name: '整理摘要（會扣點）' }))
  expect(screen.queryByRole('alert')).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: '儲存' }))
  await screen.findByRole('alert')
  fireEvent.click(screen.getByRole('button', { name: '取消' }))
  expect(screen.queryByRole('alert')).toBeNull()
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
  fireEvent.click(screen.getByRole('button', { name: '整理摘要（會扣點）' }))
  fireEvent.click(screen.getByRole('button', { name: '確認送出' }))
  const alert = await screen.findByRole('alert')
  expect(alert.textContent).toContain('點數不足')
  expect((screen.getByRole('button', { name: '整理摘要（會扣點）' }) as HTMLButtonElement).disabled).toBe(false)
})

it('整理摘要逾時（504）：畫面顯示「可能已扣」', async () => {
  vi.mocked(api.summarize).mockRejectedValue(new Error('整理摘要逾時，這次可能已扣少量點數。請稍後再試。'))
  render(<Page locked={false} />)
  fireEvent.click(screen.getByRole('button', { name: '整理摘要（會扣點）' }))
  fireEvent.click(screen.getByRole('button', { name: '確認送出' }))
  const alert = await screen.findByRole('alert')
  expect(alert.textContent).toContain('可能已扣')
})

const openConfirm = () => fireEvent.click(screen.getByRole('button', { name: '整理摘要（會扣點）' }))

it('確認框同時顯示項目費與平台能力預估金額', () => {
  // 為什麼重要：使用者要在按下「會扣點」前看到可能的花費，兩段金額缺一都會低估
  render(<Page locked={false} />)
  openConfirm()
  const text = screen.getByText(/這次整理會扣點數/).textContent ?? ''
  expect(text).toMatch(/項目 US\$0\.01(?!\d)/) // 'US$0.0132' 含 'US$0.01'，要用負向先行排除
  expect(text).toContain('預估約 US$0.0132')
  expect(text).not.toMatch(/最多|上限/) // cap_est_usd 是估價用，不是扣點上限
})

it('前端預估金額常數與 ops.yaml 的 /summary 一致（漂移守衛）', () => {
  // 為什麼重要：前端讀不到 ops.yaml，改價時只改一邊會讓畫面金額與實際計費不符
  const line = opsYaml.split('\n').find((l: string) => /path:\s*\/summary\b/.test(l) && !l.trim().startsWith('#')) ?? ''
  expect(line).not.toBe('')
  expect(line.match(/\best_usd:\s*([0-9.]+)/)?.[1]).toBe(EST_USD)
  expect(line.match(/\bcap_est_usd:\s*([0-9.]+)/)?.[1]).toBe(CAP_EST_USD)
})

it('確認框開著時按 Esc 等同取消：關框、不送出；關框即移除 keydown listener', () => {
  const add = vi.spyOn(document, 'addEventListener')
  const remove = vi.spyOn(document, 'removeEventListener')
  try {
    render(<Page locked={false} />)
    openConfirm()
    expect(screen.getByRole('button', { name: '確認送出' })).toBeTruthy()
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(screen.queryByRole('button', { name: '確認送出' })).toBeNull()
    expect(api.summarize).not.toHaveBeenCalled()
    const keydown = (spy: typeof add) => spy.mock.calls.filter((c) => c[0] === 'keydown')
    expect(keydown(add).length).toBeGreaterThan(0)
    expect(keydown(remove).length).toBe(keydown(add).length) // 關框即移除 listener
  } finally {
    add.mockRestore()
    remove.mockRestore()
  }
})

it('Esc 取消時清掉儲存錯誤', async () => {
  vi.mocked(api.saveNote).mockRejectedValue(new Error('儲存失敗'))
  render(<Page locked={false} />)
  write('內容')
  openConfirm()
  fireEvent.click(screen.getByRole('button', { name: '儲存' }))
  // 儲存失敗時確認框仍開著（儲存不關框），此時 Esc 應關框並清錯誤
  await screen.findByRole('alert')
  fireEvent.keyDown(document, { key: 'Escape' })
  expect(screen.queryByRole('alert')).toBeNull()
  expect(screen.queryByRole('button', { name: '確認送出' })).toBeNull()
})

it('其他按鍵不會關閉確認框', () => {
  render(<Page locked={false} />)
  openConfirm()
  fireEvent.keyDown(document, { key: 'Enter' })
  expect(screen.getByRole('button', { name: '確認送出' })).toBeTruthy()
})

it('開確認框時把整個框捲進可視範圍，焦點在「取消」', () => {
  // 為什麼重要：360×640 窄螢幕下框在螢幕外，使用者看不到按鈕就不知道要確認
  const scroll = vi.fn()
  Element.prototype.scrollIntoView = scroll
  try {
    render(<Page locked={false} />)
    openConfirm()
    expect(scroll).toHaveBeenCalledWith({ block: 'nearest' })
    const box = scroll.mock.contexts[0] as HTMLElement
    expect(box.contains(screen.getByRole('button', { name: '確認送出' }))).toBe(true)
    expect(box.contains(screen.getByRole('button', { name: '取消' }))).toBe(true)
    // 付費確認：初始焦點放最不具破壞性的按鈕，避免連按 Enter 直接送出
    expect(document.activeElement).toBe(screen.getByRole('button', { name: '取消' }))
  } finally {
    delete (Element.prototype as { scrollIntoView?: unknown }).scrollIntoView
  }
})

it('整理中顯示轉圈圖示，role=status 名稱為「整理中」，完成後消失', async () => {
  let done!: (s: string) => void
  vi.mocked(api.summarize).mockReturnValue(new Promise<string>((r) => (done = r)))
  render(<Page locked={false} />)
  openConfirm()
  fireEvent.click(screen.getByRole('button', { name: '確認送出' }))
  const status = await screen.findByRole('status', { name: '整理中' })
  expect(status.textContent).toContain('整理中…')
  expect(status.querySelector('svg.animate-spin')).not.toBeNull()
  done('- 完成')
  await screen.findByText('- 完成')
  expect(screen.queryByRole('status', { name: '整理中' })).toBeNull()
})

it('確認時觸發鈕原地換成確認列（不另開在其下方），關框後觸發鈕回來', () => {
  // 為什麼重要：平台外框由父頁捲動，確認列若長在觸發鈕下方，360×640 會掉出視窗、使用者按不到
  render(<Page locked={false} />)
  const trigger = () => screen.queryByRole('button', { name: '整理摘要（會扣點）' })
  expect(trigger()).not.toBeNull()
  openConfirm()
  expect(trigger()).toBeNull()
  const confirm = screen.getByRole('button', { name: '確認送出' })
  const cancel = screen.getByRole('button', { name: '取消' })
  expect(confirm.parentElement).toBe(cancel.parentElement) // 同一列
  expect(confirm.parentElement?.parentElement?.firstElementChild).toBe(confirm.parentElement) // 按鈕列在說明上方
  fireEvent.click(cancel)
  expect(trigger()).not.toBeNull()
  expect(screen.queryByRole('button', { name: '確認送出' })).toBeNull()
})

it('取消與 Esc 關框後，焦點回到「整理摘要（會扣點）」而不是掉到 body', () => {
  // 為什麼重要：觸發鈕在確認時 unmount，不歸還焦點，鍵盤與讀屏使用者要從頭 Tab
  render(<Page locked={false} />)
  const trigger = () => screen.getByRole('button', { name: '整理摘要（會扣點）' })
  openConfirm()
  fireEvent.click(screen.getByRole('button', { name: '取消' }))
  expect(document.activeElement).toBe(trigger())
  openConfirm()
  fireEvent.keyDown(document, { key: 'Escape' })
  expect(document.activeElement).toBe(trigger())
})

it('確認送出後，整理結束（busy 結束）才把焦點還給觸發鈕', async () => {
  let done!: (s: string) => void
  vi.mocked(api.summarize).mockReturnValue(new Promise<string>((r) => (done = r)))
  render(<Page locked={false} />)
  openConfirm()
  fireEvent.click(screen.getByRole('button', { name: '確認送出' }))
  await screen.findByRole('status', { name: '整理中' })
  expect(document.activeElement).not.toBe(screen.getByRole('button', { name: '整理摘要（會扣點）' })) // busy 中 disabled
  done('- 完成')
  await screen.findByText('- 完成')
  await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('button', { name: '整理摘要（會扣點）' })))
})

it('兩顆確認鈕都用 aria-describedby 連到金額說明，讀屏會唸出金額', () => {
  render(<Page locked={false} />)
  openConfirm()
  for (const name of ['確認送出', '取消']) {
    const id = screen.getByRole('button', { name }).getAttribute('aria-describedby')
    expect(id).toBeTruthy()
    const desc = document.getElementById(id as string)?.textContent ?? ''
    expect(desc).toMatch(/US\$0\.01(?!\d)/)
    expect(desc).toContain('US$0.0132')
  }
})
