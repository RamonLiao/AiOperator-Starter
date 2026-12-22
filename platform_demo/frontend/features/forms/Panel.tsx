import { useId, useState } from 'react'
import { SelectableUrl } from '../../lib/google'
import { Busy, ConfirmAction, ErrorText, useTask } from '../../lib/ui'
import { createForm, PartialError, type Created, type Question } from './api'

const TITLE_LIMIT = 200
const OPTION_LIMIT = 100
const MAX_QUESTIONS = 10
const INPUT = 'w-full rounded-md border bg-background p-2 text-base'

type Draft = { title: string; type: 'short' | 'choice'; optionsText: string } // optionsText：一行一個選項

const blank = (): Draft => ({ title: '', type: 'short', optionsText: '' })
const optionsOf = (d: Draft) => d.optionsText.split('\n').map((s) => s.trim()).filter(Boolean)

// 與後端 f_forms.py 一致：去頭尾空白、略過空行、區分大小寫
function problem(d: Draft): string {
  const t = d.title.trim()
  if (!t) return '請輸入題目。'
  if (t.length > TITLE_LIMIT) return `題目最多 ${TITLE_LIMIT} 字。`
  if (d.type !== 'choice') return ''
  const opts = optionsOf(d)
  if (opts.length < 2 || opts.length > 10) return '單選題要有 2 到 10 個選項（一行一個）。'
  if (opts.some((o) => o.length > OPTION_LIMIT)) return `每個選項最多 ${OPTION_LIMIT} 字。`
  if (new Set(opts).size !== opts.length) return '選項不能重複。'
  return ''
}

const toQuestion = (d: Draft): Question =>
  d.type === 'short' ? { title: d.title.trim(), type: 'short' } : { title: d.title.trim(), type: 'choice', options: optionsOf(d) }

export default function Panel({ locked }: { locked: boolean }) {
  const titleId = useId()
  const [title, setTitle] = useState('')
  const [drafts, setDrafts] = useState<Draft[]>([blank()])
  const [created, setCreated] = useState<Created | null>(null)
  // 表單已建立但沒做完：不讓使用者再按建立（會多出另一份），改引導到 Google 補完，或按「重新開始」
  const [partial, setPartial] = useState<{ editUrl: string | null } | null>(null)
  const create = useTask()

  // 確認框顯示的與實際送出的取自同一份
  const form = { title: title.trim(), questions: drafts.map(toQuestion) }
  const problems = drafts.map(problem)
  const titleBad = form.title.length > TITLE_LIMIT
  const invalid = !form.title || titleBad || problems.some(Boolean)
  const done = created !== null || partial !== null
  const off = locked || create.busy || done

  const patch = (i: number, p: Partial<Draft>) => setDrafts((ds) => ds.map((d, j) => (j === i ? { ...d, ...p } : d)))

  async function onCreate() {
    setPartial(null)
    // 不自動重送：建表單沒有去重，逾時時表單可能已建立；輸入保留，讓使用者先確認再決定
    const r = await create.run(async () => {
      try {
        return await createForm(form.title, form.questions)
      } catch (e) {
        if (e instanceof PartialError) setPartial({ editUrl: e.editUrl })
        throw e
      }
    })
    if (r) setCreated(r.value)
  }

  function reset() {
    setTitle('')
    setDrafts([blank()])
    setCreated(null)
    setPartial(null)
    create.clear()
  }

  return (
    <div className="space-y-3">
      <p className="text-sm text-muted-foreground">
        在你連結的 Google 帳號的雲端硬碟建立一份表單並發布，1 到 10 題，題型是簡答或單選。需要先到平台的「我的連線」連結 Google。建立沒有防重複的機制，所以建立後不能再按；要建下一份請按「重新開始」。
      </p>
      <label htmlFor={titleId} className="block text-sm">表單標題（最多 {TITLE_LIMIT} 字）</label>
      <input id={titleId} aria-label="表單標題" className={INPUT} value={title} disabled={off} onChange={(e) => setTitle(e.target.value)} />
      {titleBad && <p className="text-sm text-destructive">標題最多 {TITLE_LIMIT} 字，請縮短後再建立。</p>}
      {drafts.map((d, i) => (
        <div key={i} className="space-y-2 rounded-md border bg-background p-3">
          <input
            className={INPUT}
            aria-label={`第 ${i + 1} 題的題目`}
            placeholder={`第 ${i + 1} 題的題目`}
            value={d.title}
            disabled={off}
            onChange={(e) => patch(i, { title: e.target.value })}
          />
          <select className={INPUT} aria-label={`第 ${i + 1} 題的題型`} value={d.type} disabled={off} onChange={(e) => patch(i, { type: e.target.value as Draft['type'] })}>
            <option value="short">簡答</option>
            <option value="choice">單選</option>
          </select>
          {d.type === 'choice' && (
            <textarea
              className={`${INPUT} min-h-20`}
              aria-label={`第 ${i + 1} 題的選項（一行一個）`}
              placeholder="選項，一行一個（2 到 10 個）"
              value={d.optionsText}
              disabled={off}
              onChange={(e) => patch(i, { optionsText: e.target.value })}
            />
          )}
          {d.title.trim() !== '' && problems[i] && <p className="text-sm text-destructive">{problems[i]}</p>}
          {d.title.trim() === '' && d.type === 'choice' && problems[i] && <p className="text-sm text-destructive">{problem({ ...d, title: 'x' })}</p>}
          {drafts.length > 1 && (
            <button className="rounded-md border px-3 py-1 text-sm disabled:opacity-50" disabled={off} onClick={() => setDrafts((ds) => ds.filter((_, j) => j !== i))}>
              刪除第 {i + 1} 題
            </button>
          )}
        </div>
      ))}
      <button className="rounded-md border px-3 py-2 disabled:opacity-50" disabled={off || drafts.length >= MAX_QUESTIONS} onClick={() => setDrafts((ds) => [...ds, blank()])}>
        加一題
      </button>
      {drafts.length >= MAX_QUESTIONS && <p className="text-sm text-muted-foreground">最多 {MAX_QUESTIONS} 題。</p>}

      <ConfirmAction
        label="建立並發布表單"
        busyLabel="建立中…"
        disabled={off || invalid}
        onConfirm={onCreate}
        summary={
          <div className="space-y-1">
            <p>將在你的 Google 雲端硬碟建立並發布這份表單，建立後無法從這裡復原：</p>
            <p className="break-words">標題：{form.title}</p>
            <ol className="list-decimal space-y-1 pl-5">
              {form.questions.map((q, i) => (
                <li key={i} className="break-words">
                  {q.title}（{q.type === 'short' ? '簡答' : `單選：${q.options.join('、')}`}）
                </li>
              ))}
            </ol>
          </div>
        }
      />
      {create.busy && <Busy label="建立中…" warn />}
      {created && (
        <div className="space-y-2">
          <p role="status" className="text-sm">表單已建立並發布。</p>
          <SelectableUrl label="填答網址（給填表的人）" value={created.responder_url} />
          <SelectableUrl label="編輯網址" value={created.edit_url} />
        </div>
      )}
      {create.error && <ErrorText>{create.error}</ErrorText>}
      {partial?.editUrl && <SelectableUrl label="編輯網址" value={partial.editUrl} />}
      {done && (
        <button className="rounded-md border px-3 py-2" onClick={reset}>
          重新開始
        </button>
      )}
    </div>
  )
}
