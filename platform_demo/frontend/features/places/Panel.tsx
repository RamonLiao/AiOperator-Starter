import { useId, useState } from 'react'
import { Busy, ErrorText, useTask } from '../../lib/ui'
import { PaidAction } from '../../lib/paid'
import { isHttpUrl } from '../../lib/safe'
import { searchPlaces, type Place } from './api'

const KEYWORD_MAX = 100
const LOCATION_MIN = 2
const LOCATION_MAX = 200
const FIELD = 'w-full rounded-md border bg-background p-2 text-base'

export default function Panel({ locked }: { locked: boolean }) {
  const kid = useId()
  const lid = useId()
  const hintId = useId()
  const [keyword, setKeyword] = useState('')
  const [location, setLocation] = useState('')
  const [places, setPlaces] = useState<Place[] | null>(null)
  const task = useTask()
  const k = keyword.trim()
  const l = location.trim()
  const invalid = !k || keyword.length > KEYWORD_MAX || l.length < LOCATION_MIN || location.length > LOCATION_MAX
  const locationHint =
    location.length > LOCATION_MAX
      ? `地區最多 ${LOCATION_MAX} 個字，請縮短後再搜尋。`
      : location !== '' && l.length < LOCATION_MIN
        ? `地區至少要 ${LOCATION_MIN} 個字，例如「台北市大安區」。`
        : ''

  // 輸入一改：舊錯誤與舊結果都不再對應這組條件，立刻收掉
  function edit(set: (v: string) => void) {
    return (v: string) => {
      set(v)
      setPlaces(null)
      task.clear()
    }
  }

  async function send() {
    const r = await task.run(() => searchPlaces(k, l))
    if (r) setPlaces(r.value)
  }

  // 送出時不清上一次的結果（在平台框按取消要回到原畫面），處理中與失敗時先不顯示
  const shown = task.busy || task.error ? null : places

  return (
    <div className="space-y-3">
      <p className="text-sm text-muted-foreground">用平台的地點搜尋找店家（最多 5 筆），地點與地區會送到 Google 地圖。搜尋會扣點。</p>
      <label htmlFor={kid} className="block text-sm">要找的地點（例如咖啡店）</label>
      <input id={kid} className={FIELD} value={keyword} disabled={task.busy} onChange={(e) => edit(setKeyword)(e.target.value)} />
      <label htmlFor={lid} className="block text-sm">地區（至少 2 個字，例如台北市大安區）</label>
      <input
        id={lid}
        className={FIELD}
        value={location}
        disabled={task.busy}
        aria-describedby={locationHint ? hintId : undefined}
        onChange={(e) => edit(setLocation)(e.target.value)}
      />
      {locationHint && <p id={hintId} className="text-sm text-destructive">{locationHint}</p>}
      <PaidAction
        label="搜尋地點（會扣點）"
        busyLabel="搜尋中…"
        disabled={locked || invalid || task.busy}
        onRun={send}
      />
      {task.busy && <Busy label="搜尋中…" />}
      {task.error && <ErrorText>{task.error}</ErrorText>}
      {shown && shown.length === 0 && <p role="status" className="text-sm">沒有找到地點。請換個關鍵字或地區再試。</p>}
      {shown && shown.length > 0 && (
        <ul className="space-y-3">
          {shown.map((p, i) => (
            <li key={i} className="space-y-1 break-words">
              <p className="font-semibold">{p.name}</p>
              {p.address && <p className="text-sm">{p.address}</p>}
              {p.rating !== null && (
                <p className="text-sm text-muted-foreground">
                  評分 {p.rating}{p.review_count !== null ? `（${p.review_count} 則評論）` : ''}
                </p>
              )}
              {isHttpUrl(p.google_maps_url) && (
                <a className="text-sm underline" href={p.google_maps_url} target="_blank" rel="noreferrer noopener">
                  在地圖開啟
                </a>
              )}
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}
