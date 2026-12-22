import { useState } from 'react'
import { Busy, ErrorText, useTask } from '../../lib/ui'
import { downloadSamples, listSamples, type Case, type Sample } from './api'

const CASES: { value: Case; label: string }[] = [
  { value: 'ok', label: '有資料' },
  { value: 'empty', label: '沒有資料' },
  { value: 'error', label: '讀取失敗' },
]

function saveBlob(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = filename
  document.body.appendChild(a)
  a.click()
  a.remove()
  setTimeout(() => URL.revokeObjectURL(url), 0)
}

export default function Panel({ locked: _locked }: { locked: boolean }) {
  const [kind, setKind] = useState<Case>('ok')
  const [rows, setRows] = useState<Sample[] | null>(null)
  const load = useTask()
  const dl = useTask()

  // 改選情境：前一個情境的結果與錯誤立刻收掉，還在路上的舊請求也不再寫進畫面
  function onKind(k: Case) {
    setKind(k)
    setRows(null)
    load.cancel()
  }

  async function onLoad() {
    setRows(null)
    const r = await load.run(() => listSamples(kind))
    if (r) setRows(r.value)
  }

  async function onDownload() {
    const r = await dl.run(() => downloadSamples())
    if (r) saveBlob(r.value, 'samples.csv')
  }

  return (
    <div className="space-y-3">
      <fieldset className="space-y-1">
        <legend className="text-sm text-muted-foreground">選一種情境，看畫面怎麼變化</legend>
        <div className="flex flex-wrap gap-3">
          {CASES.map((c) => (
            <label key={c.value} className="flex min-h-11 items-center gap-2 px-2">
              <input type="radio" name="states-case" className="h-5 w-5" checked={kind === c.value} onChange={() => onKind(c.value)} />
              {c.label}
            </label>
          ))}
        </div>
      </fieldset>
      <div className="flex flex-wrap gap-2">
        <button
          className="rounded-md bg-primary px-4 py-2 text-primary-foreground disabled:opacity-50"
          disabled={load.busy}
          onClick={onLoad}
        >
          載入範例資料
        </button>
        <button className="rounded-md border px-4 py-2 disabled:opacity-50" disabled={dl.busy} onClick={onDownload}>
          下載 CSV
        </button>
      </div>
      <p className="text-sm text-muted-foreground">下載內容固定是 3 列範例，與上方選的情境無關。</p>
      {load.busy && <Busy label="載入中…" />}
      {dl.busy && <Busy label="下載中…" />}
      {load.error && <ErrorText>{load.error}　可以再按一次「載入範例資料」重試。</ErrorText>}
      {dl.error && <ErrorText>{dl.error}</ErrorText>}
      {rows && rows.length === 0 && (
        <p role="status" className="text-sm text-muted-foreground">目前沒有資料。</p>
      )}
      {rows && rows.length > 0 && (
        <div className="overflow-x-auto">
          <table className="w-full text-left text-sm">
            <thead>
              <tr>
                <th className="p-2">編號</th>
                <th className="p-2">品名</th>
                <th className="p-2">數量</th>
                <th className="p-2">備註</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.sku}>
                  <td className="p-2">{r.sku}</td>
                  <td className="p-2">{r.name}</td>
                  <td className="p-2">{r.qty}</td>
                  <td className="p-2">{r.note}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  )
}
