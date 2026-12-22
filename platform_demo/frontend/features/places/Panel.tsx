import { useId, useState } from 'react'
import { Busy, ErrorText, useTask } from '../../lib/ui'
import { PaidAction } from '../../lib/paid'
import { isHttpUrl } from '../../lib/safe'
import { searchPlaces, type Place } from './api'

// 預估金額常數：來源是 ../../../ops.yaml 的 POST /places；Panel.test.tsx 的漂移守衛會在兩邊不一致時失敗。
export const EST_USD = '0.01'
export const CAP_EST_USD = '0.032'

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

  async function onConfirm() {
    setPlaces(null)
    const r = await task.run(() => searchPlaces(k, l))
    if (r) setPlaces(r.value)
  }

  return (
    <div className="space-y-3">
      <p className="text-sm text-muted-foreground">用平台的地點搜尋找店家（最多 5 筆）。搜尋會扣點，確認後才會送出。</p>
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
        estUsd={EST_USD}
        capEstUsd={CAP_EST_USD}
        detail={<>將搜尋：{l}　{k}（送到 Google 地圖）</>}
        disabled={locked || invalid || task.busy}
        onConfirm={onConfirm}
      />
      {task.busy && <Busy label="搜尋中…" />}
      {task.error && <ErrorText>{task.error}</ErrorText>}
      {places && places.length === 0 && <p role="status" className="text-sm">沒有找到地點。請換個關鍵字或地區再試。</p>}
      {places && places.length > 0 && (
        <ul className="space-y-3">
          {places.map((p, i) => (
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
