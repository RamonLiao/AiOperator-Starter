export interface Uploaded {
  file_id: string
  name: string
  size: number
  expires_at: string
}

export interface Inspected {
  size: number
  sha256: string
}

export interface SavedFile {
  path: string
  size: number
  created_at: string
}

// 還沒保存的暫存檔：離開頁面後 file_id 就沒了，從這份清單找回來
export interface PendingFile {
  file_id: string
  name: string
  size: number
  created_at: string
  expires_at: string
}

// 後端回錯誤時丟出，.status 是 HTTP 狀態碼（404 代表檔案已被別處刪除或到期）
export class ApiError extends Error {
  status: number
  constructor(message: string, status: number) {
    super(message)
    this.status = status
  }
}

// 平台（或本機預覽）注入的 window.aiop.upload：把檔案交給外框代傳，頁面自己連不出去。
// 失敗時丟出的 Error 帶 .status 與 .code（見 describeUploadError）。
type UploadFn = (
  file: File | Blob,
  opts?: { onProgress?: (loaded: number, total: number) => void; signal?: AbortSignal },
) => Promise<Uploaded>

function uploadFn(): UploadFn | undefined {
  const aiop = (window as unknown as { aiop?: { upload?: unknown } }).aiop
  return aiop && typeof aiop.upload === 'function' ? (aiop.upload as UploadFn) : undefined
}

export function uploadSupported(): boolean {
  return uploadFn() !== undefined
}

// 1 MB = 1048576 位元組，全頁一致
export const MB = 1024 * 1024
export const MAX_UPLOAD = 50 * MB
export const NAME_MAX = 255

export async function uploadFile(
  file: File,
  onProgress: (loaded: number, total: number) => void,
  signal?: AbortSignal,
): Promise<Uploaded> {
  const upload = uploadFn()
  if (!upload) throw Object.assign(new Error('unsupported'), { status: 0, code: 'unsupported' })
  return upload(file, { onProgress, signal })
}

// 上傳失敗：依 .code 給一句中文與下一步。沒見過的代碼用通用訊息，不把代碼丟給使用者看。
const UPLOAD_ERRORS: Record<string, string> = {
  unsupported: '找不到上傳功能。請在 AI 營運官平台或本機預覽裡開啟這個頁面；如果已經在平台上，請重新整理頁面。',
  too_large: '檔案超過 50 MB，請縮小後再試。',
  empty_file: '檔案是空的，請選擇有內容的檔案。',
  aborted: '上傳被中斷了，請再試一次。',
  timeout: '上傳逾時，請檢查網路後再試一次。',
  network: '網路連線中斷，請再試一次。',
  rate_limited: '同時上傳的檔案太多，請稍後再試。',
  quota_exceeded: '尚未保存的檔案太多了。請到「尚未保存的檔案」保存或刪除舊檔，再重新上傳。',
  unauthorized: '登入已過期，請重新整理頁面後再試。',
  not_found: '這個項目目前無法上傳檔案，請稍後再試。',
  forbidden: '這個操作不被允許，請重新整理頁面後再試。',
  busy: '服務忙碌中，請稍後再試。',
  unavailable: '服務暫時無法使用，請稍後再試。',
}

export function describeUploadError(e: unknown): string {
  const code = (e as { code?: unknown } | null)?.code
  if (typeof code === 'string' && UPLOAD_ERRORS[code]) return UPLOAD_ERRORS[code]
  return '上傳失敗，請稍後再試。'
}

// 後端與平台都用 {"detail": "<中文>"} 回錯誤，有 detail 就直接顯示。
// 沒帶 detail 時（例如平台閘道自己擋下，body 格式不同）才用狀態碼的備援說明。
const STATUS_TEXT: Record<number, string> = {
  402: '點數不足，請先儲值。',
  429: '操作太頻繁，請稍後再試。',
  504: '服務回應逾時，請稍後再試。',
}

async function call<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch('/v1/vendor/file_inbox' + path, init)
  const data = await res.json().catch(() => ({}))
  if (!res.ok) {
    if (typeof data.detail === 'string') throw new ApiError(data.detail, res.status)
    throw new ApiError(STATUS_TEXT[res.status] ?? '操作失敗，請稍後再試。', res.status)
  }
  return data as T
}

const post = (body: unknown): RequestInit => ({
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify(body),
})

export function inspectFile(fileId: string): Promise<Inspected> {
  return call<Inspected>('/inspect', post({ file_id: fileId }))
}

export function keepFile(fileId: string, name: string): Promise<SavedFile> {
  return call<SavedFile>('/keep', post({ file_id: fileId, name }))
}

export async function listFiles(): Promise<SavedFile[]> {
  const data = await call<{ files: SavedFile[] }>('/files')
  return data.files
}

export async function listPending(): Promise<{ pending: PendingFile[]; truncated: boolean }> {
  return call<{ pending: PendingFile[]; truncated: boolean }>('/pending')
}

// 刪除還沒保存的檔案
export function discardPending(fileId: string): Promise<{ deleted: number }> {
  return call<{ deleted: number }>('/discard', post({ file_id: fileId }))
}

// 刪除已保存的檔案（整條路徑）
export function removeSaved(path: string): Promise<{ deleted: number }> {
  return call<{ deleted: number }>('/remove', post({ path }))
}
