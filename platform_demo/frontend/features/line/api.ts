import { ApiError, call, postJson } from '../../api'
import { uncertainWrite } from '../../lib/uncertain'

export type Bot = {
  name: string
  basic_id: string
  /** 本月則數上限；null＝沒有上限 */
  quota: number | null
  used: number
}

// 平台沒連結 LINE（「請先連結 LINE」）或授權已失效（「LINE 連線已失效，請重新連結」）時都回 409，
// detail 是給使用者看的中文，原樣顯示；這裡只在後面補一句到哪裡處理。
// 不比對 detail 的文字：任何 409 都照顯示並指路，平台改文案也不會壞。
// 例外：reason 是 account_changed（傳送前核對發現官方帳號換了）不是連線問題，不加這句，由畫面重讀帳號後請使用者核對。
const CONNECT_HINT = '請到平台的「我的連線」處理 LINE 連線後再試。'

async function line<T>(path: string, init?: RequestInit): Promise<T> {
  try {
    return await call<T>(path, init)
  } catch (e) {
    if (e instanceof ApiError && e.status === 409 && e.reason !== ACCOUNT_CHANGED) throw new ApiError(`${e.message}　${CONNECT_HINT}`, 409, e.reason, e.detail)
    throw e
  }
}

// 傳訊息的 retry key 只存在畫面記憶體：24 小時內、沒有重新整理頁面、收件人與內容沒改過、官方帳號沒換時，重按同一個按鈕 LINE 會去重；
// 重新整理、改了內容或換了帳號，就會當成新的訊息。說明不能承諾「一律不會重複」。
// LINE 的 retry key 從第一次使用起 24 小時有效，所以前提還要加「24 小時內」（畫面也會在超過 23 小時後不再沿用 key）
const MAYBE_PUSHED = '這則訊息可能已送出，請先向收件人確認；24 小時內、沒有重新整理頁面、收件人與內容沒改過、官方帳號沒換時，重按同一個按鈕不會重複傳送。'

/** 後端核對到官方帳號和畫面上確認過的不同：這次沒有傳送 */
export const ACCOUNT_CHANGED = 'account_changed'

export const getBot = () => line<Bot>('/line/bot')

// basicId＝畫面上使用者確認過的官方帳號 ID：用哪個帳號由平台在送出那一刻決定，後端會先核對，不同就不傳
export const pushText = (to: string, text: string, retryKey: string, basicId: string) =>
  uncertainWrite(() => line<{ accepted: true }>('/line/push', postJson({ to, text, retry_key: retryKey, basic_id: basicId })), MAYBE_PUSHED)

// 每則訊息一個 retry key，LINE 用它去重（同一個 key 第二次會回 409，後端當成已送出）。格式是標準 UUID v4（後端只收這個格式）。
// 不用 crypto.randomUUID：項目頁在沙箱 iframe 裡，不一定是 secure context，那裡 randomUUID 不存在；getRandomValues 不受限。
export function newRetryKey(): string {
  const b = crypto.getRandomValues(new Uint8Array(16))
  b[6] = (b[6] & 0x0f) | 0x40
  b[8] = (b[8] & 0x3f) | 0x80
  const h = Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('')
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`
}
