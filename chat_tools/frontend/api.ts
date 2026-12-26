export interface Pending {
  call_id: string
  summary: string
}

// 平台工具要使用者確認：call_id 是哪一個呼叫，confirm_id 交給平台外框
export interface Confirm {
  call_id: string
  confirm_id: string
  lost?: boolean // 上一次續查沒收到回應：後端據此把非最終結果當「結果不明」
}

export interface ChatReply {
  history: unknown[]
  reply: string
  pending: Pending[]
  confirm?: Confirm | null
  notes?: string[] // 平台工具做了沒有，一個一行，後端由程式寫
}

export class ApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message)
  }
}

export interface Photo {
  file_id: string
  name: string
}

export type ConfirmStatus = 'approved' | 'declined' | 'expired' | 'busy'

// 平台（或本機預覽）注入的 window.aiop
interface Aiop {
  confirmTool?: (confirmId: string) => Promise<{ status: ConfirmStatus }>
  upload?: (file: File) => Promise<{ file_id: string; name: string }>
}
const aiop = (): Aiop => (window as unknown as { aiop?: Aiop }).aiop ?? {}

const BUSY_RETRY_MS = 1000
const BUSY_TRIES = 30

// 請平台外框跳確認框。同時只能開一個框（扣點確認也算），忙碌時稍後再叫
export async function confirmTool(confirmId: string): Promise<ConfirmStatus> {
  for (let i = 0; i < BUSY_TRIES; i++) {
    const call = aiop().confirmTool
    if (!call) break
    const { status } = await call(confirmId)
    if (status !== 'busy') return status
    await new Promise((r) => setTimeout(r, BUSY_RETRY_MS))
  }
  throw new Error('目前無法開啟確認框。請稍後按「繼續」，或重新整理平台頁面。')
}

// 照片先交給平台暫存，後端只收 file_id
export async function uploadPhoto(file: File): Promise<Photo> {
  const upload = aiop().upload
  if (!upload) throw new Error('找不到上傳功能，請在 AI 營運官平台或本機預覽裡開啟。')
  try {
    const { file_id, name } = await upload(file)
    return { file_id, name }
  } catch {
    throw new Error('照片上傳失敗，請稍後再試。')
  }
}

// 工具頁到後端的請求 body 上限 256KB，超過是 413（回應不一定是 JSON）
const TOO_LONG = '對話太長，請按「新對話」重新開始。如果剛才按過確認，請先查看有沒有完成。'

// 後端與平台都用 {"detail": "<中文>"} 回錯誤（含平台的 429「上一個動作還在處理中」）
async function post(body: object): Promise<ChatReply> {
  const res = await fetch('/v1/vendor/chat_tools/chat', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  })
  if (res.status === 413) throw new ApiError(TOO_LONG, 413)
  const data = await res.json().catch(() => ({}))
  if (!res.ok) {
    // 平台外框說結果不明（確認後沒收到完整回應）：可能已執行並扣點，說明原樣顯示，不自動重送
    if (data.detail?.reason === 'result_unknown' && typeof data.detail.message === 'string') {
      throw new ApiError(data.detail.message, res.status)
    }
    throw new ApiError(typeof data.detail === 'string' ? data.detail : '操作失敗，請稍後再試。', res.status)
  }
  return data as ChatReply
}

export const send = (history: unknown[], message: string, files?: Photo[]) => post({ history, message, files })
// 確認框關掉後接著跑：同意、取消、逾時都送這支，結果由後端向平台查
export const resume = (history: unknown[], confirm: Confirm) => post({ history, resume: confirm })
export const answer = (history: unknown[], confirm: boolean) => post({ history, confirm })
