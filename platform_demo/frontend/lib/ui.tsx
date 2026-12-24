import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { ApiError } from '../api'

export function StepCard({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="space-y-3 rounded-lg bg-muted p-4">
      <h2 className="text-lg font-semibold text-primary">{title}</h2>
      {children}
    </section>
  )
}

export function ErrorText({ children }: { children: ReactNode }) {
  return (
    <p role="alert" className="text-sm text-destructive">
      {children}
    </p>
  )
}

// warn：寫入外部、扣點這類做完前不能離開的動作，加一句不要重新整理或關閉頁面（切到別的分頁沒關係，面板不會卸載）
export function Busy({ label, warn }: { label: string; warn?: boolean }) {
  return (
    <p role="status" aria-label={label} className="flex items-center gap-2 text-sm text-muted-foreground">
      <svg className="h-4 w-4 animate-spin" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3" aria-hidden="true">
        <circle cx="12" cy="12" r="9" opacity="0.25" />
        <path d="M21 12a9 9 0 0 0-9-9" strokeLinecap="round" />
      </svg>
      {label}
      {warn && '　完成前請不要重新整理或關閉頁面。'}
    </p>
  )
}

const messageOf = (e: unknown) => (e instanceof Error && e.message ? e.message : '操作失敗，請稍後再試。')

export type TaskResult<T> = { value: T } | null

// 一個畫面上的一件工作。run 回傳 {value}；失敗、被新的 run 取代、或元件已卸載 → 回 null，
// 且舊結果與舊錯誤都不會寫進畫面（較早的請求晚回來不能蓋掉新畫面）。
export function useTask() {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const latest = useRef(0)
  const alive = useRef(true)
  useEffect(() => {
    alive.current = true
    return () => {
      alive.current = false
    }
  }, [])

  const run = useCallback(async <T,>(fn: () => Promise<T>): Promise<TaskResult<T>> => {
    const id = ++latest.current
    setBusy(true)
    setError('')
    try {
      const value = await fn()
      if (!alive.current || id !== latest.current) return null
      setBusy(false)
      return { value }
    } catch (e) {
      if (!alive.current || id !== latest.current) return null
      setBusy(false)
      // 使用者在平台的扣點確認框按了取消（或沒按到時限）：不是錯誤，安靜回到原畫面
      if (e instanceof ApiError && e.reason === 'charge_declined') return null
      setError(messageOf(e))
      return null
    }
  }, [])

  const clear = useCallback(() => setError(''), [])
  // 使用者改了選項或輸入：進行中的 run 不再對應畫面。它晚到的結果與錯誤都丟棄，busy 與舊錯誤立刻收掉
  const cancel = useCallback(() => {
    latest.current += 1
    setBusy(false)
    setError('')
  }, [])
  return { run, busy, error, clear, cancel }
}

// 寄信、寫入外部這類動作：先顯示內容，確認後才執行。扣點的確認由平台外框負責（見 lib/paid）。
// 焦點預設在「取消」；Esc 取消；送出中按鈕停用、連點只會送一次。
export function ConfirmAction({
  label,
  busyLabel,
  summary,
  disabled,
  onConfirm,
}: {
  label: string
  busyLabel: string
  summary: ReactNode
  disabled: boolean
  onConfirm: () => void | Promise<void>
}) {
  const [confirming, setConfirming] = useState(false)
  const [busy, setBusy] = useState(false)
  const alive = useRef(true)
  const cancelBtn = useRef<HTMLButtonElement>(null)
  const triggerBtn = useRef<HTMLButtonElement>(null)
  const box = useRef<HTMLDivElement>(null)
  // 分頁切走只加 hidden、不卸載：隱藏中的確認框不回應別的分頁的 Esc，也不把焦點搶回來
  const hidden = () => (box.current ?? triggerBtn.current)?.closest('[hidden]') != null
  const restoreFocus = useRef(false)
  const summaryId = useId()

  useEffect(() => {
    alive.current = true
    return () => {
      alive.current = false
    }
  }, [])

  // 移焦點用 useLayoutEffect：與畫面更新同一刻到位（同 files/Panel；passive effect 晚一拍，讀屏與測試會讀到舊焦點）
  useLayoutEffect(() => {
    if (confirming) cancelBtn.current?.focus()
  }, [confirming])

  useEffect(() => {
    if (!confirming) return
    const onKey = (e: KeyboardEvent) => {
      if (e.isComposing) return
      if (e.key === 'Escape') {
        if (hidden()) return
        restoreFocus.current = true
        setConfirming(false)
      }
    }
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  }, [confirming])

  // 觸發鈕在確認時會換掉；關框或送出結束後把焦點還給它，鍵盤使用者不必重頭 Tab
  useLayoutEffect(() => {
    if (confirming || busy || !restoreFocus.current) return
    restoreFocus.current = false
    if (!hidden()) triggerBtn.current?.focus()
  }, [confirming, busy])

  async function confirm() {
    restoreFocus.current = true
    setConfirming(false)
    setBusy(true)
    try {
      await onConfirm()
    } finally {
      if (alive.current) setBusy(false)
    }
  }

  if (!confirming) {
    return (
      <button
        ref={triggerBtn}
        className="rounded-md bg-primary px-4 py-2 text-primary-foreground disabled:opacity-50"
        disabled={disabled || busy}
        onClick={() => setConfirming(true)}
      >
        {busy ? busyLabel : label}
      </button>
    )
  }
  return (
    <div ref={box} className="space-y-2">
      <div className="flex flex-nowrap items-stretch gap-2">
        <button
          className="whitespace-nowrap rounded-md border px-3 py-2 disabled:opacity-50"
          aria-describedby={summaryId}
          disabled={disabled}
          onClick={confirm}
        >
          確認送出
        </button>
        <button
          ref={cancelBtn}
          className="whitespace-nowrap rounded-md border px-3 py-2"
          aria-describedby={summaryId}
          onClick={() => {
            restoreFocus.current = true
            setConfirming(false)
          }}
        >
          取消
        </button>
      </div>
      <div id={summaryId} className="text-sm">
        {summary}
      </div>
    </div>
  )
}
