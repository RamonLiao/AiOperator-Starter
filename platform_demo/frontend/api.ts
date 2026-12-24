// 前端呼叫後端的共用層：只呼叫 /v1/vendor/platform_demo/…，並把三種錯誤格式統一成 ApiError。
const BASE = '/v1/vendor/platform_demo'

export class ApiError extends Error {
  status: number
  reason?: string
  // 平台／後端回的 detail 是物件時整包放這裡（message 以外的欄位，例如表單已建立時的編輯網址）
  detail?: Record<string, unknown>
  constructor(message: string, status: number, reason?: string, detail?: Record<string, unknown>) {
    super(message)
    this.name = 'ApiError'
    this.status = status
    this.reason = reason
    this.detail = detail
  }
}

const GENERIC = '操作失敗，請稍後再試；持續發生請聯絡管理員。'
const TIMEOUT_READ = '回應逾時，請稍後再試。'
const TIMEOUT_WRITE = '回應逾時，這次操作可能已完成，請先確認再重試。'
const CUT_WRITE = '連線中斷，這次操作可能已完成，請先確認再重試。'
const CUT_READ = '連不上服務，請檢查網路後再試。'
// 後端回 2xx，但內容中斷或不是 JSON：寫入類不知道對方做了沒有（status 0＝沒收到可用的回應，呼叫端的「可能已完成」說明會接手）；讀取類沒有副作用
const BAD_REPLY_WRITE = '服務的回應讀不懂，這次操作可能已完成，請先確認再重試。'
const BAD_REPLY_READ = '服務的回應讀不懂，請稍後再試。'
const TOO_BIG = '送出的內容太大，無法處理。請縮小內容後再試。'

// 閘道只回 {"error": "<代碼>"} 時，代碼不能直接給使用者看
const ERROR_TEXT: Record<string, string> = {
  payload_too_large: TOO_BIG,
  value_too_large: TOO_BIG,
}

// 沒有副作用、失敗了重試無害的請求：預設只有 GET。有些讀取要用 POST 帶參數（例如讀試算表、檢查檔案），
// 呼叫端用 opts.read 明講「這是讀取」，斷線、504 與讀不懂的回應就用讀取類的說法，不誤報「可能已完成」。
export type RequestOpts = { read?: boolean }
const isRead = (init?: RequestInit, opts?: RequestOpts) => opts?.read ?? (init?.method ?? 'GET').toUpperCase() === 'GET'

// 發出請求並檢查狀態；成功回 Response（呼叫端自己決定 json() 或 blob()），失敗丟 ApiError。
// 504 一律不看 body：寫入類（非 GET 且沒標 read）的上游可能已執行，不能叫使用者直接重試。
export async function request(path: string, init?: RequestInit, opts?: RequestOpts): Promise<Response> {
  let res: Response
  try {
    res = await fetch(BASE + path, init)
  } catch {
    throw new ApiError(isRead(init, opts) ? CUT_READ : CUT_WRITE, 0)
  }
  if (res.ok) return res
  if (res.status === 504) {
    // 文案不看 body（例外：外框說結果不明）；讀 error 代碼放進 reason，讓呼叫端分辨「外框代發逾時」（frame_fetch_failed）
    const d = await res.json().catch(() => null)
    const u = d && typeof d === 'object' ? (d as { detail?: { reason?: unknown; message?: unknown } }).detail : undefined
    if (u?.reason === 'result_unknown' && typeof u.message === 'string') throw new ApiError(u.message, 504, 'result_unknown')
    const code = d && typeof d === 'object' ? (d as { error?: unknown }).error : undefined
    throw new ApiError(isRead(init, opts) ? TIMEOUT_READ : TIMEOUT_WRITE, 504, typeof code === 'string' ? code : undefined)
  }
  const data = await res.json().catch(() => null)
  const body = data && typeof data === 'object' ? (data as Record<string, unknown>) : {}
  const { detail, error } = body
  if (typeof detail === 'string' && detail) throw new ApiError(detail, res.status)
  if (detail && typeof detail === 'object') {
    const d = detail as { message?: unknown; reason?: unknown }
    const reason = typeof d.reason === 'string' ? d.reason : undefined
    if (typeof d.message === 'string' && d.message) throw new ApiError(d.message, res.status, reason, d as Record<string, unknown>)
    throw new ApiError(GENERIC, res.status, reason)
  }
  if (typeof error === 'string') throw new ApiError(ERROR_TEXT[error] ?? GENERIC, res.status, error)
  throw new ApiError(GENERIC, res.status)
}

export async function call<T>(path: string, init?: RequestInit, opts?: RequestOpts): Promise<T> {
  const res = await request(path, init, opts)
  try {
    return (await res.json()) as T
  } catch {
    // 不讓瀏覽器的英文解析錯誤（SyntaxError、中斷的 TypeError）直接出現在畫面上
    throw isRead(init, opts) ? new ApiError(BAD_REPLY_READ, 502) : new ApiError(BAD_REPLY_WRITE, 0)
  }
}

export const postJson = (body: unknown): RequestInit => ({
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify(body),
})
