import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'

vi.mock('./api', async (orig) => ({
  ...(await orig<typeof import('./api')>()),
  getSetting: vi.fn(),
  saveSetting: vi.fn(),
  deleteSetting: vi.fn(),
  getNotice: vi.fn(),
  saveNotice: vi.fn(),
}))

import { ApiError } from '../../api'
import * as api from './api'
import Panel from './Panel'

const CONFLICT = '這份公告已被別人更新，請重新載入後再儲存。'

beforeEach(() => {
  for (const f of Object.values(api)) if (vi.isMockFunction(f)) f.mockReset()
  vi.mocked(api.getSetting).mockResolvedValue('')
})
afterEach(cleanup)

const area = (name: RegExp) => screen.getByRole('textbox', { name }) as HTMLTextAreaElement

it('管理員：看得到公告輸入框與儲存鈕，載入的內容在輸入框裡', async () => {
  vi.mocked(api.getNotice).mockResolvedValue({ text: '本週五提早下班', version: '"3"', can_edit: true })
  render(<Panel locked={false} />)
  await waitFor(() => expect(area(/可以修改公告/).value).toBe('本週五提早下班'))
  expect(screen.getByRole('button', { name: '儲存公告' })).toBeTruthy()
})

it('非管理員：沒有編輯鈕也沒有公告輸入框，並說明原因', async () => {
  // 為什麼重要：只藏按鈕不夠（後端會擋），但使用者要知道為什麼不能改，不是以為壞了
  vi.mocked(api.getNotice).mockResolvedValue({ text: '放假通知', version: '"3"', can_edit: false })
  render(<Panel locked={false} />)
  await screen.findByText('放假通知')
  expect(screen.queryByRole('button', { name: '儲存公告' })).toBeNull()
  expect(screen.queryByRole('textbox', { name: /可以修改公告/ })).toBeNull()
  expect(screen.getByText(/只有公司管理員可以修改公告/)).toBeTruthy()
})

it('沒有公告時（version 為 null）：儲存時把 null 原樣送出', async () => {
  vi.mocked(api.getNotice).mockResolvedValue({ text: '', version: null, can_edit: true })
  vi.mocked(api.saveNotice).mockResolvedValue({ text: '新公告', version: '"1"', can_edit: true })
  render(<Panel locked={false} />)
  await waitFor(() => screen.getByRole('button', { name: '儲存公告' }))
  fireEvent.change(area(/可以修改公告/), { target: { value: '新公告' } })
  fireEvent.click(screen.getByRole('button', { name: '儲存公告' }))
  await screen.findAllByText('已儲存。')
  expect(api.saveNotice).toHaveBeenCalledWith('新公告', null)
})

it('儲存成功後，下一次儲存帶新版本', async () => {
  vi.mocked(api.getNotice).mockResolvedValue({ text: 'a', version: '"1"', can_edit: true })
  vi.mocked(api.saveNotice).mockResolvedValue({ text: 'b', version: '"2"', can_edit: true })
  render(<Panel locked={false} />)
  await waitFor(() => expect(area(/可以修改公告/).value).toBe('a'))
  fireEvent.change(area(/可以修改公告/), { target: { value: 'b' } })
  fireEvent.click(screen.getByRole('button', { name: '儲存公告' }))
  await screen.findAllByText('已儲存。')
  fireEvent.change(area(/可以修改公告/), { target: { value: 'c' } })
  fireEvent.click(screen.getByRole('button', { name: '儲存公告' }))
  await waitFor(() => expect(api.saveNotice).toHaveBeenCalledTimes(2))
  expect(vi.mocked(api.saveNotice).mock.calls[1]).toEqual(['c', '"2"'])
})

it('409：輸入框內容保留，出現「載入最新內容」，載入後顯示對方的內容、輸入仍在', async () => {
  // 為什麼重要：後存的人若輸入被清掉，等於白打；若直接被最新內容覆蓋，又等於替他放棄自己的修改
  vi.mocked(api.getNotice).mockResolvedValueOnce({ text: '舊', version: '"1"', can_edit: true })
  vi.mocked(api.saveNotice).mockRejectedValue(new ApiError(CONFLICT, 409, 'version_conflict'))
  render(<Panel locked={false} />)
  await waitFor(() => expect(area(/可以修改公告/).value).toBe('舊'))
  fireEvent.change(area(/可以修改公告/), { target: { value: '我改的新內容' } })
  fireEvent.click(screen.getByRole('button', { name: '儲存公告' }))
  const alert = await screen.findByRole('alert')
  expect(alert.textContent).toContain('已被別人更新')
  expect(area(/可以修改公告/).value).toBe('我改的新內容')
  expect(screen.queryByText('別人剛存的最新內容', { exact: false })).toBeNull()

  vi.mocked(api.getNotice).mockResolvedValueOnce({ text: '別人改的', version: '"2"', can_edit: true })
  fireEvent.click(screen.getByRole('button', { name: '載入最新內容' }))
  await screen.findByText('別人改的')
  expect(area(/可以修改公告/).value).toBe('我改的新內容')
  expect(screen.queryByRole('button', { name: '載入最新內容' })).toBeNull()

  // 再存一次：帶的是剛載入的新版本
  vi.mocked(api.saveNotice).mockResolvedValueOnce({ text: '我改的新內容', version: '"3"', can_edit: true })
  fireEvent.click(screen.getByRole('button', { name: '儲存公告' }))
  await screen.findAllByText('已儲存。')
  expect(vi.mocked(api.saveNotice).mock.calls[1]).toEqual(['我改的新內容', '"2"'])
})

it('不是衝突的錯誤：role=alert 顯示原因，沒有「載入最新內容」', async () => {
  vi.mocked(api.getNotice).mockResolvedValue({ text: 'a', version: '"1"', can_edit: true })
  vi.mocked(api.saveNotice).mockRejectedValue(new ApiError('寫入逾時，這次儲存可能已完成。請先重新整理確認。', 503))
  render(<Panel locked={false} />)
  await waitFor(() => screen.getByRole('button', { name: '儲存公告' }))
  fireEvent.click(screen.getByRole('button', { name: '儲存公告' }))
  expect((await screen.findByRole('alert')).textContent).toContain('可能已完成')
  expect(screen.queryByRole('button', { name: '載入最新內容' })).toBeNull()
})

it('超過 500 字：停用儲存並顯示字數', async () => {
  vi.mocked(api.getNotice).mockResolvedValue({ text: '', version: null, can_edit: true })
  render(<Panel locked={false} />)
  await waitFor(() => screen.getByRole('button', { name: '儲存公告' }))
  fireEvent.change(area(/可以修改公告/), { target: { value: 'a'.repeat(501) } })
  expect((screen.getByRole('button', { name: '儲存公告' }) as HTMLButtonElement).disabled).toBe(true)
  expect(screen.getByText(/501 \/ 500/)).toBeTruthy()
})

it('公告讀取失敗：role=alert 並可重新載入', async () => {
  vi.mocked(api.getNotice).mockRejectedValueOnce(new Error('資料存放暫時無法使用。請稍後再試。'))
  render(<Panel locked={false} />)
  expect((await screen.findByRole('alert')).textContent).toContain('暫時無法使用')
  vi.mocked(api.getNotice).mockResolvedValueOnce({ text: '好了', version: '"1"', can_edit: false })
  fireEvent.click(screen.getByRole('button', { name: '重新載入' }))
  await screen.findByText('好了')
})

it('鎖定時：儲存公告與儲存設定都停用', async () => {
  vi.mocked(api.getNotice).mockResolvedValue({ text: 'a', version: '"1"', can_edit: true })
  render(<Panel locked={true} />)
  await waitFor(() => screen.getByRole('button', { name: '儲存公告' }))
  expect((screen.getByRole('button', { name: '儲存公告' }) as HTMLButtonElement).disabled).toBe(true)
  expect((screen.getByRole('button', { name: '儲存設定' }) as HTMLButtonElement).disabled).toBe(true)
})

it('個人設定：載入、儲存', async () => {
  vi.mocked(api.getNotice).mockResolvedValue({ text: '', version: null, can_edit: false })
  vi.mocked(api.getSetting).mockResolvedValue('深色')
  vi.mocked(api.saveSetting).mockResolvedValue()
  render(<Panel locked={false} />)
  await waitFor(() => expect(area(/想記住的設定/).value).toBe('深色'))
  fireEvent.change(area(/想記住的設定/), { target: { value: '淺色' } })
  fireEvent.click(screen.getByRole('button', { name: '儲存設定' }))
  await screen.findAllByText('已儲存。')
  expect(api.saveSetting).toHaveBeenCalledWith('淺色')
})

it('刪除個人設定要先確認，確認後才呼叫', async () => {
  vi.mocked(api.getNotice).mockResolvedValue({ text: '', version: null, can_edit: false })
  vi.mocked(api.getSetting).mockResolvedValue('深色')
  vi.mocked(api.deleteSetting).mockResolvedValue()
  render(<Panel locked={false} />)
  await waitFor(() => expect(area(/想記住的設定/).value).toBe('深色'))
  fireEvent.click(screen.getByRole('button', { name: '刪除設定' }))
  expect(api.deleteSetting).not.toHaveBeenCalled()
  fireEvent.click(screen.getByRole('button', { name: '確認送出' }))
  await waitFor(() => expect(api.deleteSetting).toHaveBeenCalledTimes(1))
  await waitFor(() => expect(area(/想記住的設定/).value).toBe(''))
})

it('個人設定儲存失敗：role=alert', async () => {
  vi.mocked(api.getNotice).mockResolvedValue({ text: '', version: null, can_edit: false })
  vi.mocked(api.saveSetting).mockRejectedValue(new Error('登入狀態已過期，請重新整理頁面後再操作一次。'))
  render(<Panel locked={false} />)
  await waitFor(() => screen.getByRole('button', { name: '儲存設定' }))
  fireEvent.click(screen.getByRole('button', { name: '儲存設定' }))
  expect((await screen.findByRole('alert')).textContent).toContain('重新整理')
})

// ---- 9b：讀取未完成／失敗、晚到的讀取、結果不確定 ----

const btnOf = (name: string | RegExp) => screen.getByRole('button', { name }) as HTMLButtonElement

it('個人設定讀取中：儲存與刪除停用；讀取成功後才可按', async () => {
  // 為什麼重要：還沒讀到就存，會用空白蓋掉已經存在的設定
  let done!: (v: string) => void
  vi.mocked(api.getSetting).mockReturnValue(new Promise((r) => (done = r)))
  vi.mocked(api.getNotice).mockResolvedValue({ text: '', version: null, can_edit: false })
  render(<Panel locked={false} />)
  expect(btnOf('儲存設定').disabled).toBe(true)
  expect(btnOf('刪除設定').disabled).toBe(true)
  done('深色')
  await waitFor(() => expect(btnOf('儲存設定').disabled).toBe(false))
  expect(btnOf('刪除設定').disabled).toBe(false)
})

it('個人設定讀取失敗：顯示原因與「重新載入設定」，儲存與刪除停用；重新載入成功後恢復', async () => {
  vi.mocked(api.getNotice).mockResolvedValue({ text: '', version: null, can_edit: false })
  vi.mocked(api.getSetting).mockRejectedValueOnce(new Error('資料存放暫時無法使用。請稍後再試。'))
  render(<Panel locked={false} />)
  expect((await screen.findByRole('alert')).textContent).toContain('暫時無法使用')
  expect(btnOf('儲存設定').disabled).toBe(true)
  expect(btnOf('刪除設定').disabled).toBe(true)
  vi.mocked(api.getSetting).mockResolvedValueOnce('深色')
  fireEvent.click(btnOf('重新載入設定'))
  await waitFor(() => expect(area(/想記住的設定/).value).toBe('深色'))
  expect(btnOf('儲存設定').disabled).toBe(false)
  expect(screen.queryByRole('alert')).toBeNull()
})

it('個人設定：晚到的讀取結果不蓋掉使用者已輸入的內容', async () => {
  let done!: (v: string) => void
  vi.mocked(api.getSetting).mockReturnValue(new Promise((r) => (done = r)))
  vi.mocked(api.getNotice).mockResolvedValue({ text: '', version: null, can_edit: false })
  render(<Panel locked={false} />)
  fireEvent.change(area(/想記住的設定/), { target: { value: '我先打的' } })
  done('伺服器上的')
  await waitFor(() => expect(btnOf('儲存設定').disabled).toBe(false))
  expect(area(/想記住的設定/).value).toBe('我先打的')
})

it('公告讀取中沒有儲存鈕；失敗時有原因與「重新載入」；晚到的讀取不蓋掉已改的內容', async () => {
  let done!: (v: { text: string; version: string | null; can_edit: boolean }) => void
  vi.mocked(api.getNotice).mockReturnValueOnce(new Promise((r) => (done = r)))
  render(<Panel locked={false} />)
  expect(screen.queryByRole('button', { name: '儲存公告' })).toBeNull()
  done({ text: '甲', version: '"1"', can_edit: true })
  await waitFor(() => expect(area(/可以修改公告/).value).toBe('甲'))
  // 載入最新內容的晚到結果：已輸入的 draft 保留
  vi.mocked(api.saveNotice).mockRejectedValue(new ApiError(CONFLICT, 409, 'version_conflict'))
  fireEvent.change(area(/可以修改公告/), { target: { value: '我改的' } })
  fireEvent.click(btnOf('儲存公告'))
  await screen.findByRole('alert')
  let late!: (v: { text: string; version: string | null; can_edit: boolean }) => void
  vi.mocked(api.getNotice).mockReturnValueOnce(new Promise((r) => (late = r)))
  fireEvent.click(btnOf('載入最新內容'))
  fireEvent.change(area(/可以修改公告/), { target: { value: '我又改的' } })
  late({ text: '別人', version: '"2"', can_edit: true })
  await screen.findByText('別人')
  expect(area(/可以修改公告/).value).toBe('我又改的')
})

it('公告「載入最新內容」進行中：儲存公告停用（版本還在換）', async () => {
  vi.mocked(api.getNotice).mockResolvedValueOnce({ text: '甲', version: '"1"', can_edit: true })
  vi.mocked(api.saveNotice).mockRejectedValue(new ApiError(CONFLICT, 409, 'version_conflict'))
  render(<Panel locked={false} />)
  await waitFor(() => expect(area(/可以修改公告/).value).toBe('甲'))
  fireEvent.click(btnOf('儲存公告'))
  await screen.findByRole('alert')
  vi.mocked(api.getNotice).mockReturnValueOnce(new Promise(() => {}))
  fireEvent.click(btnOf('載入最新內容'))
  expect(btnOf('儲存公告').disabled).toBe(true)
})

// ---- 9b 修復輪：結果不確定後可以載入目前已存的內容 ----

const UNC = () => new ApiError(api.UNCERTAIN, 503, api.UNCERTAIN_REASON)
const CHECK = '載入目前已存的內容'

it('個人設定儲存結果不確定：出現按鈕；已存內容與草稿相同 → 說已經存好了；草稿不動', async () => {
  vi.mocked(api.getNotice).mockResolvedValue({ text: '', version: null, can_edit: false })
  vi.mocked(api.getSetting).mockResolvedValueOnce('舊')
  vi.mocked(api.saveSetting).mockRejectedValue(UNC())
  render(<Panel locked={false} />)
  await waitFor(() => expect(area(/想記住的設定/).value).toBe('舊'))
  expect(screen.queryByRole('button', { name: CHECK })).toBeNull()
  fireEvent.change(area(/想記住的設定/), { target: { value: '新的' } })
  fireEvent.click(btnOf('儲存設定'))
  expect((await screen.findByRole('alert')).textContent).toContain('載入目前已存的內容')
  vi.mocked(api.getSetting).mockResolvedValueOnce('新的')
  fireEvent.click(btnOf(CHECK))
  await screen.findByText('已經存好了，不用再存。')
  expect(area(/想記住的設定/).value).toBe('新的')
})

it('個人設定不確定：已存內容與草稿不同 → 照實顯示在唯讀區，草稿不被蓋掉；沒資料也照實說', async () => {
  vi.mocked(api.getNotice).mockResolvedValue({ text: '', version: null, can_edit: false })
  vi.mocked(api.getSetting).mockResolvedValueOnce('')
  vi.mocked(api.saveSetting).mockRejectedValue(UNC())
  render(<Panel locked={false} />)
  await waitFor(() => expect(btnOf('儲存設定').disabled).toBe(false))
  fireEvent.change(area(/想記住的設定/), { target: { value: '我的草稿' } })
  fireEvent.click(btnOf('儲存設定'))
  await screen.findByRole('alert')
  vi.mocked(api.getSetting).mockResolvedValueOnce('別的內容')
  fireEvent.click(btnOf(CHECK))
  await screen.findByText('別的內容')
  expect(screen.queryByText('已經存好了，不用再存。')).toBeNull()
  expect(area(/想記住的設定/).value).toBe('我的草稿')
  vi.mocked(api.getSetting).mockResolvedValueOnce('')
  fireEvent.click(btnOf(CHECK))
  await screen.findByText('（目前沒有已存的內容）')
  expect(area(/想記住的設定/).value).toBe('我的草稿')
})

it('個人設定：載入途中儲存與刪除停用；載入失敗顯示原因可再試；成功儲存後區塊消失', async () => {
  vi.mocked(api.getNotice).mockResolvedValue({ text: '', version: null, can_edit: false })
  vi.mocked(api.getSetting).mockResolvedValueOnce('a')
  vi.mocked(api.saveSetting).mockRejectedValueOnce(UNC())
  render(<Panel locked={false} />)
  await waitFor(() => expect(btnOf('儲存設定').disabled).toBe(false))
  fireEvent.click(btnOf('儲存設定'))
  await screen.findByRole('alert')
  vi.mocked(api.getSetting).mockReturnValueOnce(new Promise(() => {}))
  fireEvent.click(btnOf(CHECK))
  expect(btnOf('儲存設定').disabled).toBe(true)
  expect(btnOf('刪除設定').disabled).toBe(true)
  cleanup()
  // 失敗可再試
  vi.mocked(api.getSetting).mockReset()
  vi.mocked(api.getSetting).mockResolvedValueOnce('a')
  vi.mocked(api.saveSetting).mockReset()
  vi.mocked(api.saveSetting).mockRejectedValueOnce(UNC()).mockResolvedValueOnce()
  render(<Panel locked={false} />)
  await waitFor(() => expect(btnOf('儲存設定').disabled).toBe(false))
  fireEvent.click(btnOf('儲存設定'))
  await screen.findByRole('alert')
  vi.mocked(api.getSetting).mockRejectedValueOnce(new Error('讀取逾時。請稍後再試。'))
  fireEvent.click(btnOf(CHECK))
  await waitFor(() => expect(screen.getAllByRole('alert').some((a) => a.textContent?.includes('讀取逾時'))).toBe(true))
  vi.mocked(api.getSetting).mockResolvedValueOnce('別的')
  fireEvent.click(btnOf(CHECK))
  await screen.findByText('別的')
  fireEvent.click(btnOf('儲存設定'))
  await screen.findAllByText('已儲存。')
  expect(screen.queryByText('別的')).toBeNull()
  expect(screen.queryByRole('button', { name: CHECK })).toBeNull()
})

it('個人設定刪除結果不確定：同樣出現按鈕', async () => {
  vi.mocked(api.getNotice).mockResolvedValue({ text: '', version: null, can_edit: false })
  vi.mocked(api.getSetting).mockResolvedValueOnce('深色')
  vi.mocked(api.deleteSetting).mockRejectedValue(UNC())
  render(<Panel locked={false} />)
  await waitFor(() => expect(area(/想記住的設定/).value).toBe('深色'))
  fireEvent.click(btnOf('刪除設定'))
  fireEvent.click(btnOf('確認送出'))
  await screen.findByRole('alert')
  expect(btnOf(CHECK)).toBeTruthy()
})

it('公告不確定：載入目前內容後，草稿不動；相同顯示「已經存好了」；再存帶最新 version', async () => {
  vi.mocked(api.getNotice).mockResolvedValueOnce({ text: '舊', version: '"1"', can_edit: true })
  vi.mocked(api.saveNotice).mockRejectedValueOnce(UNC())
  render(<Panel locked={false} />)
  await waitFor(() => expect(area(/可以修改公告/).value).toBe('舊'))
  fireEvent.change(area(/可以修改公告/), { target: { value: '新公告' } })
  fireEvent.click(btnOf('儲存公告'))
  await screen.findByRole('alert')
  vi.mocked(api.getNotice).mockResolvedValueOnce({ text: '新公告', version: '"2"', can_edit: true })
  fireEvent.click(btnOf(CHECK))
  await screen.findByText('已經存好了，不用再存。')
  expect(area(/可以修改公告/).value).toBe('新公告')
  // 不同：照實顯示
  fireEvent.change(area(/可以修改公告/), { target: { value: '再改' } })
  vi.mocked(api.saveNotice).mockRejectedValueOnce(UNC())
  fireEvent.click(btnOf('儲存公告'))
  await waitFor(() => expect(api.saveNotice).toHaveBeenCalledTimes(2))
  expect(vi.mocked(api.saveNotice).mock.calls[1]).toEqual(['再改', '"2"'])   // 用最新 version
  await screen.findByRole('alert')
  vi.mocked(api.getNotice).mockResolvedValueOnce({ text: '別人的', version: '"3"', can_edit: true })
  fireEvent.click(btnOf(CHECK))
  await screen.findByText('別人的')
  expect(area(/可以修改公告/).value).toBe('再改')
  vi.mocked(api.saveNotice).mockResolvedValueOnce({ text: '再改', version: '"4"', can_edit: true })
  fireEvent.click(btnOf('儲存公告'))
  await screen.findAllByText('已儲存。')
  expect(vi.mocked(api.saveNotice).mock.calls[2]).toEqual(['再改', '"3"'])
  expect(screen.queryByText('別人的')).toBeNull()
  expect(screen.queryByRole('button', { name: CHECK })).toBeNull()
})

it('公告：載入中儲存停用；載入失敗顯示原因可再試', async () => {
  vi.mocked(api.getNotice).mockResolvedValueOnce({ text: '舊', version: '"1"', can_edit: true })
  vi.mocked(api.saveNotice).mockRejectedValueOnce(UNC())
  render(<Panel locked={false} />)
  await waitFor(() => expect(area(/可以修改公告/).value).toBe('舊'))
  fireEvent.click(btnOf('儲存公告'))
  await screen.findByRole('alert')
  vi.mocked(api.getNotice).mockRejectedValueOnce(new Error('讀取逾時。請稍後再試。'))
  fireEvent.click(btnOf(CHECK))
  await waitFor(() => expect(screen.getAllByRole('alert').some((a) => a.textContent?.includes('讀取逾時'))).toBe(true))
  vi.mocked(api.getNotice).mockReturnValueOnce(new Promise(() => {}))
  fireEvent.click(btnOf(CHECK))
  expect(btnOf('儲存公告').disabled).toBe(true)
})

it('結果不確定靠 reason 判斷，不比對文字：同樣的文字但沒有 reason 就不出按鈕', async () => {
  vi.mocked(api.getNotice).mockResolvedValue({ text: '', version: null, can_edit: false })
  vi.mocked(api.saveSetting).mockRejectedValue(new ApiError(api.UNCERTAIN, 503))
  render(<Panel locked={false} />)
  await waitFor(() => expect(btnOf('儲存設定').disabled).toBe(false))
  fireEvent.click(btnOf('儲存設定'))
  await screen.findByRole('alert')
  expect(screen.queryByRole('button', { name: CHECK })).toBeNull()
})

// ---- 9b 修復輪 2：新一次寫入開始就清掉上一次讀回的內容 ----

it('個人設定：載入 → 再儲存 → 再次不確定，舊的已存內容不出現；重新載入才顯示新的', async () => {
  // 為什麼重要：這次寫入可能已經改了內容，舊的「目前已存：A」會被誤當現況
  vi.mocked(api.getNotice).mockResolvedValue({ text: '', version: null, can_edit: false })
  vi.mocked(api.getSetting).mockResolvedValueOnce('A')
  vi.mocked(api.saveSetting).mockRejectedValue(UNC())
  render(<Panel locked={false} />)
  await waitFor(() => expect(area(/想記住的設定/).value).toBe('A'))
  fireEvent.change(area(/想記住的設定/), { target: { value: 'B' } })
  fireEvent.click(btnOf('儲存設定'))
  await screen.findByRole('alert')
  vi.mocked(api.getSetting).mockResolvedValueOnce('A')
  fireEvent.click(btnOf(CHECK))
  await waitFor(() => expect(screen.getAllByText('A').length).toBeGreaterThan(0))
  fireEvent.click(btnOf('儲存設定'))
  await waitFor(() => expect(api.saveSetting).toHaveBeenCalledTimes(2))
  await waitFor(() => expect(screen.queryByText('目前已存的內容（你輸入的內容還在上面，再按一次儲存才會覆蓋它）：')).toBeNull())
  expect(screen.queryByText('已經存好了，不用再存。')).toBeNull()
  vi.mocked(api.getSetting).mockResolvedValueOnce('B')
  fireEvent.click(btnOf(CHECK))
  await screen.findByText('已經存好了，不用再存。')
})

it('個人設定：載入失敗的錯誤，在下一次寫入開始時清掉', async () => {
  vi.mocked(api.getNotice).mockResolvedValue({ text: '', version: null, can_edit: false })
  vi.mocked(api.getSetting).mockResolvedValueOnce('A')
  vi.mocked(api.saveSetting).mockRejectedValue(UNC())
  render(<Panel locked={false} />)
  await waitFor(() => expect(btnOf('儲存設定').disabled).toBe(false))
  fireEvent.click(btnOf('儲存設定'))
  await screen.findByRole('alert')
  vi.mocked(api.getSetting).mockRejectedValueOnce(new Error('讀取逾時。請稍後再試。'))
  fireEvent.click(btnOf(CHECK))
  await screen.findByText(/讀取逾時/)
  vi.mocked(api.saveSetting).mockReturnValueOnce(new Promise(() => {}))
  fireEvent.click(btnOf('儲存設定'))
  await waitFor(() => expect(screen.queryByText(/讀取逾時/)).toBeNull())
})

it('個人設定刪除：載入 → 再刪除 → 再次不確定，舊內容不出現', async () => {
  vi.mocked(api.getNotice).mockResolvedValue({ text: '', version: null, can_edit: false })
  vi.mocked(api.getSetting).mockResolvedValueOnce('A')
  vi.mocked(api.deleteSetting).mockRejectedValue(UNC())
  render(<Panel locked={false} />)
  await waitFor(() => expect(area(/想記住的設定/).value).toBe('A'))
  fireEvent.click(btnOf('刪除設定'))
  fireEvent.click(btnOf('確認送出'))
  await screen.findByRole('alert')
  vi.mocked(api.getSetting).mockResolvedValueOnce('A')
  fireEvent.click(btnOf(CHECK))
  await screen.findByText('已經存好了，不用再存。')
  fireEvent.click(btnOf('刪除設定'))
  fireEvent.click(btnOf('確認送出'))
  await waitFor(() => expect(api.deleteSetting).toHaveBeenCalledTimes(2))
  await waitFor(() => expect(screen.queryByText('已經存好了，不用再存。')).toBeNull())
  vi.mocked(api.getSetting).mockResolvedValueOnce('')
  fireEvent.click(btnOf(CHECK))
  await screen.findByText('（目前沒有已存的內容）')
})

it('公告：載入 → 再儲存 → 再次不確定，舊內容不出現；草稿與最新 version 保留', async () => {
  vi.mocked(api.getNotice).mockResolvedValueOnce({ text: '舊', version: '"1"', can_edit: true })
  vi.mocked(api.saveNotice).mockRejectedValue(UNC())
  render(<Panel locked={false} />)
  await waitFor(() => expect(area(/可以修改公告/).value).toBe('舊'))
  fireEvent.change(area(/可以修改公告/), { target: { value: '草稿' } })
  fireEvent.click(btnOf('儲存公告'))
  await screen.findByRole('alert')
  vi.mocked(api.getNotice).mockResolvedValueOnce({ text: '別人的', version: '"2"', can_edit: true })
  fireEvent.click(btnOf(CHECK))
  await screen.findByText('別人的')
  fireEvent.click(btnOf('儲存公告'))
  await waitFor(() => expect(api.saveNotice).toHaveBeenCalledTimes(2))
  expect(vi.mocked(api.saveNotice).mock.calls[1]).toEqual(['草稿', '"2"'])   // 最新 version 沒遺失
  await waitFor(() => expect(screen.queryByText('別人的')).toBeNull())
  expect(area(/可以修改公告/).value).toBe('草稿')
  vi.mocked(api.getNotice).mockResolvedValueOnce({ text: '草稿', version: '"3"', can_edit: true })
  fireEvent.click(btnOf(CHECK))
  await screen.findByText('已經存好了，不用再存。')
})

it('公告衝突後的「最新內容」：再次儲存開始就清掉，version 與草稿保留', async () => {
  vi.mocked(api.getNotice).mockResolvedValueOnce({ text: '舊', version: '"1"', can_edit: true })
  vi.mocked(api.saveNotice).mockRejectedValue(new ApiError(CONFLICT, 409, 'version_conflict'))
  render(<Panel locked={false} />)
  await waitFor(() => expect(area(/可以修改公告/).value).toBe('舊'))
  fireEvent.change(area(/可以修改公告/), { target: { value: '草稿' } })
  fireEvent.click(btnOf('儲存公告'))
  await screen.findByRole('alert')
  vi.mocked(api.getNotice).mockResolvedValueOnce({ text: '別人的', version: '"2"', can_edit: true })
  fireEvent.click(btnOf('載入最新內容'))
  await screen.findByText('別人的')
  fireEvent.click(btnOf('儲存公告'))
  await waitFor(() => expect(api.saveNotice).toHaveBeenCalledTimes(2))
  expect(vi.mocked(api.saveNotice).mock.calls[1]).toEqual(['草稿', '"2"'])
  await waitFor(() => expect(screen.queryByText('別人的')).toBeNull())
  expect(area(/可以修改公告/).value).toBe('草稿')
})

it('寫入還沒回來時沒有載入已存內容的入口（晚到的讀取不會被當成寫入後的現況）', async () => {
  vi.mocked(api.getNotice).mockResolvedValue({ text: '', version: null, can_edit: false })
  vi.mocked(api.getSetting).mockResolvedValueOnce('A')
  vi.mocked(api.saveSetting).mockRejectedValueOnce(UNC())
  render(<Panel locked={false} />)
  await waitFor(() => expect(btnOf('儲存設定').disabled).toBe(false))
  fireEvent.click(btnOf('儲存設定'))
  await screen.findByRole('alert')
  vi.mocked(api.saveSetting).mockReturnValueOnce(new Promise(() => {}))
  fireEvent.click(btnOf('儲存設定'))
  await waitFor(() => expect(screen.queryByRole('button', { name: CHECK })).toBeNull())
})

// ---- 超過 500 字說明原因 ----

it('個人設定超過 500 字：停用儲存並說「太長了」，輸入框用 aria-describedby 連到這句；剛好 500 字沒有', async () => {
  vi.mocked(api.getSetting).mockResolvedValue('')
  vi.mocked(api.getNotice).mockResolvedValue({ text: '', version: '"1"', can_edit: false })
  render(<Panel locked={false} />)
  await waitFor(() => expect((btnOf('儲存設定')).disabled).toBe(false))
  const box = area(/輸入想記住的設定/)
  fireEvent.change(box, { target: { value: 'x'.repeat(500) } })
  expect(box.getAttribute('aria-describedby')).toBeNull()
  fireEvent.change(box, { target: { value: 'x'.repeat(501) } })
  expect(btnOf('儲存設定').disabled).toBe(true)
  const id = box.getAttribute('aria-describedby')
  expect(id).toBeTruthy()
  expect(document.getElementById(id!)?.textContent).toMatch(/501 \/ 500 字，太長了，請縮短後再儲存/)
})

// ---- 寫入互斥、寫入中不能改字、完成後焦點 ----

function deferredVoid() {
  let resolve!: () => void
  let reject!: (e: unknown) => void
  const promise = new Promise<void>((res, rej) => { resolve = res; reject = rej })
  return { promise, resolve, reject }
}

async function settingReady(text = '深色') {
  vi.mocked(api.getNotice).mockResolvedValue({ text: '', version: null, can_edit: false })
  vi.mocked(api.getSetting).mockResolvedValue(text)
  render(<Panel locked={false} />)
  await waitFor(() => expect(area(/想記住的設定/).value).toBe(text))
}

it('個人設定儲存進行中：刪除設定停用、輸入框停用（儲存、刪除、讀取互斥）', async () => {
  // 為什麼重要：存到一半又刪除，兩個寫入哪個先到不確定，最後留下的內容與畫面對不上
  const d = deferredVoid()
  vi.mocked(api.saveSetting).mockReturnValue(d.promise)
  await settingReady()
  fireEvent.change(area(/想記住的設定/), { target: { value: '淺色' } })
  fireEvent.click(btnOf('儲存設定'))
  await waitFor(() => expect(area(/想記住的設定/).disabled).toBe(true))
  expect(btnOf('刪除設定').disabled).toBe(true)
  expect(btnOf('儲存設定').disabled).toBe(true)
  d.resolve()
  await screen.findAllByText('已儲存。')
  expect(area(/想記住的設定/).disabled).toBe(false)
  expect(btnOf('刪除設定').disabled).toBe(false)
})

it('個人設定刪除進行中：儲存停用、輸入框停用；完成後清空的是刪除當時的內容，不是之後打的字', async () => {
  const d = deferredVoid()
  vi.mocked(api.deleteSetting).mockReturnValue(d.promise)
  await settingReady()
  fireEvent.click(btnOf('刪除設定'))
  fireEvent.click(btnOf('確認送出'))
  await waitFor(() => expect(area(/想記住的設定/).disabled).toBe(true))
  expect(btnOf('儲存設定').disabled).toBe(true)
  d.resolve()
  await waitFor(() => expect(area(/想記住的設定/).value).toBe(''))
  expect(area(/想記住的設定/).disabled).toBe(false)
})

it('個人設定儲存進行中不接受新的輸入：已儲存的就是畫面上的', async () => {
  // 為什麼重要：儲存中繼續打的字若留在框裡，畫面顯示「已儲存」，實際存的是送出當時的舊內容
  const d = deferredVoid()
  vi.mocked(api.saveSetting).mockReturnValue(d.promise)
  await settingReady()
  fireEvent.change(area(/想記住的設定/), { target: { value: '淺色' } })
  fireEvent.click(btnOf('儲存設定'))
  await waitFor(() => expect(area(/想記住的設定/).disabled).toBe(true))
  expect(api.saveSetting).toHaveBeenCalledWith('淺色')
  d.resolve()
  await screen.findAllByText('已儲存。')
  expect(area(/想記住的設定/).value).toBe('淺色')
})

it('儲存完成後焦點回到「儲存設定」鈕（不掉到頁首）；失敗也一樣', async () => {
  const d = deferredVoid()
  vi.mocked(api.saveSetting).mockReturnValueOnce(d.promise).mockRejectedValueOnce(new Error('登入狀態已過期'))
  await settingReady()
  fireEvent.click(btnOf('儲存設定'))
  await waitFor(() => expect(btnOf('儲存設定').disabled).toBe(true))
  d.resolve()
  await screen.findAllByText('已儲存。')
  await waitFor(() => expect(document.activeElement).toBe(btnOf('儲存設定')))
  ;(document.activeElement as HTMLElement).blur()
  fireEvent.click(btnOf('儲存設定'))
  await screen.findByRole('alert')
  await waitFor(() => expect(document.activeElement).toBe(btnOf('儲存設定')))
})

it('公告儲存進行中：輸入框停用，完成後恢復，焦點回到「儲存公告」鈕', async () => {
  const d = deferredNotice()
  vi.mocked(api.getNotice).mockResolvedValue({ text: '甲', version: '"1"', can_edit: true })
  vi.mocked(api.saveNotice).mockReturnValue(d.promise)
  render(<Panel locked={false} />)
  await waitFor(() => expect(area(/可以修改公告/).value).toBe('甲'))
  fireEvent.change(area(/可以修改公告/), { target: { value: '乙' } })
  fireEvent.click(btnOf('儲存公告'))
  await waitFor(() => expect(area(/可以修改公告/).disabled).toBe(true))
  d.resolve({ text: '乙', version: '"2"', can_edit: true })
  await screen.findAllByText('已儲存。')
  expect(area(/可以修改公告/).disabled).toBe(false)
  expect(area(/可以修改公告/).value).toBe('乙')
  await waitFor(() => expect(document.activeElement).toBe(btnOf('儲存公告')))
})

function deferredNotice() {
  let resolve!: (v: { text: string; version: string | null; can_edit: boolean }) => void
  const promise = new Promise<{ text: string; version: string | null; can_edit: boolean }>((res) => { resolve = res })
  return { promise, resolve }
}
