import { useId, useRef, useState, type ChangeEvent } from 'react'
import { Busy, ErrorText, useTask } from '../../lib/ui'
import { PaidAction } from '../../lib/paid'
import { readImage } from './api'
import { resizeForOcr } from './resize'

type Prepared = { b64: string; mime: 'image/jpeg' }

export default function Panel({ locked }: { locked: boolean }) {
  const id = useId()
  const [image, setImage] = useState<Prepared | null>(null)
  const [text, setText] = useState<string | null>(null)
  const prepare = useTask() // 縮圖：連選兩張時，較早縮完的結果不會蓋掉新的
  const read = useTask()
  const input = useRef<HTMLInputElement>(null)

  async function onPick(e: ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0]
    setImage(null)
    setText(null)
    read.clear() // 舊圖的辨識錯誤不留在新圖旁
    if (!file) return
    const r = await prepare.run(() => resizeForOcr(file))
    if (r) setImage(r.value)
  }

  async function send() {
    if (!image) return
    const r = await read.run(() => readImage(image))
    if (r) setText(r.value)
  }

  // 送出時不清上一次的結果（在平台框按取消要回到原畫面），處理中與失敗時先不顯示
  const shown = read.busy || read.error ? null : text

  return (
    <div className="space-y-3">
      <p className="text-sm text-muted-foreground">選一張圖片辨識文字。大圖會先在瀏覽器縮小；不會顯示預覽。圖片會送到 OpenAI；身分證字號、手機、Email 會先遮罩再回傳。會扣點。</p>
      <label htmlFor={id} className="block text-sm">選擇圖片（JPEG 或 PNG）</label>
      <input
        ref={input}
        id={id}
        type="file"
        accept="image/jpeg,image/png"
        className="block w-full text-base"
        disabled={locked || prepare.busy || read.busy}
        onChange={onPick}
      />
      {prepare.busy && <Busy label="處理圖片中…" />}
      {prepare.error && <ErrorText>{prepare.error}</ErrorText>}
      {image && <p role="status" className="text-sm">圖片已準備好。</p>}
      <PaidAction
        label="辨識文字（會扣點）"
        busyLabel="辨識中…"
        disabled={locked || !image || prepare.busy || read.busy}
        onRun={send}
      />
      {read.busy && <Busy label="辨識中…" />}
      {read.error && <ErrorText>{read.error}</ErrorText>}
      {shown !== null && (shown ? <pre className="whitespace-pre-wrap break-words text-sm">{shown}</pre> : <p role="status" className="text-sm">圖片上沒有辨識到文字。</p>)}
    </div>
  )
}
