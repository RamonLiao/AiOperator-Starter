import { useCallback, useEffect, useId, useRef, useState } from 'react'
import { getNote, saveNote, summarize } from './api'

function today(): string {
  const d = new Date()
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
}

const message = (e: unknown) => (e instanceof Error ? e.message : '操作失敗，請稍後再試。')

export default function Page({
  locked,
  onBalance,
}: {
  locked: boolean
  onBalance?: (balance: number) => void
}) {
  const day = today()
  const [text, setText] = useState('')
  const [saved, setSaved] = useState(false)
  const [saving, setSaving] = useState(false)
  const [saveError, setSaveError] = useState('')
  const [busy, setBusy] = useState(false)
  const [summary, setSummary] = useState('')
  const [summaryError, setSummaryError] = useState('')
  const [loadError, setLoadError] = useState('')
  // 各日期能不能整理：undefined＝還在讀、false＝確定沒有已儲存的記事
  const [hasNote, setHasNote] = useState<Record<string, boolean>>({})
  const reasonId = useId()
  const triggerBtn = useRef<HTMLButtonElement>(null)
  const restoreFocus = useRef(false)
  const saveCount = useRef(0) // 儲存成功次數：整理期間存過的話，「沒有記事」的回應已過時

  // 開頁讀回今天已存的記事；使用者若已先開始輸入就不覆蓋。讀取失敗不擋輸入，只提示一行。
  useEffect(() => {
    let alive = true
    getNote(day)
      .then((t) => {
        if (!alive) return
        // 讀回前已儲存成功的話維持可整理，不讓較舊的結果蓋掉
        setHasNote((cur) => ({ ...cur, [day]: cur[day] || !!t }))
        if (t) setText((cur) => cur || t)
      })
      .catch(() => {
        if (!alive) return
        // 讀不到＝不知道有沒有記事：不停用（否則只能覆寫舊內容才按得到），由後端檢查
        setHasNote((cur) => ({ ...cur, [day]: true }))
        setLoadError('讀不到先前儲存的內容，仍可直接輸入。')
      })
    return () => {
      alive = false
    }
  }, [day])

  // 每次新操作開始都先清掉上一次的錯誤，避免舊訊息和新結果並存
  const clearErrors = useCallback(() => {
    setSaveError('')
    setSummaryError('')
  }, [])

  // 整理按鈕在送出期間停用、焦點會掉到 body；結束後還給它，鍵盤與讀屏使用者不用重頭 Tab
  useEffect(() => {
    if (busy || !restoreFocus.current) return
    restoreFocus.current = false
    triggerBtn.current?.focus()
  }, [busy])

  async function onSave() {
    setSaved(false)
    clearErrors()
    setSaving(true)
    try {
      await saveNote(day, text)
      saveCount.current++
      setHasNote((cur) => ({ ...cur, [day]: true }))
      setSaved(true)
    } catch (e) {
      setSaveError(message(e))
    } finally {
      setSaving(false)
    }
  }

  // 扣點確認與點數由平台的確認框顯示，這裡按一下就送出
  async function onSummarize() {
    restoreFocus.current = true
    clearErrors()
    setBusy(true)
    const savedBefore = saveCount.current
    try {
      const result = await summarize(day)
      if (result !== null) setSummary(result) // null＝使用者取消扣點：保留原本的畫面
    } catch (e) {
      setSummary('')
      setSummaryError(message(e))
      if (e instanceof Error && e.name === 'NoNote' && saveCount.current === savedBefore)
        setHasNote((cur) => ({ ...cur, [day]: false }))
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="mx-auto max-w-2xl space-y-4 p-4">
      <section className="space-y-3 rounded-lg bg-muted p-4">
        <h2 className="text-lg font-semibold text-primary">步驟一　寫下今天的重點</h2>
        <p className="text-sm text-muted-foreground">日期：{day}</p>
        <textarea
          className="h-32 w-full rounded-md border p-2"
          value={text}
          onChange={(e) => setText(e.target.value)}
          placeholder="今天完成了什麼？"
        />
        <button
          className="rounded-md bg-primary px-4 py-2 text-primary-foreground disabled:opacity-50"
          disabled={locked || saving || !text.trim()}
          onClick={onSave}
        >
          {saving ? '儲存中…' : '儲存'}
        </button>
        {loadError && <p role="status" className="text-sm text-muted-foreground">{loadError}</p>}
        {saved && <p className="text-sm text-primary">已儲存</p>}
        {saveError && (
          <p role="alert" className="text-sm text-destructive">
            {saveError}
          </p>
        )}
      </section>

      <section className="space-y-3 rounded-lg bg-muted p-4">
        <h2 className="text-lg font-semibold text-primary">步驟二　整理成摘要</h2>
        {/* 送出前就知道做不了的先停用並說明原因，不要讓使用者先確認扣點 */}
        <div className="flex flex-wrap items-center gap-2">
          <button
            ref={triggerBtn}
            className="rounded-md bg-primary px-4 py-2 text-primary-foreground disabled:opacity-50"
            disabled={locked || busy || saving || !hasNote[day]}
            aria-describedby={hasNote[day] === false ? reasonId : undefined}
            onClick={onSummarize}
          >
            整理摘要（會扣點）
          </button>
          {hasNote[day] === false && (
            <p id={reasonId} className="text-sm text-muted-foreground">
              這一天還沒有儲存的記事，先儲存再整理
            </p>
          )}
        </div>
        {busy && (
          <p role="status" aria-label="整理中" className="flex items-center gap-2 text-sm text-muted-foreground">
            <svg
              className="h-4 w-4 animate-spin"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="3"
              aria-hidden="true"
              data-testid="spinner"
            >
              <circle cx="12" cy="12" r="9" opacity="0.25" />
              <path d="M21 12a9 9 0 0 0-9-9" strokeLinecap="round" />
            </svg>
            整理中…
          </p>
        )}
        {!busy && summary && <pre className="whitespace-pre-wrap text-sm">{summary}</pre>}
        {summaryError && (
          <p role="alert" className="text-sm text-destructive">
            {summaryError}
          </p>
        )}
      </section>
    </div>
  )
}
