import { useId, useState } from 'react'
import { Busy, ErrorText, useTask } from '../../lib/ui'
import { PaidAction } from '../../lib/paid'
import { isHttpUrl } from '../../lib/safe'
import { searchWeb, type Hit } from './api'

// 預估金額常數：來源是 ../../../ops.yaml 的 POST /search（est_usd＝項目費、cap_est_usd＝平台能力的預估金額）。
// 前端讀不到 ops.yaml，所以寫成常數；Panel.test.tsx 的漂移守衛會在兩邊不一致時失敗。
export const EST_USD = '0.01'
export const CAP_EST_USD = '0.005'

const LIMIT = 200

export default function Panel({ locked }: { locked: boolean }) {
  const id = useId()
  const [q, setQ] = useState('')
  const [hits, setHits] = useState<Hit[] | null>(null)
  const task = useTask()
  const query = q.trim()
  const invalid = !query || q.length > LIMIT

  // 輸入一改：舊錯誤與舊結果都不再對應這個關鍵字，立刻收掉
  function onQuery(v: string) {
    setQ(v)
    setHits(null)
    task.clear()
  }

  async function onConfirm() {
    setHits(null)
    const r = await task.run(() => searchWeb(query))
    if (r) setHits(r.value)
  }

  return (
    <div className="space-y-3">
      <p className="text-sm text-muted-foreground">用平台的網頁搜尋找資料（最多 5 筆）。搜尋會扣點，確認後才會送出。</p>
      <label htmlFor={id} className="block text-sm">搜尋關鍵字</label>
      <input
        id={id}
        className="w-full rounded-md border bg-background p-2 text-base"
        value={q}
        maxLength={LIMIT + 50}
        disabled={task.busy}
        onChange={(e) => onQuery(e.target.value)}
      />
      <p className={'text-sm ' + (q.length > LIMIT ? 'text-destructive' : 'text-muted-foreground')}>
        {q.length} / {LIMIT} 字{q.length > LIMIT ? '，太長了，請縮短後再搜尋' : ''}
      </p>
      <PaidAction
        label="搜尋（會扣點）"
        busyLabel="搜尋中…"
        estUsd={EST_USD}
        capEstUsd={CAP_EST_USD}
        detail={<>將搜尋：{query}（送到 Brave 搜尋）</>}
        disabled={locked || invalid || task.busy}
        onConfirm={onConfirm}
      />
      {task.busy && <Busy label="搜尋中…" />}
      {task.error && <ErrorText>{task.error}</ErrorText>}
      {hits && hits.length === 0 && <p role="status" className="text-sm">沒有找到結果。請換個關鍵字再試。</p>}
      {hits && hits.length > 0 && (
        <ul className="space-y-3">
          {hits.map((h, i) => (
            <li key={i} className="space-y-1 break-words">
              {isHttpUrl(h.url) ? (
                <a className="font-semibold underline" href={h.url} target="_blank" rel="noreferrer noopener">
                  {h.title}
                </a>
              ) : (
                <p className="font-semibold">{h.title}</p>
              )}
              <p className="text-sm text-muted-foreground">{h.url}</p>
              <p className="text-sm">{h.snippet}</p>
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}
