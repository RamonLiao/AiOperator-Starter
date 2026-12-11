import { useCallback, useEffect, useId, useRef, useState } from 'react'
import { getNote, saveNote, summarize } from './api'

function today(): string {
  const d = new Date()
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
}

// 預估金額常數：來源是 ../ops.yaml 的 POST /summary（est_usd＝項目費、cap_est_usd＝平台能力的預估金額）。
// 前端讀不到 ops.yaml，所以寫成常數；Page.test.tsx 的漂移守衛會在兩邊不一致時失敗。
export const EST_USD = '0.01'
export const CAP_EST_USD = '0.0132'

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
  const [confirming, setConfirming] = useState(false)
  const [busy, setBusy] = useState(false)
  const [summary, setSummary] = useState('')
  const [summaryError, setSummaryError] = useState('')
  const [loadError, setLoadError] = useState('')
  const confirmBox = useRef<HTMLDivElement>(null)
  const cancelBtn = useRef<HTMLButtonElement>(null)
  const triggerBtn = useRef<HTMLButtonElement>(null)
  const restoreFocus = useRef(false)
  const costId = useId()

  // 開頁讀回今天已存的記事；使用者若已先開始輸入就不覆蓋。讀取失敗不擋輸入，只提示一行。
  useEffect(() => {
    let alive = true
    getNote(day)
      .then((t) => alive && t && setText((cur) => cur || t))
      .catch(() => alive && setLoadError('讀不到先前儲存的內容，仍可直接輸入。'))
    return () => {
      alive = false
    }
  }, [day])

  // 每次新操作開始都先清掉上一次的錯誤，避免舊訊息和新結果並存
  const clearErrors = useCallback(() => {
    setSaveError('')
    setSummaryError('')
  }, [])

  // 確認框開啟：窄螢幕下把整個框捲進可視範圍，焦點放到「取消」（付費確認不讓連按 Enter 直接送出）；開著時按 Esc 等同「取消」。
  // jsdom 沒有 scrollIntoView，所以用可選呼叫。框關閉時 cleanup 會移除 listener。
  useEffect(() => {
    if (!confirming) return
    confirmBox.current?.scrollIntoView?.({ block: 'nearest' })
    cancelBtn.current?.focus()
    const onKey = (e: KeyboardEvent) => {
      if (e.isComposing) return
      if (e.key === 'Escape') {
        clearErrors()
        restoreFocus.current = true
        setConfirming(false)
      }
    }
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  }, [confirming, clearErrors])

  // 觸發鈕在確認時 unmount，關框（取消／Esc）或送出整理結束後，把焦點還給重新出現的觸發鈕，
  // 避免焦點掉到 body（鍵盤與讀屏使用者要重頭 Tab）。送出時觸發鈕在 busy 期間 disabled，等 busy 結束再還。
  useEffect(() => {
    if (confirming || busy || !restoreFocus.current) return
    restoreFocus.current = false
    triggerBtn.current?.focus()
  }, [confirming, busy])


  async function onSave() {
    setSaved(false)
    clearErrors()
    setSaving(true)
    try {
      await saveNote(day, text)
      setSaved(true)
    } catch (e) {
      setSaveError(message(e))
    } finally {
      setSaving(false)
    }
  }

  async function onConfirm() {
    restoreFocus.current = true
    setConfirming(false)
    setSummary('')
    clearErrors()
    setBusy(true)
    try {
      setSummary(await summarize(day))
    } catch (e) {
      setSummaryError(message(e))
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
        {/* 確認時觸發鈕原地換成「確認送出／取消」同一列，說明放在列下方：
            平台外框把 iframe 撐成內容高度、由父頁捲動，iframe 內的 scrollIntoView 捲不動父頁，
            所以按鈕不能被擠到觸發鈕下方（360×640 會落在視窗外）。 */}
        {!confirming ? (
          <button
            ref={triggerBtn}
            className="rounded-md bg-primary px-4 py-2 text-primary-foreground disabled:opacity-50"
            disabled={locked || busy}
            onClick={() => {
              clearErrors()
              setConfirming(true)
            }}
          >
            整理摘要（會扣點）
          </button>
        ) : (
          <div ref={confirmBox} className="space-y-2">
            <div className="flex flex-nowrap items-stretch gap-2">
              <button
                className="whitespace-nowrap rounded-md border px-3 py-2 disabled:opacity-50"
                aria-describedby={costId}
                disabled={locked}
                onClick={onConfirm}
              >
                確認送出
              </button>
              <button
                ref={cancelBtn}
                aria-describedby={costId}
                className="whitespace-nowrap rounded-md border px-3 py-2"
                onClick={() => {
                  clearErrors()
                  restoreFocus.current = true
                  setConfirming(false)
                }}
              >
                取消
              </button>
            </div>
            <p id={costId} className="text-sm">
              這次整理會扣點數：項目 US${EST_USD}＋平台能力依實際用量（預估約 US${CAP_EST_USD}），確定要送出嗎？
            </p>
          </div>
        )}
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
        {summary && <pre className="whitespace-pre-wrap text-sm">{summary}</pre>}
        {summaryError && (
          <p role="alert" className="text-sm text-destructive">
            {summaryError}
          </p>
        )}
      </section>
    </div>
  )
}
