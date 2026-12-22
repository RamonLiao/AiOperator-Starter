import { useEffect, useId, useRef, useState } from 'react'
import { ApiError } from '../../api'
import { SelectableUrl } from '../../lib/google'
import { Busy, ConfirmAction, ErrorText, useTask } from '../../lib/ui'
import { createEvent, getEvent, listEvents, newEventId, type CalEvent, type CreatedEvent, type Draft } from './api'
import { nextHourSlot } from './slot'

const TITLE_LIMIT = 200
const INPUT = 'w-full rounded-md border bg-background p-2 text-base'

function when(e: CalEvent): string {
  if (e.all_day) return e.end_date === e.date ? `${e.date}　全天` : `${e.date} 至 ${e.end_date}　全天`
  if (e.end_date !== e.date) return `${e.date} ${e.start_time} – ${e.end_date} ${e.end_time}`
  return `${e.date}　${e.start_time}${e.end_time ? `–${e.end_time}` : ''}`
}

// 這份內容（去頭尾空白後，也就是實際送出的值）的 event_id：內容沒變就沿用同一個，失敗或逾時後重送，Google 才能去重；
// 成功，或內容改過，才換新的。
type Pending = { draft: Draft; id: string }
// 結果不確定的失敗才需要「確認有沒有建立」：斷線、500、502、504，或沒見過的例外；
// 400、403、409（含已刪除）、平台 503（送出前擋下）都確定沒建立
const isUncertain = (e: unknown) => !(e instanceof ApiError) || [0, 500, 502, 504].includes(e.status)
const same = (a: Draft, b: Draft) => a.title === b.title && a.date === b.date && a.start_time === b.start_time && a.end_time === b.end_time

export default function Panel({ locked }: { locked: boolean }) {
  const ids = [useId(), useId(), useId(), useId()]
  const [events, setEvents] = useState<CalEvent[] | null>(null)
  const [title, setTitle] = useState('')
  // 預設是台北時間下一個整點起 1 小時；今天 09:00 可能早就過了，建立後不會出現在「接下來的行程」
  const [slot] = useState(() => nextHourSlot(new Date()))
  const [date, setDate] = useState(slot.date)
  const [start, setStart] = useState(slot.start)
  const [end, setEnd] = useState(slot.end)
  // 剛建好（或確認過已建好）的行程：直接顯示，不靠清單
  const [done, setDone] = useState<{ event: CreatedEvent | null; checked: boolean } | null>(null)
  const [notCreated, setNotCreated] = useState(false)
  const pending = useRef<Pending | null>(null)
  // 「結果不確定」跟著 event_id 走：這個 id 出現過不確定結果，之後的確定失敗不能蓋掉它（第一次的行程可能早已建立）。
  // 確認有明確結果、新增成功、行程已被刪除換新代號、或內容改變換成新 id，才歸零（id 不同就自然對不上）
  const [unsureId, setUnsureId] = useState<string | null>(null)
  const [lastUnsure, setLastUnsure] = useState(false)
  const list = useTask()
  const create = useTask()
  const check = useTask()

  // 確認框顯示的與實際送出的取自同一份
  const draft: Draft = { title: title.trim(), date, start_time: start, end_time: end }
  const badRange = !!start && !!end && end <= start
  const invalid = !draft.title || draft.title.length > TITLE_LIMIT || !date || !start || !end || badRange
  const off = locked || create.busy || check.busy
  const canCheck = !!create.error && !!pending.current && unsureId === pending.current.id

  async function onList() {
    const r = await list.run(listEvents)
    if (r) setEvents(r.value)
  }
  useEffect(() => {
    void onList()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  async function onCreate() {
    setDone(null)
    setNotCreated(false)
    if (!pending.current || !same(pending.current.draft, draft)) pending.current = { draft, id: newEventId() }
    const { id } = pending.current
    const r = await create.run(async () => {
      try {
        return await createEvent(draft, id)
      } catch (e) {
        // 這個代號對應的行程已被刪除：沿用它永遠建不起來，換新的，使用者再按一次即可
        if (e instanceof ApiError && e.reason === 'event_cancelled') {
          pending.current = null
          setUnsureId(null)
        } else if (isUncertain(e)) setUnsureId(id)
        setLastUnsure(isUncertain(e))
        throw e
      }
    })
    if (r) {
      pending.current = null
      setUnsureId(null)
      setDone({ event: r.value.event ?? null, checked: false })
      setTitle('')
      await onList()
    }
  }

  // 結果不確定時，用同一個 event_id 問 Google 有沒有這個行程
  async function onCheck() {
    const id = pending.current?.id
    const sent = pending.current?.draft.title
    if (!id) return
    setNotCreated(false)
    const r = await check.run(() => getEvent(id))
    if (!r) return
    create.clear()
    setUnsureId(null)
    if (r.value.found) {
      pending.current = null
      setDone({ event: r.value.event ?? null, checked: true })
      // 只清掉當初送出的那個標題；確認前後使用者新打的字要留著
      setTitle((cur) => (cur.trim() === sent ? '' : cur))
      await onList()
    } else {
      setNotCreated(true)
    }
  }

  return (
    <div className="space-y-3">
      <p className="text-sm text-muted-foreground">
        在你連結的 Google 帳號的主要日曆新增行程（台北時間）。不會邀請任何人，也不會寄通知。需要先到平台的「我的連線」連結 Google。送出後如果顯示「可能已建立」，請先按「確認有沒有建立」；沒有重新整理頁面、內容也沒改過時，用同一份內容再送一次不會重複建立，重新整理頁面或改了內容就會當成新的行程。
      </p>
      <label htmlFor={ids[0]} className="block text-sm">標題（最多 {TITLE_LIMIT} 字）</label>
      <input id={ids[0]} aria-label="標題" className={INPUT} value={title} disabled={off} onChange={(e) => { setTitle(e.target.value); setDone(null); setNotCreated(false) }} />
      {draft.title.length > TITLE_LIMIT && <p className="text-sm text-destructive">標題最多 {TITLE_LIMIT} 字，請縮短後再新增。</p>}
      <label htmlFor={ids[1]} className="block text-sm">日期</label>
      <input id={ids[1]} type="date" className={INPUT} value={date} disabled={off} onChange={(e) => setDate(e.target.value)} />
      <div className="flex gap-2">
        <div className="w-full">
          <label htmlFor={ids[2]} className="block text-sm">開始時間</label>
          <input id={ids[2]} type="time" className={INPUT} value={start} disabled={off} onChange={(e) => setStart(e.target.value)} />
        </div>
        <div className="w-full">
          <label htmlFor={ids[3]} className="block text-sm">結束時間</label>
          <input id={ids[3]} type="time" className={INPUT} value={end} disabled={off} onChange={(e) => setEnd(e.target.value)} />
        </div>
      </div>
      {badRange && <p className="text-sm text-destructive">結束時間要晚於開始時間（同一天內）。請修改後再新增。</p>}
      <ConfirmAction
        label="新增行程"
        busyLabel="新增中…"
        disabled={off || invalid}
        onConfirm={onCreate}
        summary={
          <div className="space-y-1">
            <p>將在你的主要日曆新增這個行程（不會邀請任何人，也不會寄通知）：</p>
            <p className="break-words">標題：{draft.title}</p>
            <p>日期：{draft.date}（台北時間）</p>
            <p>時間：{draft.start_time}–{draft.end_time}（台北時間）</p>
          </div>
        }
      />
      {create.busy && <Busy label="新增中…" warn />}
      {done && (
        <div className="space-y-1 rounded-md border p-2">
          <p role="status" className="text-sm">{done.checked ? '確認過了：這個行程已經建立。' : '已新增行程。'}</p>
          {done.event && (
            <>
              {/* 行程標題是使用者或別人取的，一律當純文字 */}
              <p className="text-sm text-muted-foreground">{when(done.event)}</p>
              <p className="break-words font-medium">{done.event.title}</p>
              {done.event.link && <SelectableUrl label="行程網址" value={done.event.link} />}
            </>
          )}
        </div>
      )}
      {create.error && <ErrorText>{create.error}</ErrorText>}
      {canCheck && !lastUnsure && <p className="text-sm">先前那次新增的結果還不確定，這個行程可能已經建立。請先按「確認有沒有建立」，確認前不要改內容重送。</p>}
      {canCheck && (
        <button className="rounded-md border px-4 py-2 disabled:opacity-50" disabled={locked || off} onClick={() => void onCheck()}>
          確認有沒有建立
        </button>
      )}
      {check.busy && <Busy label="確認中…" />}
      {check.error && <ErrorText>無法確認有沒有建立：{check.error}請稍後再按一次「確認有沒有建立」，確認前不要直接重送。</ErrorText>}
      {notCreated && (
        <p role="status" className="text-sm">
          確認過了：Google 日曆上沒有這個行程，沒有建立。可以再按一次「新增行程」（會沿用同一個行程代號，不會重複建立）。
        </p>
      )}

      <h3 className="font-semibold">接下來的行程</h3>
      <button className="rounded-md border px-4 py-2 disabled:opacity-50" disabled={locked || list.busy || create.busy} onClick={() => void onList()}>
        重新載入
      </button>
      {list.busy && <Busy label="載入中…" />}
      {list.error && <ErrorText>{list.error}</ErrorText>}
      {!list.error && events && events.length === 0 && <p className="text-sm text-muted-foreground">沒有接下來的行程。新增第一個吧。</p>}
      {events && events.length > 0 && (
        <ul className="space-y-2">
          {events.map((e, i) => (
            <li key={i} className="space-y-1 rounded-md border p-2">
              {/* 行程標題是使用者或別人取的，一律當純文字；不放外開連結（沙箱分頁用不了 Google） */}
              <p className="text-sm text-muted-foreground">{when(e)}</p>
              <p className="break-words font-medium">{e.title}</p>
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}
