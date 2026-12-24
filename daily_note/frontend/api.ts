const TOO_LONG = '這天的內容太長，無法儲存。請刪減內容後再儲存。'

// 平台閘道擋下過大請求時回 {"error":"payload_too_large"}（沒有 detail）；
// 後端轉述 KV 的 value_too_large 時則帶 detail。兩條路徑畫面上要是同一句話。
const ERROR_TEXT: Record<string, string> = {
  value_too_large: TOO_LONG,
  payload_too_large: TOO_LONG,
}

// 整理摘要（paid 端點）的狀態碼說明。後端會帶中文 detail；沒帶時（例如平台閘道自己擋下）才用這裡。
// 402／429／503 都是在轉送或呼叫上游之前就擋下，沒有費用；504 可能已呼叫上游，平台照單次上限估價，只能說「可能已扣」。
const SUMMARY_STATUS_TEXT: Record<number, string> = {
  402: '點數不足，這次不會扣點。請先儲值後再試。',
  429: '目前有其他計費工作進行中，這次不會扣點。請稍後再試。',
  503: '摘要服務暫時無法使用，這次不會扣點。請稍後再試。',
  504: '整理摘要逾時，這次可能已扣少量點數。請稍後再試。',
}

const GATE_UNAVAILABLE = '平台暫時無法完成，請稍後再試。'

// 平台閘道自己擋下計費請求時的格式：{"detail":{"reason","message"}}（message 已是中文）
function gateMessage(detail: unknown): string | undefined {
  const m = detail && typeof detail === 'object' ? (detail as { message?: unknown }).message : undefined
  return typeof m === 'string' ? m : undefined
}

// 使用者在平台的扣點確認框按了取消（或沒按逾時）
class ChargeDeclined extends Error {}

async function call<T>(path: string, init?: RequestInit, statusText: Record<number, string> = {}): Promise<T> {
  const res = await fetch('/v1/vendor/daily_note' + path, init)
  const data = await res.json().catch(() => ({}))
  if (!res.ok) {
    if (res.status === 428 && data.detail?.reason === 'charge_declined') throw new ChargeDeclined()
    // 平台說結果不明（確認後沒收到完整回應）：可能已執行並扣點，說明原樣顯示，不可落到下面的「不會扣點」
    const unknown = data.detail?.reason === 'result_unknown' ? gateMessage(data.detail) : undefined
    if (unknown) throw new Error(unknown)
    // 請求上限（閘道）與單筆上限（後端 KV）同一句文案：任何 413 都顯示「內容太長」，不看 body 格式
    if (res.status === 413 && path === '/note') throw new Error(TOO_LONG)
    // 逾時（504）：後端自己的 504 與平台代理的 504（{"detail":"服務回應逾時"}）都可能發生在上游已被呼叫之後，
    // 一律用我們帶「可能已扣」的說明，不看 body 格式
    if (res.status === 504 && statusText[504]) throw new Error(statusText[504])
    // 後端說當天沒有記事：標名稱讓畫面停用整理按鈕。比對後端的開頭字句，代理或閘道的 404 不算
    if (res.status === 404 && typeof data.detail === 'string' && data.detail.startsWith('這一天還沒有記事'))
      throw Object.assign(new Error(data.detail), { name: 'NoNote' })
    if (typeof data.detail === 'string') throw new Error(data.detail)
    const gate = gateMessage(data.detail)
    // 閘道層的 503（detail 是物件，例如 pricing_missing、charge_unavailable）：原文之後會改，
    // 而且「未扣點」不一定屬實；不顯示原文，也不承諾扣或不扣。後端自己的 503 是字串 detail，上一行已處理
    if (res.status === 503 && gate) throw new Error(GATE_UNAVAILABLE)
    const known = typeof data.error === 'string' ? ERROR_TEXT[data.error] : undefined
    throw new Error(statusText[res.status] ?? gate ?? known ?? '操作失敗，請稍後再試。')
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

// null＝使用者沒有確認扣點。確認框與點數由平台顯示，這裡只要送出
export async function summarize(day: string): Promise<string | null> {
  try {
    const data = await call<{ summary: string }>('/summary', json('POST', { day }), SUMMARY_STATUS_TEXT)
    return data.summary
  } catch (e) {
    if (e instanceof ChargeDeclined) return null // 不是失敗，讓畫面回到原狀
    throw e
  }
}
