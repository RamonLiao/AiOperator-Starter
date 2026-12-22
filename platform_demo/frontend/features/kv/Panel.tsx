import { useEffect, useId, useLayoutEffect, useRef, useState, type RefObject } from 'react'
import { ApiError } from '../../api'
import { Busy, ConfirmAction, ErrorText, useTask } from '../../lib/ui'
import { deleteSetting, getNotice, getSetting, isUncertain, saveNotice, saveSetting, type Notice } from './api'

const LIMIT = 500
const AREA = 'w-full rounded-md border bg-background p-2 text-base'
const SECONDARY = 'rounded-md border px-4 py-2 disabled:opacity-50'
const CHECK = '載入目前已存的內容'
const PRIMARY = 'rounded-md bg-primary px-4 py-2 text-primary-foreground disabled:opacity-50'

// 寫入期間按鈕與輸入框都停用，焦點會掉到頁首；做完把焦點還給觸發鈕（使用者已經把焦點移到別處就不搶）。
// 面板被隱藏（切到別的分頁）時不動焦點。
function useRefocusAfter(busy: boolean, button: RefObject<HTMLButtonElement | null>) {
  const wasBusy = useRef(false)
  useLayoutEffect(() => {
    if (busy) {
      wasBusy.current = true
      return
    }
    if (!wasBusy.current) return
    wasBusy.current = false
    const el = button.current
    const now = document.activeElement
    if (!el || el.closest('[hidden]') != null || (now && now !== document.body && now !== el)) return
    el.focus()
  }, [busy, button])
}

function Counter({ text, id }: { text: string; id: string }) {
  const over = text.length > LIMIT
  return (
    <p id={id} className={'text-sm ' + (over ? 'text-destructive' : 'text-muted-foreground')}>
      {text.length} / {LIMIT} 字{over ? '，太長了，請縮短後再儲存' : ''}
    </p>
  )
}

// 寫入結果不確定後，唯讀顯示目前已存的內容；不動使用者輸入的草稿
function Stored({ stored, draft }: { stored: string; draft: string }) {
  if (stored === draft.trim() && stored !== '') {
    return <p role="status" className="rounded-md border p-2 text-sm">已經存好了，不用再存。</p>
  }
  return (
    <div className="space-y-1 rounded-md border p-2">
      <p className="text-sm text-muted-foreground">目前已存的內容（你輸入的內容還在上面，再按一次儲存才會覆蓋它）：</p>
      <p className="whitespace-pre-wrap text-sm">{stored || '（目前沒有已存的內容）'}</p>
    </div>
  )
}

function SettingSection({ locked }: { locked: boolean }) {
  const id = useId()
  const counterId = useId()
  const [draft, setDraft] = useState('')
  const [saved, setSaved] = useState(false)
  const [loaded, setLoaded] = useState(false) // 讀到了才能存或刪：沒讀到就存，會蓋掉原本的設定
  const typed = useRef(false) // 使用者已經輸入過：晚到的讀取結果不能蓋掉他的內容
  const [uncertain, setUncertain] = useState(false)
  const [stored, setStored] = useState<string | null>(null)
  const load = useTask()
  const save = useTask()
  const del = useTask()
  const check = useTask()
  const saveBtn = useRef<HTMLButtonElement>(null)
  useRefocusAfter(save.busy, saveBtn)
  // 儲存、刪除、讀取互斥；寫入進行中輸入框也停用，免得之後打的字被當成已儲存，或在刪除完成時被清掉
  const writing = save.busy || del.busy
  const working = writing || load.busy || check.busy

  async function onLoad() {
    const r = await load.run(getSetting)
    if (r) {
      setLoaded(true)
      if (!typed.current) setDraft(r.value)
    }
  }
  useEffect(() => {
    void onLoad()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  async function onSave() {
    setSaved(false)
    setUncertain(false)
    clearStored()
    const r = await save.run(async () => {
      try {
        await saveSetting(draft)
      } catch (e) {
        if (isUncertain(e)) setUncertain(true)
        throw e
      }
    })
    if (r) {
      setSaved(true)
      setStored(null)
    }
  }

  // 新一次寫入開始：之前讀回的內容不再代表現況（這次寫入可能已經改了它）
  function clearStored() {
    setStored(null)
    check.clear()
  }

  async function onCheck() {
    const r = await check.run(getSetting)
    if (r) setStored(r.value)
  }

  async function onDelete() {
    setSaved(false)
    setUncertain(false)
    clearStored()
    const r = await del.run(async () => {
      try {
        await deleteSetting()
      } catch (e) {
        if (isUncertain(e)) setUncertain(true)
        throw e
      }
    })
    if (r) {
      typed.current = false
      setStored(null)
      setDraft('')
    }
  }

  return (
    <div className="space-y-2">
      <h3 className="font-semibold">個人設定（只有你自己看得到）</h3>
      <label htmlFor={id} className="block text-sm text-muted-foreground">
        輸入想記住的設定，例如偏好或備忘
      </label>
      <textarea
        id={id}
        className={AREA}
        rows={3}
        value={draft}
        disabled={writing}
        aria-describedby={draft.length > LIMIT ? counterId : undefined}
        onChange={(e) => { typed.current = true; setDraft(e.target.value); setSaved(false) }}
      />
      <Counter text={draft} id={counterId} />
      <div className="flex flex-wrap items-start gap-2">
        <button ref={saveBtn} className={PRIMARY} disabled={locked || !loaded || working || draft.length > LIMIT} onClick={onSave}>
          儲存設定
        </button>
        <ConfirmAction
          label="刪除設定"
          busyLabel="刪除中…"
          summary="會刪除你的個人設定，刪除後無法復原。"
          disabled={locked || !loaded || working}
          onConfirm={onDelete}
        />
      </div>
      {(load.busy || save.busy || del.busy || check.busy) && <Busy label="處理中…" />}
      {saved && <p role="status" className="text-sm">已儲存。</p>}
      {load.error && (
        <>
          <ErrorText>{load.error}　讀取到之前不能儲存或刪除，可以再試一次。</ErrorText>
          <button className="rounded-md border px-4 py-2 disabled:opacity-50" disabled={load.busy} onClick={onLoad}>重新載入設定</button>
        </>
      )}
      {save.error && <ErrorText>{save.error}</ErrorText>}
      {del.error && <ErrorText>{del.error}</ErrorText>}
      {uncertain && (
        <button className={SECONDARY} disabled={check.busy || save.busy || del.busy} onClick={onCheck}>{CHECK}</button>
      )}
      {check.error && <ErrorText>{check.error}　可以再按一次「{CHECK}」。</ErrorText>}
      {uncertain && stored !== null && <Stored stored={stored} draft={draft} />}
    </div>
  )
}

function NoticeSection({ locked }: { locked: boolean }) {
  const id = useId()
  const counterId = useId()
  const [notice, setNotice] = useState<Notice | null>(null)
  const [draft, setDraft] = useState('')
  const [conflict, setConflict] = useState(false)
  const [latest, setLatest] = useState<string | null>(null)
  const [saved, setSaved] = useState(false)
  const [uncertain, setUncertain] = useState(false)
  const [checked, setChecked] = useState(false) // latest 是「確認寫入結果」載入的，不是別人改的
  const load = useTask()
  const save = useTask()
  const reload = useTask()
  const check = useTask()
  const saveBtn = useRef<HTMLButtonElement>(null)
  useRefocusAfter(save.busy, saveBtn)

  async function onLoad() {
    const r = await load.run(getNotice)
    if (r) {
      setNotice(r.value)
      setDraft(r.value.text)
    }
  }
  useEffect(() => {
    void onLoad()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  async function onSave() {
    if (!notice) return
    setSaved(false)
    setConflict(false)
    setUncertain(false)
    // 之前讀回的內容（別人的最新內容或寫入後現況）不再代表現況；草稿與 notice.version 不動
    setLatest(null)
    setChecked(false)
    check.clear()
    reload.clear()
    const r = await save.run(async () => {
      try {
        return await saveNotice(draft, notice.version)
      } catch (e) {
        if (e instanceof ApiError && e.reason === 'version_conflict') setConflict(true)
        if (isUncertain(e)) setUncertain(true)
        throw e
      }
    })
    if (r) {
      setNotice(r.value)
      setLatest(null)
      setUncertain(false)
      setSaved(true)
    }
  }

  // 衝突後：抓別人存的最新版本與版本號，只顯示在輸入框外；使用者輸入的 draft 不動，改完再存才會覆蓋
  async function onReloadLatest() {
    const r = await reload.run(getNotice)
    if (r) {
      setNotice(r.value)
      setLatest(r.value.text)
      setChecked(false)
      setConflict(false)
      save.clear()
    }
  }

  // 寫入結果不確定後：讀回目前已存的內容與版本，只顯示在輸入框外；草稿不動，再存會帶這個最新版本
  async function onCheck() {
    const r = await check.run(getNotice)
    if (r) {
      setNotice(r.value)
      setLatest(r.value.text)
      setChecked(true)
    }
  }

  if (!notice) {
    return (
      <div className="space-y-2">
        <h3 className="font-semibold">公司公告（全公司看到同一份）</h3>
        {load.busy && <Busy label="載入中…" />}
        {load.error && (
          <>
            <ErrorText>{load.error}　可以再試一次。</ErrorText>
            <button className="rounded-md border px-4 py-2" onClick={onLoad}>重新載入</button>
          </>
        )}
      </div>
    )
  }

  return (
    <div className="space-y-2">
      <h3 className="font-semibold">公司公告（全公司看到同一份）</h3>
      {notice.can_edit ? (
        <>
          <label htmlFor={id} className="block text-sm text-muted-foreground">
            你是公司管理員，可以修改公告
          </label>
          <textarea
            id={id}
            className={AREA}
            rows={4}
            value={draft}
            disabled={save.busy}
            aria-describedby={draft.length > LIMIT ? counterId : undefined}
            onChange={(e) => { setDraft(e.target.value); setSaved(false) }}
          />
          <Counter text={draft} id={counterId} />
          {latest !== null && checked && <Stored stored={latest} draft={draft} />}
          {latest !== null && !checked && (
            <div className="space-y-1 rounded-md border p-2">
              <p className="text-sm text-muted-foreground">別人剛存的最新內容（你輸入的內容還在上面，再按一次儲存就會覆蓋它）：</p>
              <p className="whitespace-pre-wrap text-sm">{latest || '（空白）'}</p>
            </div>
          )}
          <div className="flex flex-wrap items-center gap-2">
            <button ref={saveBtn} className={PRIMARY} disabled={locked || load.busy || save.busy || reload.busy || check.busy || draft.length > LIMIT} onClick={onSave}>
              儲存公告
            </button>
            {uncertain && (
              <button className={SECONDARY} disabled={check.busy || save.busy || reload.busy} onClick={onCheck}>{CHECK}</button>
            )}
            {conflict && (
              <button className="rounded-md border px-4 py-2 disabled:opacity-50" disabled={reload.busy || save.busy || check.busy} onClick={onReloadLatest}>
                載入最新內容
              </button>
            )}
          </div>
        </>
      ) : (
        <>
          <p className="whitespace-pre-wrap rounded-md border p-2">{notice.text || '目前沒有公告。'}</p>
          <p className="text-sm text-muted-foreground">只有公司管理員可以修改公告，所以這裡沒有編輯功能。需要修改請聯絡公司管理員。</p>
        </>
      )}
      {(save.busy || reload.busy || check.busy) && <Busy label="處理中…" />}
      {saved && <p role="status" className="text-sm">已儲存。</p>}
      {save.error && (
        <ErrorText>{save.error}{conflict ? '　你輸入的內容還在，可以先按「載入最新內容」看對方改了什麼。' : ''}</ErrorText>
      )}
      {reload.error && <ErrorText>{reload.error}　可以再按一次「載入最新內容」。</ErrorText>}
      {check.error && <ErrorText>{check.error}　可以再按一次「{CHECK}」。</ErrorText>}
    </div>
  )
}

export default function Panel({ locked }: { locked: boolean }) {
  return (
    <div className="space-y-6">
      <SettingSection locked={locked} />
      <NoticeSection locked={locked} />
    </div>
  )
}
