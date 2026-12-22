import { useEffect, useId, useState } from 'react'
import { SelectableUrl } from '../../lib/google'
import { Busy, ConfirmAction, ErrorText, useTask } from '../../lib/ui'
import { createFolder, listFolders, type Folder } from './api'

const NAME_LIMIT = 100

export default function Panel({ locked }: { locked: boolean }) {
  const id = useId()
  const [folders, setFolders] = useState<Folder[] | null>(null)
  const [name, setName] = useState('')
  const [created, setCreated] = useState(false)
  const list = useTask()
  const create = useTask()
  const n = name.trim()
  const invalid = n === '' || n.length > NAME_LIMIT

  async function onList() {
    const r = await list.run(listFolders)
    if (r) setFolders(r.value)
  }
  useEffect(() => {
    void onList()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  async function onCreate() {
    setCreated(false)
    const r = await create.run(() => createFolder(n))
    if (r) {
      setCreated(true)
      setName('')
      await onList()
    }
  }

  return (
    <div className="space-y-3">
      <p className="text-sm text-muted-foreground">
        在你的 Google 雲端硬碟建立資料夾，並列出本項目建立過的資料夾。需要先到平台的「我的連線」連結 Google。
        Google 權限是整包授權，而且以整個平台為單位：其他項目建立的檔案這裡也碰得到。清單只列有本項目標記的資料夾，標記只是用來過濾，不是隔離。
      </p>
      <label htmlFor={id} className="block text-sm">資料夾名稱（最多 {NAME_LIMIT} 字）</label>
      <input id={id} className="w-full rounded-md border bg-background p-2 text-base" value={name} disabled={locked || create.busy} onChange={(e) => { setName(e.target.value); setCreated(false) }} />
      {n.length > NAME_LIMIT && <p className="text-sm text-destructive">名稱太長，請縮短到 {NAME_LIMIT} 字以內。</p>}
      <ConfirmAction
        label="建立資料夾"
        busyLabel="建立中…"
        disabled={locked || invalid}
        onConfirm={onCreate}
        summary={<p className="break-words">將在你的 Google 雲端硬碟建立資料夾「{n}」，確定要建立嗎？</p>}
      />
      {create.busy && <Busy label="建立中…" warn />}
      {created && <p role="status" className="text-sm">已建立資料夾。</p>}
      {create.error && <ErrorText>{create.error}</ErrorText>}

      <h3 className="font-semibold">本項目建立過的資料夾</h3>
      <button className="rounded-md border px-4 py-2 disabled:opacity-50" disabled={locked || list.busy || create.busy} onClick={() => void onList()}>
        重新整理清單
      </button>
      {list.busy && <Busy label="載入中…" />}
      {list.error && <ErrorText>{list.error}</ErrorText>}
      {!list.error && folders && folders.length === 0 && <p className="text-sm text-muted-foreground">還沒有資料夾。</p>}
      {folders && folders.length > 0 && (
        <ul className="space-y-2">
          {folders.map((f, i) => (
            <li key={i} className="space-y-1 rounded-md border p-2">
              {/* 資料夾名稱是使用者或別的項目取的，一律當純文字；網址以可選取的文字顯示，不做連結（沙箱分頁用不了 Google） */}
              <p className="break-words font-medium">{f.name || '（未命名）'}</p>
              <SelectableUrl label="網址" value={f.url} />
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}
