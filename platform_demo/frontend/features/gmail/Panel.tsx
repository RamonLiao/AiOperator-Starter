import { useId, useState } from 'react'
import { Busy, ConfirmAction, ErrorText, useTask } from '../../lib/ui'
import { sendMail } from './api'

const SUBJECT_LIMIT = 200
const BODY_LIMIT = 5000
// 與後端 f_gmail.py 的收件人規則一致（後端還有更嚴的檢查）：單一純 ASCII 地址，不收空白、逗號、<>、引號、括號、=?
const TO_RE = /^[A-Za-z0-9!#$%&'*+/=?^_`{|}~.-]{1,64}@[A-Za-z0-9-]+(\.[A-Za-z0-9-]+)+$/
const INPUT = 'w-full rounded-md border bg-background p-2 text-base'

export default function Panel({ locked }: { locked: boolean }) {
  const ids = [useId(), useId(), useId()]
  const [to, setTo] = useState('')
  const [subject, setSubject] = useState('')
  const [body, setBody] = useState('')
  const [sent, setSent] = useState(false)
  const send = useTask()

  // 確認框顯示的與實際送出的取自同一份：只有空白視為沒填，前後空白去掉、\r\n 換成 \n（後端也是這樣處理）
  const mail = { to: to.trim(), subject: subject.trim(), body: body.replace(/\r\n/g, '\n').trim() }
  const toBad = mail.to !== '' && (!TO_RE.test(mail.to) || mail.to.length > 254 || mail.to.includes('=?'))
  const subjectBad = mail.subject.length > SUBJECT_LIMIT
  // 與後端同一條規則：=? 是編碼過的標頭寫法，會讓收件人看到的主旨和確認框不同
  const subjectCoded = mail.subject.includes('=?')
  const bodyBad = mail.body.length > BODY_LIMIT
  const invalid = !mail.to || !mail.subject || !mail.body || toBad || subjectBad || subjectCoded || bodyBad
  const off = locked || send.busy

  const edit = (set: (v: string) => void) => (v: string) => {
    set(v)
    setSent(false)
  }

  async function onSend() {
    setSent(false)
    const r = await send.run(() => sendMail(mail.to, mail.subject, mail.body))
    if (r) {
      setSent(true)
      setTo('')
      setSubject('')
      setBody('')
    }
  }

  return (
    <div className="space-y-3">
      <p className="text-sm text-muted-foreground">
        從你連結的 Google 帳號寄一封純文字信，一次只能寄給一位收件人。需要先到平台的「我的連線」連結 Google。寄件人是你連結的 Google 帳號；這個項目只有寄信權限，讀不到你的信箱與寄件人資料，所以畫面不顯示寄件地址。
      </p>
      <label htmlFor={ids[0]} className="block text-sm">收件人（一位 Email，例如 name@example.com）</label>
      <input id={ids[0]} aria-label="收件人" className={INPUT} value={to} disabled={off} onChange={(e) => edit(setTo)(e.target.value)} />
      {toBad && <p className="text-sm text-destructive">收件人必須是單一個 Email 地址（不支援多位、顯示名稱或中文網域）。請修改後再寄。</p>}
      <label htmlFor={ids[1]} className="block text-sm">主旨（最多 {SUBJECT_LIMIT} 字）</label>
      <input id={ids[1]} aria-label="主旨" className={INPUT} value={subject} disabled={off} onChange={(e) => edit(setSubject)(e.target.value)} />
      {subjectBad && <p className="text-sm text-destructive">主旨最多 {SUBJECT_LIMIT} 字，請縮短後再寄。</p>}
      {subjectCoded && <p className="text-sm text-destructive">主旨不能包含「=?」。請改掉這兩個符號後再寄。</p>}
      <label htmlFor={ids[2]} className="block text-sm">內容（純文字，最多 {BODY_LIMIT} 字，可換行）</label>
      <textarea id={ids[2]} aria-label="內容" className={`${INPUT} min-h-32`} value={body} disabled={off} onChange={(e) => edit(setBody)(e.target.value)} />
      {bodyBad && <p className="text-sm text-destructive">內容最多 {BODY_LIMIT} 字，請縮短後再寄。</p>}
      <ConfirmAction
        label="寄出"
        busyLabel="寄出中…"
        disabled={off || invalid}
        onConfirm={onSend}
        summary={
          <div className="space-y-1">
            <p>這會從你連結的 Google 帳號真的寄出這封信，寄出後無法收回。</p>
            <p className="break-all">收件人：{mail.to}</p>
            <p className="break-words">主旨：{mail.subject}</p>
            <p>內容：</p>
            <p className="whitespace-pre-wrap break-words">{mail.body}</p>
          </div>
        }
      />
      {send.busy && <Busy label="寄出中…" warn />}
      {sent && <p role="status" className="text-sm">已交給 Gmail 寄出。</p>}
      {send.error && <ErrorText>{send.error}</ErrorText>}
    </div>
  )
}
