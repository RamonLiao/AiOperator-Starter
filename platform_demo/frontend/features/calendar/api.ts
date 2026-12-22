import { postJson } from '../../api'
import { google, googleWrite } from '../../lib/google'

export type CalEvent = {
  title: string
  all_day: boolean
  /** YYYY-MM-DD（台北時間）；全天行程的結束日已是「含」的最後一天 */
  date: string
  end_date: string
  /** HH:MM（台北時間）；全天行程是 null */
  start_time: string | null
  end_time: string | null
}
export type CreatedEvent = CalEvent & { link: string | null }
export type Draft = { title: string; date: string; start_time: string; end_time: string }

// 建立時結果不確定（逾時、斷線、平台的 502）：行程可能已建立；帶同一個 event_id 重送不會重複。
// 確認要用 event_id 查（getEvent）：清單只列「現在之後」的行程，剛建的不一定看得到。
const MAYBE_CREATED = '這個行程可能已建立，請先按「確認有沒有建立」；沒有重新整理頁面、內容也沒改過時，用同一份內容再送一次不會重複建立。'

export async function listEvents(): Promise<CalEvent[]> {
  return (await google<{ events: CalEvent[] }>('/events')).events
}

export const createEvent = (draft: Draft, eventId: string) =>
  googleWrite<{ created: true; event: CreatedEvent | null }>('/events', postJson({ ...draft, event_id: eventId }), MAYBE_CREATED)

// 用 event_id 查行程：found 是 false 代表 Google 上沒有（含已刪除）。
export const getEvent = (eventId: string) =>
  google<{ found: boolean; event: CreatedEvent | null }>('/event?event_id=' + encodeURIComponent(eventId))

// 每份內容一個 event_id，Google 用它去重（同一個 id 第二次建立會回 409，後端當成已建立）。Google 規定只能用 a–v 與 0–9、
// 長度 5–1024，32 位小寫十六進位剛好符合。不用 crypto.randomUUID：項目頁在沙箱 iframe 裡，不一定是 secure context，
// 那裡 randomUUID 不存在；getRandomValues 不受限。
export function newEventId(): string {
  const b = crypto.getRandomValues(new Uint8Array(16))
  return Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('')
}
