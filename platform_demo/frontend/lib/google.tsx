import { ApiError, call, type RequestOpts } from '../api'
import { uncertainWrite } from './uncertain'

// 平台沒連結 Google 時回 409，detail 是給使用者看的中文，直接顯示；這裡只在後面補一句到哪裡連結。
// 不比對 detail 的文字：任何 409 都照顯示並指路，平台改文案也不會壞。
// 例外：後端自己回的 409 若不是連線問題（detail 物件帶 no_connect_hint: true），照原文顯示，不補這句。
const CONNECT_HINT = '請到平台的「我的連線」連結 Google 帳號後再試。'

export async function google<T>(path: string, init?: RequestInit, opts?: RequestOpts): Promise<T> {
  try {
    return await call<T>(path, init, opts)
  } catch (e) {
    if (e instanceof ApiError && e.status === 409 && e.detail?.no_connect_hint !== true) throw new ApiError(`${e.message}　${CONNECT_HINT}`, 409, e.reason, e.detail)
    throw e
  }
}

// 寫入外部的動作（寄信、建立表單／行程）：結果不確定時的說明換成呼叫端的 maybe；規則在 ./uncertain。
export const googleWrite = <T,>(path: string, init: RequestInit, maybe: string): Promise<T> =>
  uncertainWrite(() => google<T>(path, init), maybe)

// 網址一律以可選取的文字顯示，不做成連結：項目頁在沙箱裡，另開的分頁用不了 Google 服務。
export function SelectableUrl({ label, value }: { label: string; value: string }) {
  return (
    <label className="block text-sm text-muted-foreground">
      {label}（複製後貼到瀏覽器新分頁開啟）
      <input className="mt-1 w-full rounded-md border bg-background p-2 text-base" readOnly value={value} onFocus={(e) => e.currentTarget.select()} />
    </label>
  )
}
