import { useId, useRef, useState } from 'react'
import { Busy, ConfirmAction, ErrorText, useTask } from '../../lib/ui'
import { SelectableUrl } from '../../lib/google'
import { appendRow, readSheet, type SheetData } from './api'

// 與後端 f_sheets.py 的網址規則一致：只收 docs.google.com/spreadsheets/d/<id>，含 @ 的不收
const URL_RE = /^https:\/\/docs\.google\.com\/spreadsheets\/d\/[A-Za-z0-9_-]{20,100}(?:[/?#][^@]*)?$/
const URL_LIMIT = 2048
const CELL_LIMIT = 200
const MAX_COLS = 8
const INPUT = 'w-full rounded-md border bg-background p-2 text-base'

// Google 回的實際寫入範圍（例如 '工作表1'!A12:B12）：取最後一個 ! 之後的第一個欄字母。工作表名稱裡可以有 !。
const startsAtColumnA = (range: string) => /^\$?A\$?\d/.test(range.slice(range.lastIndexOf('!') + 1))

type Loaded = { url: string; data: SheetData }

export default function Panel({ locked }: { locked: boolean }) {
  const urlId = useId()
  const hintId = useId()
  const [url, setUrl] = useState('')
  const urlNow = useRef('') // 回應回來時用來比對：網址還是不是送出時的那個
  const [loaded, setLoaded] = useState<Loaded | null>(null)
  const [cells, setCells] = useState<string[]>([])
  const [added, setAdded] = useState<{ range: string | null } | null>(null)
  const read = useTask()
  const add = useTask()
  const u = url.trim()
  const urlOk = URL_RE.test(u) && u.length <= URL_LIMIT
  const cols = loaded ? Math.min(MAX_COLS, Math.max(1, ...loaded.data.rows.map((r) => r.length))) : 0
  const raw = Array.from({ length: cols }, (_, i) => cells[i] ?? '')
  // 輸入框顯示使用者打的；確認框與送出的都是去頭尾空白後的值（與後端一致）
  const values = raw.map((v) => v.trim())
  const tooLong = values.some((v) => v.length > CELL_LIMIT)
  const empty = values.every((v) => v === '')

  function onUrl(v: string) {
    // 網址一改，舊的讀取結果就不再對應這個網址：立刻清掉，新增區塊也跟著消失
    setUrl(v)
    urlNow.current = v.trim()
    setLoaded(null)
    setCells([])
    setAdded(null)
    read.clear()
    add.clear()
  }

  async function onRead() {
    setLoaded(null)
    setAdded(null)
    add.clear()
    const r = await read.run(() => readSheet(u))
    // 第二層保險：網址在等待期間被改過，這份結果就不屬於現在的網址，不套用
    if (r && urlNow.current === u) setLoaded({ url: u, data: r.value })
  }

  async function onAdd() {
    if (!loaded) return
    setAdded(null)
    const r = await add.run(() => appendRow(loaded.url, values))
    if (r) {
      setAdded({ range: r.value.updated_range })
      setCells([])
    }
  }

  const working = read.busy || add.busy
  return (
    <div className="space-y-3">
      <p className="text-sm text-muted-foreground">
        貼上你自己的 Google 試算表網址，讀取第一張工作表的前 10 列，再新增一列（新的一列加在資料最下方）。需要先到平台的「我的連線」連結 Google。
        Google 權限是整包授權：同意後這個平台能讀寫你的所有試算表，這個項目只會處理你貼上的那一份。
      </p>
      <label htmlFor={urlId} className="block break-words text-sm">試算表網址（https://docs.google.com/spreadsheets/d/… 開頭）</label>
      <input
        id={urlId}
        className={INPUT}
        value={url}
        disabled={locked || working}
        aria-describedby={u !== '' && !urlOk ? hintId : undefined}
        onChange={(e) => onUrl(e.target.value)}
      />
      {u !== '' && !urlOk && (
        <p id={hintId} className="break-words text-sm text-destructive">
          這不是 Google 試算表的網址。請打開要用的試算表，從瀏覽器網址列整段複製後貼上，格式像 https://docs.google.com/spreadsheets/d/試算表代號/edit（網址裡不能有 @）。
        </p>
      )}
      <button className="rounded-md bg-primary px-4 py-2 text-primary-foreground disabled:opacity-50" disabled={locked || !urlOk || working} onClick={() => void onRead()}>
        讀取前 10 列
      </button>
      {read.busy && <Busy label="讀取中…" />}
      {read.error && <ErrorText>{read.error}</ErrorText>}

      {loaded && (
        <div className="space-y-3">
          {/* 試算表內容是使用者或別人填的，一律當純文字顯示；不做連結 */}
          <p className="break-words text-sm">試算表：{loaded.data.title}</p>
          {loaded.data.rows.length === 0 ? (
            <p className="text-sm text-muted-foreground">第一張工作表目前沒有內容。</p>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full border-collapse text-sm">
                <tbody>
                  {loaded.data.rows.map((r, i) => (
                    <tr key={i}>
                      {r.map((c, j) => (
                        <td key={j} className="border p-1 break-words">{c}</td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}

          <h3 className="font-semibold">新增一列</h3>
          <div className="space-y-2">
            {raw.map((v, i) => (
              <input
                key={i}
                aria-label={`第 ${i + 1} 欄`}
                placeholder={`第 ${i + 1} 欄（最多 ${CELL_LIMIT} 字）`}
                className={INPUT}
                value={v}
                disabled={locked || add.busy}
                onChange={(e) => {
                  const next = [...raw]
                  next[i] = e.target.value
                  setCells(next)
                  setAdded(null)
                }}
              />
            ))}
          </div>
          {tooLong && <p className="text-sm text-destructive">每格最多 {CELL_LIMIT} 字，請縮短後再新增。</p>}
          <p className="text-sm text-muted-foreground">內容會以純文字寫入，「=1+1」這類內容不會被當成公式。</p>
          <ConfirmAction
            label="新增一列"
            busyLabel="新增中…"
            disabled={locked || empty || tooLong || read.busy}
            onConfirm={onAdd}
            summary={
              <div className="space-y-1">
                <p className="break-words">將在試算表「{loaded.data.title}」第一張工作表的最後新增一列。</p>
                <p className="break-all">試算表網址：{loaded.url}</p>
                <p>要寫入的內容：</p>
                <p className="break-words">{values.map((v) => (v === '' ? '（空白）' : v)).join('｜')}</p>
                <p>寫入後無法從這裡復原，確定要新增嗎？</p>
              </div>
            }
          />
          {add.busy && <Busy label="新增中…" warn />}
          {added && (
            <p role="status" className="break-words text-sm">
              {added.range === null
                ? '已新增一列，但 Google 沒有回報實際寫入的位置。新的一列會加在資料最下方，請到 Google 試算表捲到最下面確認。'
                : `已新增一列。Google 回報的寫入範圍：${added.range}。新的一列加在資料最下方，不在上面的前 10 列裡。`}
              {added.range !== null && !startsAtColumnA(added.range) && '　注意：實際寫入不是從 A 欄開始，請到試算表檢查這一列有沒有寫在你要的欄位。'}
            </p>
          )}
          {add.error && <ErrorText>{add.error}</ErrorText>}
          {(added || add.error) && <SelectableUrl label="試算表網址" value={loaded.url} />}
        </div>
      )}
    </div>
  )
}
