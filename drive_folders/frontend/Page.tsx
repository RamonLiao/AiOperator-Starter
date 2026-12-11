import { useCallback, useEffect, useState } from 'react'
import { createFolder, listFolders, type Folder } from './api'

const message = (e: unknown) => (e instanceof Error ? e.message : '操作失敗，請稍後再試。')

// 項目頁在 sandbox 的 iframe 裡（沒有 allow-popups-to-escape-sandbox）：另開的分頁會繼承沙箱限制，
// Google 雲端硬碟在裡面無法正常運作，所以不放可點的連結，改顯示可選取複製的網址。
function formatTime(iso: string): string {
  const d = new Date(iso)
  return Number.isNaN(d.getTime()) ? iso : d.toLocaleString('zh-TW', { hour12: false })
}

export default function Page({
  locked,
  onBalance,
}: {
  locked: boolean
  onBalance?: (balance: number) => void
}) {
  const [name, setName] = useState('')
  const [creating, setCreating] = useState(false)
  const [createError, setCreateError] = useState('')
  const [created, setCreated] = useState('')
  const [folders, setFolders] = useState<Folder[]>([])
  const [loading, setLoading] = useState(true)
  const [listError, setListError] = useState('')

  const load = useCallback(async () => {
    setLoading(true)
    setListError('')
    try {
      setFolders(await listFolders())
    } catch (e) {
      setListError(message(e))
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    void load()
  }, [load])

  async function onCreate() {
    setCreated('')
    setCreateError('')
    setCreating(true)
    try {
      const folder = await createFolder(name.trim())
      setCreated(folder.name)
      setName('')
      await load()
    } catch (e) {
      setCreateError(message(e))
    } finally {
      setCreating(false)
    }
  }

  return (
    <div className="mx-auto max-w-2xl space-y-4 p-4">
      <section className="space-y-3 rounded-lg bg-muted p-4">
        <h2 className="text-lg font-semibold text-primary">步驟一　建立資料夾</h2>
        <p className="text-sm text-muted-foreground">資料夾會建在你的 Google 雲端硬碟最上層。</p>
        <input
          className="w-full rounded-md border p-2 text-base"
          value={name}
          maxLength={100}
          onChange={(e) => setName(e.target.value)}
          placeholder="資料夾名稱，例如：2026 年度專案"
          aria-label="資料夾名稱"
        />
        <button
          className="rounded-md bg-primary px-4 py-2 text-primary-foreground disabled:opacity-50"
          disabled={locked || creating || !name.trim()}
          onClick={onCreate}
        >
          {creating ? '建立中…' : '建立資料夾'}
        </button>
        {created && <p className="text-sm text-primary">已建立「{created}」</p>}
        {createError && (
          <p role="alert" className="text-sm text-destructive">
            {createError}
          </p>
        )}
      </section>

      <section className="space-y-3 rounded-lg bg-muted p-4">
        <h2 className="text-lg font-semibold text-primary">步驟二　已建立的資料夾</h2>
        {loading && (
          <p role="status" className="text-sm text-muted-foreground">
            載入中…
          </p>
        )}
        {!loading && listError && (
          <div className="space-y-2">
            <p role="alert" className="text-sm text-destructive">
              {listError}
            </p>
            <button className="rounded-md border px-3 py-2 disabled:opacity-50" disabled={locked} onClick={() => void load()}>
              重新載入
            </button>
          </div>
        )}
        {!loading && !listError && folders.length === 0 && (
          <p className="text-sm text-muted-foreground">還沒有資料夾。在步驟一建立第一個吧。</p>
        )}
        {!loading && !listError && folders.length > 0 && (
          <ul className="space-y-3">
            {folders.map((f) => (
              <li key={f.id} className="space-y-1 rounded-md border p-3">
                <p className="font-medium">{f.name}</p>
                <p className="text-sm text-muted-foreground">建立時間：{formatTime(f.created_at)}</p>
                <label className="block text-sm text-muted-foreground">
                  網址（複製後貼到瀏覽器分頁開啟）
                  <input
                    className="mt-1 w-full rounded-md border p-2 text-base"
                    readOnly
                    value={f.url}
                    onFocus={(e) => e.currentTarget.select()}
                  />
                </label>
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  )
}
