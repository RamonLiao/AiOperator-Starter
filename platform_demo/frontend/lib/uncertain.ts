import { ApiError } from '../api'

// 寫入外部、沒有去重或去重有前提的動作（寄信、傳訊息、建立行程…）：逾時、斷線、外框代發逾時（504）、500、502，
// 結果都不確定（平台的 503 是送出前擋下，不在此列）。
// 共用層對 504 一律不讀內容、對斷線只說「可能已完成」，沒說到要去哪裡確認，所以換成呼叫端的說明 maybe。
// 後端已經說明過的（含「可能」）、已建立但沒做完（reason 是 partial）、後端確定還沒送出（reason 是 not_written，
// 例如寫入前的讀取失敗）、確定的錯誤（400、403、409…）都不動。
// 注意：504 不讀內容，後端若要帶 not_written，必須回 504 以外的狀態碼。
export async function uncertainWrite<T>(run: () => Promise<T>, maybe: string): Promise<T> {
  try {
    return await run()
  } catch (e) {
    if (!(e instanceof ApiError) || e.reason === 'partial' || e.reason === 'not_written') throw e
    if (e.status === 0 || e.status === 504) throw new ApiError(maybe, e.status, e.reason, e.detail)
    if ((e.status === 500 || e.status === 502) && !e.message.includes('可能')) throw new ApiError(e.message + maybe, e.status, e.reason, e.detail)
    throw e
  }
}
