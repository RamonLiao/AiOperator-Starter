import { useState } from 'react'
import { answer, send, type ChatReply, type Pending } from './api'

interface Line {
  who: '你' | '小幫手'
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
  const [text, setText] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  async function run(request: () => Promise<ChatReply>, mine?: string) {
    setBusy(true)
    setError('')
    try {
      const r = await request()
      const added: Line[] = mine ? [{ who: '你', text: mine }] : []
      if (r.reply) added.push({ who: '小幫手', text: r.reply })
      setLines((old) => [...old, ...added])
      setHistory(r.history)
      setPending(r.pending)
      if (mine) setText('')
    } catch (e) {
      setError(e instanceof Error ? e.message : '操作失敗，請稍後再試。')
    } finally {
      setBusy(false)
    }
  }

  function reset() {
    setHistory([])
    setLines([])
    setPending([])
    setError('')
  }

  const message = text.trim()
  return (
    <div className="mx-auto max-w-2xl space-y-4 p-4">
      <h1 className="text-lg font-semibold text-primary">記事小幫手</h1>
      <section className="space-y-3 rounded-lg bg-muted p-4">
        {lines.length === 0 && (
          <p className="text-sm text-muted-foreground">試試看：「幫我記下週三下午要開會」，或「我記了什麼事？」</p>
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
        <div className="flex gap-2">
          <button
            className="rounded-md bg-primary px-4 py-2 text-primary-foreground disabled:opacity-50"
            disabled={locked || busy || !message}
            onClick={() => void run(() => send(history, message), message)}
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
