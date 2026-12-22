import { useId, useState } from 'react'
import { Busy, ErrorText, useTask } from '../../lib/ui'
import { PaidAction } from '../../lib/paid'
import { fetchPage, type Page } from './api'

// 項目費常數：來源是 ../../../ops.yaml 的 POST /fetch。fetch 能力本身不收費，ops.yaml 不填 cap_est_usd，所以沒有平台能力金額。
// Panel.test.tsx 的漂移守衛會在兩邊不一致時失敗。
export const EST_USD = '0.01'

const LIMIT = 2048

export default function Panel({ locked }: { locked: boolean }) {
  const id = useId()
  const hintId = useId()
  const [url, setUrl] = useState('')
  const [page, setPage] = useState<Page | null>(null)
  const task = useTask()
  const u = url.trim()
  const invalid = !/^https?:\/\//.test(u) || u.length > LIMIT
  const showHint = u !== '' && invalid

  // 輸入一改：舊錯誤與舊結果都不再對應這個網址，立刻收掉
  function onUrl(v: string) {
    setUrl(v)
    setPage(null)
    task.clear()
  }

  async function onConfirm() {
    setPage(null)
    const r = await task.run(() => fetchPage(u))
    if (r) setPage(r.value)
  }

  return (
    <div className="space-y-3">
      <p className="text-sm text-muted-foreground">請平台連到公開網址，取回網頁文字。內網位址與非標準埠會被擋下。</p>
      <label htmlFor={id} className="block text-sm">網址（以 http:// 或 https:// 開頭）</label>
      <input
        id={id}
        className="w-full rounded-md border bg-background p-2 text-base"
        value={url}
        disabled={task.busy}
        aria-describedby={showHint ? hintId : undefined}
        onChange={(e) => onUrl(e.target.value)}
      />
      {showHint && (
        <p id={hintId} className="text-sm text-destructive">網址要以 http:// 或 https:// 開頭，且不超過 {LIMIT} 字。</p>
      )}
      <PaidAction
        label="抓取網頁（會收項目費）"
        busyLabel="抓取中…"
        estUsd={EST_USD}
        detail={<>將抓取：{u}</>}
        disabled={locked || invalid || task.busy}
        onConfirm={onConfirm}
      />
      {task.busy && <Busy label="抓取中…" />}
      {task.error && <ErrorText>{task.error}</ErrorText>}
      {page && (
        <div className="space-y-2">
          <p className="break-all text-sm">最終網址：{page.final_url}</p>
          <p className="text-sm">對方回的狀態碼：{page.status}{page.content_type ? `（${page.content_type}）` : ''}</p>
          {/* 網頁文字是第三方內容，一律當純文字顯示 */}
          <pre className="max-h-96 overflow-auto whitespace-pre-wrap break-words rounded-md border p-2 text-sm">{page.text}</pre>
        </div>
      )}
    </div>
  )
}
