import { useState } from 'react'
import { answer, ApiError, confirmTool, resume, send, uploadPhoto, type ChatReply, type Confirm, type Pending } from './api'

const PHOTO_MAX = 5
const PHOTO_TYPES = ['image/jpeg', 'image/png', 'image/webp'] // 平台讀名片只收這三種
const PHOTO_BYTES = 10_000_000 // 同後端的上限
const PHOTO_TOTAL_BYTES = 30_000_000
const UNSURE_PREVIOUS = '上一筆結果不明，請先查看資料有沒有更新'
const LEFT_OVER = '上一筆結果不明，請先查看有沒有完成'
const UNSURE = '還不確定有沒有完成，請按「繼續」查結果，先不要重新整理。'

// 選的照片不能送的原因；都可以送回空字串
function photoProblem(photos: File[]): string {
  if (photos.length > PHOTO_MAX) return `一次最多 ${PHOTO_MAX} 張照片，你選了 ${photos.length} 張。請移除多的或重新選擇。`
  const odd = photos.find((p) => !PHOTO_TYPES.includes(p.type))
  if (odd) return `只支援 JPG、PNG、WEBP（iPhone 的 HEIC 要先轉成 JPG）：${odd.name}`
  const big = photos.find((p) => p.size > PHOTO_BYTES)
  if (big) return `單張最大 10MB：${big.name}`
  return photos.reduce((n, p) => n + p.size, 0) > PHOTO_TOTAL_BYTES ? '照片合計最大 30MB，請移除幾張。' : ''
}

// 向後端拿上一個動作的結果。409＝平台那邊已經接不上（工具停用…）：不能說有沒有做，收掉卡片。
// 其他失敗（逾時、斷線、平台外框的錯誤）：確認過的動作可能已經做了，留著卡片讓使用者用同一個編號查
async function redeem(history: unknown[], confirm: Confirm): Promise<ChatReply> {
  try {
    return await resume(history, confirm)
  } catch (e) {
    if (e instanceof ApiError && e.status === 413) throw e    // 重送幾次都一樣大，按「繼續」沒有用
    if (!(e instanceof ApiError && e.status === 409)) throw new Error(UNSURE)
    return { history, reply: UNSURE_PREVIOUS, pending: [], confirm: null }
  }
}

interface Line {
  who: '你' | '小幫手' | '結果'
  text: string
}

export default function Page({
  locked,
}: {
  locked: boolean
  onBalance?: (balance: number) => void
}) {
  const [history, setHistory] = useState<unknown[]>([])
  const [lines, setLines] = useState<Line[]>([])
  const [pending, setPending] = useState<Pending[]>([])
  const [confirm, setConfirm] = useState<Confirm | null>(null)
  const [photos, setPhotos] = useState<File[]>([])
  const [text, setText] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  function show(r: ChatReply, mine?: string) {
    const added: Line[] = mine ? [{ who: '你', text: mine }] : []
    added.push(...(r.notes ?? []).map((text): Line => ({ who: '結果', text })))
    if (r.reply) added.push({ who: '小幫手', text: r.reply })
    setLines((old) => [...old, ...added])
    setHistory(r.history)
    setPending(r.pending)
    setConfirm(r.confirm ?? null)
    if (mine) {
      setText('')
      setPhotos([])
    }
  }

  // 續查失敗：那次可能已經做了。記在卡片上，下一次（「繼續」或送新訊息前）帶給後端
  async function settle(past: unknown[], waiting: Confirm): Promise<ChatReply> {
    try {
      return await redeem(past, waiting)
    } catch (e) {
      if (!(e instanceof ApiError && e.status === 413)) setConfirm({ ...waiting, lost: true })
      throw e
    }
  }

  async function run(request: () => Promise<ChatReply>, mine?: string) {
    setBusy(true)
    setError('')
    try {
      let r = await request()
      show(r, mine)
      // 平台工具：請外框問使用者，問完就接著跑。一輪有好幾個就依序各問一次
      let refused = 0
      while (r.confirm && refused < 3) {
        const status = await confirmTool(r.confirm.confirm_id)
        refused = status === 'approved' ? 0 : refused + 1
        r = await settle(r.history, r.confirm)
        show(r)
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : '操作失敗，請稍後再試。')
    } finally {
      setBusy(false)
    }
  }

  function reset() {
    setHistory([])
    // 還有沒拿到結果的動作：清掉之後就查不到了，要讓使用者知道去確認
    setLines(confirm ? [{ who: '結果', text: LEFT_OVER }] : [])
    setPending([])
    setConfirm(null)
    setPhotos([])
    setError('')
  }

  // 還有上一筆沒拿到結果就送新訊息：先用同一個編號查完、顯示出來，不讓它無聲消失
  async function settlePrevious(previous: Confirm) {
    const r = await settle(history, previous)
    show(r)
    if (r.confirm) setLines((old) => [...old, { who: '小幫手', text: '還有一個沒確認的動作，這次沒有執行。' }])
    return r.history
  }

  async function sendMessage(message: string) {
    const past = confirm ? await settlePrevious(confirm) : history
    if (!photos.length) return send(past, message)
    return send(past, message, await Promise.all(photos.map(uploadPhoto)))
  }

  const message = text.trim()
  const problem = photoProblem(photos)
  const sendable = (message !== '' || photos.length > 0) && !problem
  return (
    <div className="mx-auto max-w-2xl space-y-4 p-4">
      <h1 className="text-lg font-semibold text-primary">記事小幫手</h1>
      <section className="space-y-3 rounded-lg bg-muted p-4">
        {lines.length === 0 && (
          <div className="space-y-1 text-sm text-muted-foreground">
            <p>幫你記事、查事，也能查名片、存名片、讀名片照片。</p>
            <p>試試看：「幫我記下週三下午要開會」、「查王小明的電話」、「幫我存王先生的名片」。</p>
          </div>
        )}
        <ul className="space-y-2">
          {lines.map((l, i) => (
            <li key={i} className="rounded-md border p-3">
              <p className="text-sm text-muted-foreground">{l.who}</p>
              <p className="whitespace-pre-wrap break-words">{l.text}</p>
            </li>
          ))}
        </ul>

        {pending.length > 0 && (
          <div className="space-y-2 rounded-md border p-3" role="group" aria-label="等待確認">
            <p className="font-medium">確認後才會寫入</p>
            <ul className="space-y-1">
              {pending.map((p) => (
                <li key={p.call_id} className="whitespace-pre-wrap break-words">
                  {p.summary}
                </li>
              ))}
            </ul>
            <div className="flex gap-2">
              <button
                className="rounded-md bg-primary px-4 py-2 text-primary-foreground disabled:opacity-50"
                disabled={locked || busy}
                onClick={() => void run(() => answer(history, true))}
              >
                確認
              </button>
              <button
                className="rounded-md border px-4 py-2 disabled:opacity-50"
                disabled={locked || busy}
                onClick={() => void run(() => answer(history, false))}
              >
                取消
              </button>
            </div>
          </div>
        )}

        {confirm && !busy && (
          <div className="space-y-2 rounded-md border p-3" role="group" aria-label="等待平台確認">
            <p className="font-medium">有一個動作還沒處理完</p>
            <button
              className="rounded-md bg-primary px-4 py-2 text-primary-foreground disabled:opacity-50"
              disabled={locked}
              onClick={() => void run(() => Promise.resolve({ history, reply: '', pending: [], confirm }))}
            >
              繼續
            </button>
          </div>
        )}

        {busy && (
          <p role="status" className="text-sm text-muted-foreground">
            處理中…完成前請不要重新整理頁面。
          </p>
        )}
        {error && (
          <p role="alert" className="text-sm text-destructive">
            {error}
          </p>
        )}

        <textarea
          className="w-full rounded-md border p-2 text-base"
          rows={3}
          value={text}
          maxLength={2000}
          onChange={(e) => setText(e.target.value)}
          aria-label="訊息"
          placeholder="想問什麼、想記什麼"
        />
        <label className="block text-sm text-muted-foreground">
          名片照片（選填，最多 {PHOTO_MAX} 張；平台暫存，3 天後自動刪除）
          <input
            type="file"
            accept={PHOTO_TYPES.join(',')}
            multiple
            className="mt-1 block w-full"
            disabled={locked || busy}
            onChange={(e) => {
              setPhotos(Array.from(e.target.files ?? []))
              e.target.value = '' // 選了哪些由下面的清單顯示；同一個檔案移除後可以再選
            }}
          />
        </label>
        {photos.length > 0 && (
          <ul className="space-y-1 text-sm" aria-label="已選的照片">
            {photos.map((p, i) => (
              <li key={i} className="flex items-center justify-between gap-2">
                <span className="min-w-0 break-all">{p.name}</span>
                <button
                  className="shrink-0 rounded-md border px-2 py-1 disabled:opacity-50"
                  aria-label={`移除 ${p.name}`}
                  disabled={locked || busy}
                  onClick={() => setPhotos((old) => old.filter((_, n) => n !== i))}
                >
                  移除
                </button>
              </li>
            ))}
          </ul>
        )}
        {problem && (
          <p role="alert" className="text-sm text-destructive">
            {problem}
          </p>
        )}
        <div className="flex gap-2">
          <button
            className="rounded-md bg-primary px-4 py-2 text-primary-foreground disabled:opacity-50"
            disabled={locked || busy || !sendable}
            onClick={() => void run(() => sendMessage(message), message || `（附上 ${photos.length} 張照片）`)}
          >
            {busy ? '處理中…' : '送出'}
          </button>
          <button className="rounded-md border px-4 py-2 disabled:opacity-50" disabled={locked || busy} onClick={reset}>
            新對話
          </button>
        </div>
      </section>
    </div>
  )
}
