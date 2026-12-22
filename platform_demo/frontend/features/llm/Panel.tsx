import { useId, useState } from 'react'
import { Busy, ErrorText, useTask } from '../../lib/ui'
import { PaidAction } from '../../lib/paid'
import { askLlm } from './api'

// 預估金額常數：來源是 ../../../ops.yaml 的 POST /llm（輸出上限固定 1000 token）；Panel.test.tsx 的漂移守衛會在兩邊不一致時失敗。
export const EST_USD = '0.01'
export const CAP_EST_USD = '0.002'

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

  async function onConfirm() {
    setAnswer(null)
    const r = await task.run(() => askLlm(t))
    if (r) setAnswer(r.value)
  }

  return (
    <div className="space-y-3">
      <p className="text-sm text-muted-foreground">把一段文字交給平台的 LLM，取回回答（最多約 1000 token）。會扣點，確認後才會送出。</p>
      <label htmlFor={id} className="block text-sm">要問的內容</label>
      <textarea id={id} className="w-full rounded-md border bg-background p-2 text-base" rows={4} value={text} disabled={task.busy} onChange={(e) => onText(e.target.value)} />
      <p className={'text-sm ' + (text.length > LIMIT ? 'text-destructive' : 'text-muted-foreground')}>
        {text.length} / {LIMIT} 字{text.length > LIMIT ? '，太長了，請縮短後再送出' : ''}
      </p>
      <PaidAction
        label="送出給模型（會扣點）"
        busyLabel="回答中…"
        estUsd={EST_USD}
        capEstUsd={CAP_EST_USD}
        detail={<span className="whitespace-pre-wrap">將送出（內容會送到 OpenAI）：{t}</span>}
        disabled={locked || invalid || task.busy}
        onConfirm={onConfirm}
      />
      {task.busy && <Busy label="回答中…" />}
      {task.error && <ErrorText>{task.error}</ErrorText>}
      {answer !== null && <pre className="whitespace-pre-wrap break-words text-sm">{answer}</pre>}
    </div>
  )
}
