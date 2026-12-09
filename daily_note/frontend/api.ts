const TOO_LONG = '這天的內容太長，無法儲存。請刪減內容後再儲存。'

// 平台閘道擋下過大請求時回 {"error":"payload_too_large"}（沒有 detail）；
// 後端轉述 KV 的 value_too_large 時則帶 detail。兩條路徑畫面上要是同一句話。
const ERROR_TEXT: Record<string, string> = {
  value_too_large: TOO_LONG,
  payload_too_large: TOO_LONG,
}

async function call<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch('/v1/vendor/daily_note' + path, init)
  const data = await res.json().catch(() => ({}))
  if (!res.ok) {
    const known = typeof data.error === 'string' ? ERROR_TEXT[data.error] : undefined
    throw new Error(typeof data.detail === 'string' ? data.detail : (known ?? '操作失敗，請稍後再試。'))
  }
  return data as T
}

const json = (method: string, body: unknown): RequestInit => ({
  method,
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify(body),
})

export async function listNotes(): Promise<string[]> {
  const data = await call<{ days: string[] }>('/notes')
  return data.days
}

export async function getNote(day: string): Promise<string> {
  const data = await call<{ text: string }>('/note?day=' + encodeURIComponent(day))
  return data.text
}

export async function saveNote(day: string, text: string): Promise<void> {
  await call<{ ok: boolean }>('/note', json('PUT', { day, text }))
}

export async function summarize(day: string): Promise<string> {
  const data = await call<{ summary: string }>('/summary', json('POST', { day }))
  return data.summary
}
