export interface Pending {
  call_id: string
  summary: string
}

export interface ChatReply {
  history: unknown[]
  reply: string
  pending: Pending[]
}

// 後端與平台都用 {"detail": "<中文>"} 回錯誤（含平台的 429「上一個動作還在處理中」）
async function post(body: object): Promise<ChatReply> {
  const res = await fetch('/v1/vendor/chat_tools/chat', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  })
  const data = await res.json().catch(() => ({}))
  if (!res.ok) {
    throw new Error(typeof data.detail === 'string' ? data.detail : '操作失敗，請稍後再試。')
  }
  return data as ChatReply
}

export const send = (history: unknown[], message: string) => post({ history, message })
export const answer = (history: unknown[], confirm: boolean) => post({ history, confirm })
