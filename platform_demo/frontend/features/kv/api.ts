import { ApiError, call } from '../../api'

export type Notice = { text: string; version: string | null; can_edit: boolean }

const putJson = (body: unknown): RequestInit => ({
  method: 'PUT',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify(body),
})

// 寫入遇到 5xx、斷線、逾時：平台可能已寫入，不能說「失敗」，要請使用者先重新載入確認。
// 後端已確定的錯誤（400、403、409、413、平台忙碌與登入過期的 503）照原訊息。
export const UNCERTAIN = '無法確定這次儲存是否完成。請按「載入目前已存的內容」確認，再決定要不要重存。'
// 前端判斷「結果不確定」靠這個 reason（後端 503 也帶同一個），不比對訊息文字
export const UNCERTAIN_REASON = 'write_uncertain'
export const isUncertain = (e: unknown) => e instanceof ApiError && e.reason === UNCERTAIN_REASON

async function write<T>(run: () => Promise<T>): Promise<T> {
  try {
    return await run()
  } catch (e) {
    if (e instanceof ApiError && (e.status === 0 || e.status === 500 || e.status === 502 || e.status === 504)) {
      throw new ApiError(UNCERTAIN, e.status, UNCERTAIN_REASON, e.detail)
    }
    throw e
  }
}

export async function getSetting(): Promise<string> {
  return (await call<{ text: string }>('/setting')).text
}

export async function saveSetting(text: string): Promise<void> {
  await write(() => call('/setting', putJson({ text })))
}

export async function deleteSetting(): Promise<void> {
  await write(() => call('/setting', { method: 'DELETE' }))
}

export const getNotice = () => call<Notice>('/notice')

// version 原樣傳回上次讀到的值；null 代表還沒有公告，後端只在沒有時建立。版本不符時丟 ApiError（reason = version_conflict）。
export const saveNotice = (text: string, version: string | null) => write(() => call<Notice>('/notice', putJson({ text, version })))
