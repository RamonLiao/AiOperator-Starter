import { useId, useState } from 'react'
import { Busy, ErrorText, useTask } from '../../lib/ui'
import { PaidAction } from '../../lib/paid'
import { askLlm } from './api'

const LIMIT = 4000

export default function Panel({ locked }: { locked: boolean }) {
  const id = useId()
  const [text, setText] = useState('')
  const [answer, setAnswer] = useState<string | null>(null)
  const task = useTask()
  const t = text.trim()
  const invalid = !t || text.length > LIMIT

  // 輸入一改：舊錯誤與舊回答都不再對應這段內容，立刻收掉
  function onText(v: string) {
    setText(v)
    setAnswer(null)
    task.clear()
  }

  async function send() {
    const r = await task.run(() => askLlm(t))
    if (r) setAnswer(r.value)
  }

  // 送出時不清上一次的結果（在平台框按取消要回到原畫面），處理中與失敗時先不顯示
  const shown = task.busy || task.error ? null : answer

  return (
    <div className="space-y-3">
      <p className="text-sm text-muted-foreground">把一段文字交給平台的 LLM，取回回答（最多約 1000 token），內容會送到 OpenAI。會扣點。</p>
      <label htmlFor={id} className="block text-sm">要問的內容</label>
      <textarea id={id} className="w-full rounded-md border bg-background p-2 text-base" rows={4} value={text} disabled={task.busy} onChange={(e) => onText(e.target.value)} />
      <p className={'text-sm ' + (text.length > LIMIT ? 'text-destructive' : 'text-muted-foreground')}>
        {text.length} / {LIMIT} 字{text.length > LIMIT ? '，太長了，請縮短後再送出' : ''}
      </p>
      <PaidAction
        label="送出給模型（會扣點）"
        busyLabel="回答中…"
        disabled={locked || invalid || task.busy}
        onRun={send}
      />
      {task.busy && <Busy label="回答中…" />}
      {task.error && <ErrorText>{task.error}</ErrorText>}
      {shown !== null && <pre className="whitespace-pre-wrap break-words text-sm">{shown}</pre>}
    </div>
  )
}
