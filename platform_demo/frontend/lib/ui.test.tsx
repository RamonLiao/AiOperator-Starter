import { afterEach, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, renderHook, screen } from '@testing-library/react'
import { ApiError } from '../api'
import { Busy, ConfirmAction, useTask } from './ui'

afterEach(cleanup)

function deferred<T>() {
  let resolve!: (v: T) => void
  let reject!: (e: unknown) => void
  const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej })
  return { promise, resolve, reject }
}

it('useTask：新的 run 開始後，舊的結果被丟棄', async () => {
  // 為什麼重要：先送的請求晚回來若蓋掉後送的結果，畫面會顯示過時資料
  const { result } = renderHook(() => useTask())
  const first = deferred<string>()
  const second = deferred<string>()
  let r1: unknown
  let r2: unknown
  act(() => { void result.current.run(() => first.promise).then((r) => { r1 = r }) })
  act(() => { void result.current.run(() => second.promise).then((r) => { r2 = r }) })
  await act(async () => { second.resolve('新') })
  await act(async () => { first.resolve('舊') })
  expect(r2).toEqual({ value: '新' })
  expect(r1).toBeNull()
  expect(result.current.busy).toBe(false)
})

it('useTask：舊 run 失敗也不能蓋掉新 run 的畫面', async () => {
  const { result } = renderHook(() => useTask())
  const first = deferred<string>()
  const second = deferred<string>()
  act(() => { void result.current.run(() => first.promise) })
  act(() => { void result.current.run(() => second.promise) })
  await act(async () => { second.resolve('新') })
  await act(async () => { first.reject(new Error('舊的錯誤')) })
  expect(result.current.error).toBe('')
})

it('useTask：busy、error、clear', async () => {
  const { result } = renderHook(() => useTask())
  const d = deferred<string>()
  act(() => { void result.current.run(() => d.promise) })
  expect(result.current.busy).toBe(true)
  await act(async () => { d.reject(new Error('讀取失敗。請稍後再試。')) })
  expect(result.current.busy).toBe(false)
  expect(result.current.error).toBe('讀取失敗。請稍後再試。')
  act(() => result.current.clear())
  expect(result.current.error).toBe('')
})

it('useTask：元件卸載後結果丟棄，回傳 null', async () => {
  const { result, unmount } = renderHook(() => useTask())
  const d = deferred<string>()
  let got: unknown = 'unset'
  act(() => { void result.current.run(() => d.promise).then((r) => { got = r }) })
  unmount()
  await act(async () => { d.resolve('晚到') })
  expect(got).toBeNull()
})

function setup(onConfirm: () => Promise<void> | void, disabled = false) {
  return render(
    <ConfirmAction label="寄出" busyLabel="寄出中…" summary={<span>收件人：王小明</span>} disabled={disabled} onConfirm={onConfirm} />,
  )
}

it('ConfirmAction：先顯示內容，焦點在取消，確認後才呼叫', async () => {
  const onConfirm = vi.fn()
  setup(onConfirm)
  fireEvent.click(screen.getByRole('button', { name: '寄出' }))
  expect(screen.getByText('收件人：王小明')).toBeTruthy()
  expect(document.activeElement).toBe(screen.getByRole('button', { name: '取消' }))
  expect(onConfirm).not.toHaveBeenCalled()
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: '確認送出' })) })
  expect(onConfirm).toHaveBeenCalledTimes(1)
})

it('ConfirmAction：Esc 等同取消，不呼叫', () => {
  const onConfirm = vi.fn()
  setup(onConfirm)
  fireEvent.click(screen.getByRole('button', { name: '寄出' }))
  fireEvent.keyDown(document, { key: 'Escape' })
  expect(screen.queryByText('收件人：王小明')).toBeNull()
  expect(onConfirm).not.toHaveBeenCalled()
})

it('ConfirmAction：送出中顯示 busyLabel 且不能重按（連點只送一次）', async () => {
  // 為什麼重要：寄信、扣點的動作重按會重複執行
  const d = deferred<void>()
  const onConfirm = vi.fn(() => d.promise)
  setup(onConfirm)
  fireEvent.click(screen.getByRole('button', { name: '寄出' }))
  const ok = screen.getByRole('button', { name: '確認送出' })
  fireEvent.click(ok)
  fireEvent.click(ok)
  expect(onConfirm).toHaveBeenCalledTimes(1)
  const busyBtn = screen.getByRole('button', { name: '寄出中…' }) as HTMLButtonElement
  expect(busyBtn.disabled).toBe(true)
  await act(async () => { d.resolve() })
  expect((screen.getByRole('button', { name: '寄出' }) as HTMLButtonElement).disabled).toBe(false)
})

it('ConfirmAction：disabled 時觸發鈕停用', () => {
  setup(vi.fn(), true)
  expect((screen.getByRole('button', { name: '寄出' }) as HTMLButtonElement).disabled).toBe(true)
})

it('Busy：warn 時加一句「完成前請不要重新整理或關閉頁面」，沒給時不加', () => {
  const { rerender } = render(<Busy label="寄出中…" />)
  expect(screen.getByRole('status').textContent).not.toContain('不要重新整理')
  rerender(<Busy label="寄出中…" warn />)
  expect(screen.getByRole('status').textContent).toContain('完成前請不要重新整理或關閉頁面')
  expect(screen.getByRole('status').getAttribute('aria-label')).toBe('寄出中…')
})

// 分頁切走只加 hidden、不卸載：隱藏中的確認框不能被別的分頁的 Esc 取消，結束後也不能搶走焦點
function Hideable({ onConfirm }: { onConfirm: () => Promise<void> }) {
  return (
    <>
      <div id="wrap">
        <ConfirmAction label="送出" busyLabel="送出中…" summary="內容" disabled={false} onConfirm={onConfirm} />
      </div>
      <input aria-label="別的分頁" />
    </>
  )
}
const wrap = () => document.getElementById('wrap') as HTMLElement

it('ConfirmAction：所在面板被隱藏時，Esc 不會取消它的確認；顯示後 Esc 才取消', () => {
  // 為什麼重要：使用者在別的分頁按 Esc，不該悄悄取消這邊還沒確認的寄信／建立
  render(<Hideable onConfirm={async () => {}} />)
  fireEvent.click(screen.getByRole('button', { name: '送出' }))
  wrap().hidden = true
  fireEvent.keyDown(document, { key: 'Escape' })
  expect(wrap().textContent).toContain('確認送出')
  wrap().hidden = false
  fireEvent.keyDown(document, { key: 'Escape' })
  expect(wrap().textContent).not.toContain('確認送出')
})

it('ConfirmAction：送出結束時面板在隱藏中，不把焦點搶回觸發鈕', async () => {
  const d = deferred<void>()
  render(<Hideable onConfirm={() => d.promise} />)
  fireEvent.click(screen.getByRole('button', { name: '送出' }))
  fireEvent.click(screen.getByRole('button', { name: '確認送出' }))
  wrap().hidden = true
  const other = screen.getByLabelText('別的分頁') as HTMLInputElement
  other.focus()
  await act(async () => { d.resolve() })
  expect(document.activeElement).toBe(other)
})

it('useTask：cancel() 讓進行中的 run 變成被取代——結果與錯誤都不寫進畫面，busy 立刻回 false', async () => {
  // 為什麼重要：使用者改了選項，前一個選項還沒回來的請求不能再改畫面（也不能讓畫面卡在載入中）
  const { result } = renderHook(() => useTask())
  const d = deferred<string>()
  let r: unknown = 'unset'
  act(() => { void result.current.run(() => d.promise).then((v) => { r = v }) })
  expect(result.current.busy).toBe(true)
  act(() => result.current.cancel())
  expect(result.current.busy).toBe(false)
  await act(async () => { d.resolve('舊的') })
  expect(r).toBeNull()
  expect(result.current.busy).toBe(false)

  const e = deferred<string>()
  let r2: unknown = 'unset'
  act(() => { void result.current.run(() => e.promise).then((v) => { r2 = v }) })
  act(() => result.current.cancel())
  await act(async () => { e.reject(new Error('舊的錯誤')) })
  expect(r2).toBeNull()
  expect(result.current.error).toBe('')
})

it('useTask：charge_declined 安靜結束——回 null、解除忙碌、不寫錯誤；其他錯誤照常顯示', async () => {
  // 為什麼重要：使用者自己在平台的框按取消，項目不可當成失敗
  const { result } = renderHook(() => useTask())
  let r: unknown = 'x'
  await act(async () => { r = await result.current.run(() => Promise.reject(new ApiError('已取消，沒有扣點', 428, 'charge_declined'))) })
  expect(r).toBeNull()
  expect(result.current.busy).toBe(false)
  expect(result.current.error).toBe('')
  await act(async () => { await result.current.run(() => Promise.reject(new ApiError('點數不足', 402, 'insufficient_points'))) })
  expect(result.current.error).toBe('點數不足')
})
