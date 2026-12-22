import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import {
  ApiError,
  MAX_UPLOAD,
  NAME_MAX,
  describeUploadError,
  discardPending,
  inspectFile,
  keepFile,
  listFiles,
  listPending,
  removeSaved,
  uploadFile,
  uploadSupported,
  type Inspected,
  type PendingFile,
  type SavedFile,
  type Uploaded,
} from './api'
import { Busy, ErrorText } from '../../lib/ui'

const message = (e: unknown) => (e instanceof Error ? e.message : '操作失敗，請稍後再試。')
const isGone = (e: unknown) => e instanceof ApiError && e.status === 404
// 寫入的回應是確定的：404（檔案不在了，onGone 會自己重讀清單）、409（同名已存在，沒有寫入）。其餘（含逾時、5xx、斷線）結果都不確定
const isDefinite = (e: unknown) => e instanceof ApiError && (e.status === 404 || e.status === 409)
const GONE_TEXT = '檔案已不存在，已重新整理清單。'
const CANCELLED = '已取消上傳。如果檔案已經送達，會出現在下方清單，可以直接刪除。'

// 1 MB = 1048576 位元組
function formatSize(n: number): string {
  if (n < 1024) return `${n} 位元組`
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`
  return `${(n / 1024 / 1024).toFixed(1)} MB`
}

function formatTime(iso: string): string {
  const d = new Date(iso)
  return Number.isNaN(d.getTime()) ? iso : d.toLocaleString('zh-TW', { hour12: false })
}

// 已保存的清單依時間新到舊；同一時間用檔名排，順序才固定
function newestFirst(list: SavedFile[]): SavedFile[] {
  const t = (f: SavedFile) => {
    const n = new Date(f.created_at).getTime()
    return Number.isNaN(n) ? 0 : n
  }
  return [...list].sort((a, b) => t(b) - t(a) || (a.path < b.path ? -1 : a.path > b.path ? 1 : 0))
}

type Stage = 'idle' | 'uploading' | 'inspecting' | 'ready'
type Notice = { kind: 'ok' | 'error'; text: string }
type FocusTarget = 'notice' | 'step' | 'upload-error'

const btn = 'rounded-md border px-3 py-2 disabled:opacity-50'
const btnPrimary = 'rounded-md bg-primary px-4 py-2 text-primary-foreground disabled:opacity-50'
const btnDanger = 'rounded-md border border-destructive px-3 py-2 text-destructive disabled:opacity-50'

export default function Panel({ locked }: { locked: boolean }) {
  const supported = uploadSupported()
  const [file, setFile] = useState<File | null>(null)
  const [stage, setStage] = useState<Stage>('idle')
  const [progress, setProgress] = useState({ loaded: 0, total: 0 })
  const [error, setError] = useState('')
  const [quotaFull, setQuotaFull] = useState(false)
  const [uploaded, setUploaded] = useState<Uploaded | null>(null)
  const [info, setInfo] = useState<Inspected | null>(null)
  const [inspectError, setInspectError] = useState('')
  const [name, setName] = useState('')
  const [saveError, setSaveError] = useState('')
  const [notice, setNotice] = useState<Notice | null>(null)
  const [justSaved, setJustSaved] = useState('')
  const [files, setFiles] = useState<SavedFile[]>([])
  const [savedTruncated, setSavedTruncated] = useState(false)
  const [loading, setLoading] = useState(true)
  const [listError, setListError] = useState('')
  const [pending, setPending] = useState<PendingFile[]>([])
  const [pendingTruncated, setPendingTruncated] = useState(false)
  const [pendingError, setPendingError] = useState('')
  const [confirming, setConfirming] = useState('')
  const [busyKeys, setBusyKeys] = useState<string[]>([])
  const abortRef = useRef<AbortController | null>(null)
  const busyRef = useRef(new Set<string>())
  const noticeRef = useRef<HTMLParagraphElement>(null)
  const stepRef = useRef<HTMLParagraphElement>(null)
  const uploadErrRef = useRef<HTMLParagraphElement>(null)
  const cancelRef = useRef<HTMLButtonElement>(null)
  const focusRef = useRef<FocusTarget | null>(null)
  const askBackRef = useRef('')
  // 只採用最新一次的清單回應；步驟二只接受目前這個檔案的讀取結果（先送出的請求可能後回來）
  const savedSeq = useRef(0)
  const pendingSeq = useRef(0)
  const currentId = useRef('')
  // 從按下「上傳」到讀完檔案資訊為止：這段期間晚到的清單保存回應（409）不能改步驟二與階段
  const uploadActive = useRef(false)

  // 動作做完後把焦點移到結果訊息，鍵盤與讀屏使用者不會掉回頁首
  // 用 useLayoutEffect：焦點要和訊息「同一次畫面更新」一起到位。放在一般的 useEffect，訊息已經在 DOM 裡、焦點卻要晚一個工作階段才移過去，
  // 讀屏與測試在這個空檔讀到的焦點還在舊位置（Panel.test 的焦點斷言因此偶發失敗，CPU 吃緊時約 2%）
  const focusLater = (t: FocusTarget) => {
    focusRef.current = t
  }
  useLayoutEffect(() => {
    const t = focusRef.current
    if (!t) return
    const el = { notice: noticeRef, step: stepRef, 'upload-error': uploadErrRef }[t].current
    if (!el) return
    focusRef.current = null
    el.focus()
  })

  // 刪除確認的焦點：打開時放在「取消」（誤按 Enter 不會刪掉）；取消後回到原本的「刪除」鈕
  useLayoutEffect(() => {
    if (confirming) cancelRef.current?.focus()
  }, [confirming])
  // Esc 關閉確認列（同 lib/ui.tsx 的 ConfirmAction）：輸入法組字中不觸發；面板被隱藏（切到別的分頁）不觸發；
  // 刪除進行中（按鈕停用）不收起
  useEffect(() => {
    if (!confirming) return
    const onKey = (e: KeyboardEvent) => {
      if (e.isComposing || e.key !== 'Escape') return
      if (cancelRef.current?.closest('[hidden]') != null) return
      if (busyRef.current.has(confirming)) return
      askBackRef.current = confirming
      setConfirming('')
    }
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  }, [confirming])
  useLayoutEffect(() => {
    const k = askBackRef.current
    if (!k || confirming) return
    askBackRef.current = ''
    Array.from(document.querySelectorAll<HTMLElement>('[data-ask]')).find((el) => el.dataset.ask === k)?.focus()
  })

  // 平台規定同時只能有一個列出請求：兩份清單排成一條佇列依序執行；還沒開始的同一份清單不重複排
  const listChain = useRef<Promise<void>>(Promise.resolve())
  const listQueued = useRef({ saved: false, pending: false })
  const enqueueList = useCallback((kind: 'saved' | 'pending', run: () => Promise<void>) => {
    if (listQueued.current[kind]) return
    listQueued.current[kind] = true
    listChain.current = listChain.current.then(async () => {
      listQueued.current[kind] = false
      await run() // run 內自己接住錯誤，一份失敗不會中斷佇列
    })
  }, [])

  const loadSaved = useCallback(() => {
    enqueueList('saved', async () => {
      const seq = ++savedSeq.current
      setLoading(true)
      setListError('')
      try {
        const r = await listFiles()
        if (seq === savedSeq.current) {
          setFiles(r.files)
          setSavedTruncated(r.truncated)
        }
      } catch (e) {
        if (seq === savedSeq.current) setListError(message(e))
      } finally {
        if (seq === savedSeq.current) setLoading(false)
      }
    })
  }, [enqueueList])

  // 這一區失敗不影響其他功能：只在這一區顯示原因與重試
  const loadPending = useCallback(() => {
    enqueueList('pending', async () => {
      const seq = ++pendingSeq.current
      setPendingError('')
      try {
        const r = await listPending()
        if (seq !== pendingSeq.current) return
        setPending(r.pending)
        setPendingTruncated(r.truncated)
      } catch (e) {
        if (seq === pendingSeq.current) setPendingError(message(e))
      }
    })
  }, [enqueueList])

  useEffect(() => {
    void loadSaved()
    void loadPending()
  }, [loadSaved, loadPending])

  // 元件卸載（重新整理或關閉頁面）時，進行中的上傳一起中止，不讓檔案在背景傳完；切換分頁只是隱藏，上傳會繼續
  useEffect(() => () => abortRef.current?.abort(), [])

  // 同一個 key 同時只送出一次；做完才解除，連點不會重複送出
  async function guarded(key: string, fn: () => Promise<void>) {
    if (busyRef.current.has(key)) return
    busyRef.current.add(key)
    setBusyKeys([...busyRef.current])
    try {
      await fn()
    } finally {
      busyRef.current.delete(key)
      setBusyKeys([...busyRef.current])
      setConfirming((c) => (c === key ? '' : c))     // 確認的那一排留到做完才收起來，處理中看得到它停用
    }
  }
  const isBusy = (key: string) => busyKeys.includes(key)

  function showNotice(n: Notice) {
    setNotice(n)
    focusLater('notice')
  }

  function openStepTwo(up: Uploaded) {
    currentId.current = up.file_id
    setUploaded(up)
  }

  function clearStepTwo() {
    currentId.current = ''
    setUploaded(null)
    setInfo(null)
    setInspectError('')
    setSaveError('')
    setConfirming('')
    setStage('idle')
  }

  // 寫入結果不確定（逾時、5xx、斷線等）：平台那端可能已經做完，重讀兩份清單（排成先後執行）讓畫面與實際一致
  function refreshIfUnsure(e: unknown) {
    if (isDefinite(e)) return
    void loadSaved()
    void loadPending()
  }

  // 檔案已被別的分頁刪除或到期：說明，並重新整理兩份清單
  function onGone(fileId?: string) {
    if (fileId && currentId.current === fileId) clearStepTwo()
    showNotice({ kind: 'error', text: GONE_TEXT })
    void loadSaved()
    void loadPending()
  }

  function onPick(f: File | null) {
    setFile(f)
    setError('')
    setQuotaFull(false)
    clearStepTwo()
    setNotice(null)
    if (f && f.size > MAX_UPLOAD) setError(describeUploadError({ code: 'too_large' }))
    if (f && f.size === 0) setError(describeUploadError({ code: 'empty_file' }))
  }

  async function readInfo(fileId: string) {
    setStage('inspecting')
    setInspectError('')
    try {
      const r = await inspectFile(fileId)
      if (currentId.current !== fileId) return     // 步驟二已經換成別的檔案或已清掉：過期的結果丟棄
      setInfo(r)
    } catch (e) {
      if (currentId.current !== fileId) return
      if (isGone(e)) {
        onGone(fileId)
        return
      }
      setInfo(null)
      setInspectError(message(e))
    }
    setStage('ready')
  }

  async function onUpload() {
    if (!file) return
    setError('')
    setQuotaFull(false)
    setNotice(null)
    clearStepTwo()
    setProgress({ loaded: 0, total: file.size })
    uploadActive.current = true
    setStage('uploading')
    const ac = new AbortController()
    abortRef.current = ac
    let up: Uploaded
    try {
      up = await uploadFile(file, (loaded, total) => setProgress({ loaded, total }), ac.signal)
    } catch (e) {
      const code = (e as { code?: unknown } | null)?.code
      // 使用者自己按「取消上傳」與外框中止（例如頁面被重新載入）是兩回事，說法不同
      if (code === 'quota_exceeded') {
        setQuotaFull(true)       // 訊息依「本人有沒有未保存的檔案」決定，見下方 uploadErrorText
        void loadPending()
      } else {
        if (code === 'aborted' && ac.signal.aborted) {
          // 取消與伺服器收完可能同時發生，頁面無法保證檔案沒送達：照實說，並重讀清單讓送達的檔案看得到、可刪
          setError(CANCELLED)
          void loadPending()
        } else {
          setError(describeUploadError(e))
        }
      }
      setStage('idle')
      uploadActive.current = false
      focusLater('upload-error')
      return
    } finally {
      abortRef.current = null
    }
    openStepTwo(up)
    setName(up.name)
    focusLater('step')
    void loadPending()
    // 檔案已在平台上：用同一個檔案編號讀回大小與指紋，證明讀到的和傳的是同一份
    await readInfo(up.file_id)
    uploadActive.current = false
  }

  const nameLen = Array.from(name.trim()).length
  const nameProblem =
    name.trim() === ''
      ? '檔名不能留空。請輸入要保存的檔名。'
      : nameLen > NAME_MAX
        ? `檔名最多 ${NAME_MAX} 個字，目前 ${nameLen} 個字。請縮短後再保存。`
        : ''

  function afterSaved(path: string) {
    setJustSaved(path)
    showNotice({ kind: 'ok', text: `已保存「${path}」` })
    void loadSaved()
    void loadPending()
  }

  function onSaveStepTwo() {
    if (!uploaded || nameProblem) return
    const up = uploaded
    void guarded('step', async () => {
      setSaveError('')
      try {
        const saved = await keepFile(up.file_id, name.trim())
        clearStepTwo()
        afterSaved(saved.path)
      } catch (e) {
        if (isGone(e)) return onGone(up.file_id)
        setSaveError(message(e))
        focusLater('step')
        refreshIfUnsure(e)
      }
    })
  }

  function onDiscardStepTwo() {
    if (!uploaded) return
    const up = uploaded
    void guarded('step', async () => {
      try {
        await discardPending(up.file_id)
        clearStepTwo()
        showNotice({ kind: 'ok', text: `已刪除「${up.name}」` })
        void loadPending()
      } catch (e) {
        if (isGone(e)) return onGone(up.file_id)
        showNotice({ kind: 'error', text: message(e) })
        refreshIfUnsure(e)
      }
    })
  }

  // 清單裡的「保存」：先用原檔名直接存；同名已存在時，帶到步驟二讓使用者改名
  function onSavePending(p: PendingFile) {
    void guarded('p:' + p.file_id, async () => {
      try {
        afterSaved((await keepFile(p.file_id, p.name)).path)
      } catch (e) {
        if (isGone(e)) return onGone(p.file_id)
        if (e instanceof ApiError && e.status === 409) {
          // 上傳已經開始（或正在讀取檔案資訊）：晚到的 409 不能換掉步驟二與階段，只在上方說明
          if (uploadActive.current) {
            showNotice({ kind: 'error', text: `「${p.name}」${e.message}` })
            return
          }
          openStepTwo({ file_id: p.file_id, name: p.name, size: p.size, expires_at: p.expires_at })
          setName(p.name)
          setSaveError(e.message)
          setNotice(null)
          focusLater('step')
          void readInfo(p.file_id)
          return
        }
        showNotice({ kind: 'error', text: message(e) })
        refreshIfUnsure(e)
      }
    })
  }

  function onDiscardPending(p: PendingFile) {
    void guarded('p:' + p.file_id, async () => {
      try {
        await discardPending(p.file_id)
        showNotice({ kind: 'ok', text: `已刪除「${p.name}」` })
        void loadPending()
      } catch (e) {
        if (isGone(e)) return onGone(p.file_id)
        showNotice({ kind: 'error', text: message(e) })
        refreshIfUnsure(e)
      }
    })
  }

  function onRemoveSaved(f: SavedFile) {
    void guarded('s:' + f.path, async () => {
      try {
        await removeSaved(f.path)
        if (justSaved === f.path) setJustSaved('')
        showNotice({ kind: 'ok', text: `已刪除「${f.path}」` })
        void loadSaved()
      } catch (e) {
        if (isGone(e)) return onGone()
        showNotice({ kind: 'error', text: message(e) })
        refreshIfUnsure(e)
      }
    })
  }

  // 刪除前的確認：頁內元件（沙箱裡沒有 confirm）。第一下只是「詢問」，再按「確定刪除」才送出
  function deleteControls(k: string, label: string, disabled: boolean, onConfirm: () => void, askText = '刪除', warn = '刪除後無法復原。') {
    if (confirming !== k) {
      return (
        <button
          className={btnDanger}
          data-ask={k}
          aria-label={`${askText}「${label}」`}
          disabled={disabled}
          onClick={() => setConfirming(k)}
        >
          {askText}
        </button>
      )
    }
    return (
      <>
        <button className={btnDanger} aria-label={`確定刪除「${label}」`} disabled={disabled} onClick={onConfirm}>
          確定刪除
        </button>
        <button
          ref={cancelRef}
          className={btn}
          aria-label={`取消刪除「${label}」`}
          disabled={disabled}
          onClick={() => {
            askBackRef.current = k
            setConfirming('')
          }}
        >
          取消
        </button>
        <span className="basis-full text-sm">{warn}</span>
      </>
    )
  }

  const visiblePending = pending.filter((p) => p.file_id !== uploaded?.file_id)
  // 額度也可能是同公司別人用滿的：本人有未保存的檔案才指向那一區，否則不指向不存在的區塊
  const uploadErrorText = quotaFull
    ? visiblePending.length > 0 || pendingError
      ? describeUploadError({ code: 'quota_exceeded' })
      : '公司的暫存空間已滿。請稍後再試，或請同事清理他們尚未保存的檔案。'
    : error
  const busy = stage === 'uploading' || stage === 'inspecting'
  // 正在保存或刪除步驟二的檔案時，換檔會讓舊檔的結果出現在新檔旁，所以輸入一併停用
  const stepBusy = isBusy('step')
  // 清單裡未保存的檔案正在保存或刪除時也一樣：這時開始上傳，晚到的保存結果（例如同名 409）會蓋掉上傳中的畫面
  const pendingBusy = busyKeys.some((k) => k.startsWith('p:'))
  const locking = busy || stepBusy || pendingBusy
  const percent = progress.total > 0 ? Math.min(100, Math.floor((progress.loaded / progress.total) * 100)) : 0

  return (
    <div className="space-y-4">
      {!supported && (
        <p role="alert" className="rounded-md border p-3 text-sm text-destructive">
          {describeUploadError({ code: 'unsupported' })}
        </p>
      )}

      <div>
        <button className={btn} disabled={locked} onClick={() => { void loadSaved(); void loadPending() }}>
          重新整理清單
        </button>
      </div>

      {notice && (
        <p
          ref={noticeRef}
          tabIndex={-1}
          role={notice.kind === 'error' ? 'alert' : 'status'}
          className={`break-all rounded-md border p-3 text-sm ${notice.kind === 'error' ? 'text-destructive' : 'border-primary text-primary'}`}
        >
          {notice.text}
        </p>
      )}

      <section className="space-y-3 rounded-lg border p-4">
        <h3 className="font-semibold text-primary">步驟一　上傳檔案</h3>
        <p className="text-sm text-muted-foreground">最大 50 MB。上傳後 3 天內沒有保存，會被自動刪除。</p>
        <input
          type="file"
          className="w-full rounded-md border p-2 text-base"
          aria-label="選擇檔案"
          disabled={locked || locking || !supported}
          onChange={(e) => onPick(e.target.files?.[0] ?? null)}
        />
        <div className="flex flex-wrap gap-2">
          <button
            className={btnPrimary}
            disabled={locked || locking || !supported || !file || file.size === 0 || file.size > MAX_UPLOAD}
            onClick={() => void onUpload()}
          >
            {stage === 'uploading' ? '上傳中…' : '上傳'}
          </button>
          {stage === 'uploading' && (
            <button className={btn} onClick={() => abortRef.current?.abort()}>
              取消上傳
            </button>
          )}
        </div>
        {stage === 'uploading' && (
          <div className="space-y-1">
            <progress className="w-full" max={100} value={percent} aria-label="上傳進度" />
            <p role="status" className="text-sm text-muted-foreground">
              已上傳 {formatSize(progress.loaded)} / {formatSize(progress.total)}（{percent}%）。可以切到別的分頁，上傳會繼續；請不要重新整理或關閉頁面，否則會中止上傳。
            </p>
          </div>
        )}
        {uploadErrorText && (
          <p ref={uploadErrRef} tabIndex={-1} role="alert" className="text-sm text-destructive">
            {uploadErrorText}
          </p>
        )}
      </section>

      {uploaded && (
        <section className="space-y-3 rounded-lg border p-4">
          <h3 className="font-semibold text-primary">步驟二　檔案資訊</h3>
          <p ref={stepRef} tabIndex={-1} role="status" className="text-sm">
            已上傳，還沒保存。3 天後會自動刪除。
          </p>
          {stage === 'inspecting' && <Busy label="讀取檔案資訊中…" />}
          {inspectError && (
            <div className="space-y-2">
              <ErrorText>檔案已上傳，但讀取內容失敗。{inspectError}</ErrorText>
              <button className={btn} disabled={locked || busy} onClick={() => void readInfo(uploaded.file_id)}>
                再讀一次
              </button>
            </div>
          )}
          {info && (
            <dl className="space-y-1 text-sm">
              <div>
                <dt className="inline text-muted-foreground">檔名：</dt>
                <dd className="inline break-all">{uploaded.name}</dd>
              </div>
              <div>
                <dt className="inline text-muted-foreground">大小：</dt>
                <dd className="inline">
                  {formatSize(info.size)}
                  {info.size >= 1024 && `（${info.size} 位元組）`}
                </dd>
              </div>
              <div>
                <dt className="text-muted-foreground">檔案指紋（SHA-256）：</dt>
                <dd>
                  <p className="text-muted-foreground">用來確認檔案內容沒有被改動；內容相同，指紋就相同。</p>
                  <input
                    className="mt-1 w-full rounded-md border p-2 font-mono text-base"
                    readOnly
                    value={info.sha256}
                    aria-label="檔案指紋（SHA-256）"
                    onFocus={(e) => e.currentTarget.select()}
                  />
                </dd>
              </div>
            </dl>
          )}
          <div className="space-y-1">
            <label htmlFor="keep-name" className="block text-sm font-medium">
              保存的檔名
            </label>
            <input
              id="keep-name"
              className="w-full rounded-md border p-2 text-base"
              value={name}
              disabled={stepBusy}
              onChange={(e) => setName(e.target.value)}
              placeholder="例如：報表.pdf"
              aria-describedby={nameProblem ? 'keep-name-problem' : undefined}
              aria-invalid={nameProblem ? true : undefined}
            />
            {nameProblem && (
              <p id="keep-name-problem" className="text-sm text-destructive">
                {nameProblem}
              </p>
            )}
          </div>
          <div className="flex flex-wrap gap-2">
            <button
              className={btnPrimary}
              disabled={locked || stepBusy || stage === 'inspecting' || !!nameProblem}
              onClick={onSaveStepTwo}
            >
              保存
            </button>
            {deleteControls('step', uploaded.name, locked || isBusy('step'), onDiscardStepTwo, '不保存，刪除')}
          </div>
          {saveError && <ErrorText>{saveError}</ErrorText>}
        </section>
      )}

      {(pendingError || visiblePending.length > 0) && (
        <section className="space-y-3 rounded-lg border p-4">
          <h3 className="font-semibold text-primary">尚未保存的檔案</h3>
          {pendingError ? (
            <div className="space-y-2">
              <ErrorText>讀取尚未保存的檔案失敗。{pendingError}</ErrorText>
              <button className={btn} disabled={locked} onClick={() => void loadPending()}>
                重試
              </button>
            </div>
          ) : (
            <>
              <p className="text-sm text-muted-foreground">這些檔案已上傳，但還沒保存。到期後會自動刪除。</p>
              {pendingTruncated && <p className="text-sm text-muted-foreground">只列出最新的 200 筆。</p>}
              <ul className="space-y-3">
                {visiblePending.map((p) => {
                  const k = 'p:' + p.file_id
                  return (
                    <li key={p.file_id} className="space-y-2 rounded-md border p-3">
                      <p className="break-all font-medium">{p.name}</p>
                      <p className="text-sm text-muted-foreground">
                        {formatSize(p.size)}　到期時間：{formatTime(p.expires_at)}
                      </p>
                      <div className="flex flex-wrap gap-2">
                        <button
                          className={btnPrimary}
                          aria-label={`保存「${p.name}」`}
                          disabled={locked || isBusy(k) || locking}
                          onClick={() => onSavePending(p)}
                        >
                          保存
                        </button>
                        {deleteControls(k, p.name, locked || isBusy(k), () => onDiscardPending(p))}
                      </div>
                    </li>
                  )
                })}
              </ul>
            </>
          )}
        </section>
      )}

      <section className="space-y-3 rounded-lg border p-4">
        <h3 className="font-semibold text-primary">已保存的檔案</h3>
        {loading && <Busy label="載入中…" />}
        {!loading && listError && (
          <div className="space-y-2">
            <ErrorText>{listError}</ErrorText>
            <button className={btn} disabled={locked} onClick={() => void loadSaved()}>
              重新載入
            </button>
          </div>
        )}
        {!loading && !listError && savedTruncated && (
          <p className="text-sm text-muted-foreground">檔案太多，只列出 1000 筆，沒有全部顯示。請刪除不需要的檔案後按「重新整理清單」。</p>
        )}
        {!loading && !listError && files.length === 0 && (
          <p className="text-sm text-muted-foreground">還沒有保存的檔案。上傳一個檔案並按「保存」吧。</p>
        )}
        {!loading && !listError && files.length > 0 && (
          <ul className="space-y-3">
            {newestFirst(files).map((f) => {
              const k = 's:' + f.path
              const fresh = f.path === justSaved
              return (
                <li key={f.path} className={`space-y-2 rounded-md border p-3 ${fresh ? 'border-2 border-primary' : ''}`}>
                  <p className="break-all font-medium">
                    {f.path}
                    {fresh && <span className="ml-2 rounded bg-primary px-2 py-0.5 text-xs text-primary-foreground">剛保存</span>}
                  </p>
                  <p className="text-sm text-muted-foreground">
                    {formatSize(f.size)}　建立時間：{formatTime(f.created_at)}
                  </p>
                  <div className="flex flex-wrap gap-2">
                    {deleteControls(k, f.path, locked || isBusy(k), () => onRemoveSaved(f), '刪除', '刪除後無法復原，所有舊版本會一起刪除。')}
                  </div>
                </li>
              )
            })}
          </ul>
        )}
      </section>
    </div>
  )
}
