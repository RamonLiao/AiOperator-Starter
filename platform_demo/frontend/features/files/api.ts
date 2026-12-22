import { ApiError, call, postJson } from '../../api'

export { ApiError }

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

// 寫入（保存、刪除）遇到後端 500／502：平台那端可能已經做完了，不能說「失敗」讓使用者直接重按
const UNSURE = '無法確定這次操作是否完成。請先重新整理清單確認，再決定要不要重試。'

async function write<T>(path: string, body: unknown): Promise<T> {
  try {
    return await call<T>(path, postJson(body))
  } catch (e) {
    if (e instanceof ApiError && (e.status === 500 || e.status === 502)) throw new ApiError(UNSURE, e.status, e.reason)
    throw e
  }
}

// 讀回檔案算大小與指紋：只讀不改，錯誤原句照顯示
export function inspectFile(fileId: string): Promise<Inspected> {
  return call<Inspected>('/files/inspect', postJson({ file_id: fileId }), { read: true })
}

export function keepFile(fileId: string, name: string): Promise<SavedFile> {
  return write<SavedFile>('/files/keep', { file_id: fileId, name })
}

// truncated：已保存超過平台單次列出的上限（1000 筆），只列出了一部分
export async function listFiles(): Promise<{ files: SavedFile[]; truncated: boolean }> {
  const r = await call<{ files: SavedFile[]; truncated?: boolean }>('/files/saved')
  return { files: r.files, truncated: r.truncated === true }
}

export function listPending(): Promise<{ pending: PendingFile[]; truncated: boolean }> {
  return call<{ pending: PendingFile[]; truncated: boolean }>('/files/pending')
}

// 刪除還沒保存的檔案
export function discardPending(fileId: string): Promise<{ deleted: number }> {
  return write<{ deleted: number }>('/files/discard', { file_id: fileId })
}

// 刪除已保存的檔案（整條路徑）
export function removeSaved(path: string): Promise<{ deleted: number }> {
  return write<{ deleted: number }>('/files/remove', { path })
}
