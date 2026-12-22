import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react'
import { Busy, ConfirmAction, ErrorText, useTask } from '../../lib/ui'
import { ApiError } from '../../api'
import { ACCOUNT_CHANGED, getBot, newRetryKey, pushText, type Bot } from './api'

// 與後端 f_line.py 一致：只收單一使用者 ID（U 開頭、32 位小寫十六進位）；內容最多 500 字（以字元計，不是 UTF-16 長度）
const TO_RE = /^U[0-9a-f]{32}$/
const TEXT_LIMIT = 500
const INPUT = 'w-full rounded-md border bg-background p-2 text-base'

// retry key：以（官方帳號＋收件人＋內容）各記一個。內容是去頭尾空白後實際送出的值。
// 同一份在同一個帳號重送就沿用原來的 key，LINE 才能去重（LINE 的去重不跨帳號，所以換帳號傳一定是新 key；
// 換回原帳號再傳要沿用原 key，改內容再改回來也一樣）。成功送出後，這份收件人＋內容在所有帳號的 key 與提醒都清掉：
// 之後刻意再傳同一則，不能被 LINE 當成重複吃掉。
// LINE 說明 retry key 從第一次使用起 24 小時有效：超過 23 小時就不再沿用（換新 key），也不再承諾去重。
// key 只存在這個畫面的記憶體：重新整理或關閉頁面就忘了。
const KEY_TTL_MS = 23 * 60 * 60 * 1000
type Sent = { to: string; text: string; basicId: string; key: string; since: number }
const slot = (basicId: string, to: string, text: string) => JSON.stringify([basicId, to, text])

// 結果不確定（可能已送出）的紀錄：這則（收件人＋內容）可能已經從哪個官方帳號送出，since＝那個 key 第一次使用的時間。
// 之後官方帳號換了、或 key 已超過期限，確認框要提醒「上一次可能已經送出，再傳一次對方可能收到兩則」。
type Risk = { to: string; text: string; basicId: string; name: string; since: number }

// 後端確定沒送出的：核對官方帳號時就失敗（not_written）、帳號換了、LINE 明確拒絕（400、403、409、429）、平台送出前擋下（503）。
// 其餘（逾時、斷線、500、502、讀不懂的錯誤）都當作可能已送出。
const DEFINITE = new Set([400, 401, 403, 409, 429, 503])
const maybeSent = (e: unknown) => !(e instanceof ApiError) || !(e.reason === 'not_written' || e.reason === ACCOUNT_CHANGED || DEFINITE.has(e.status))

// 目前要提醒的紀錄：這則（收件人與內容都沒變）上一次結果不確定，而且現在的帳號不是當時可能送出的那個，或那個 key 已超過期限。
// 收件人或內容不同時不算（只是隱藏，改回來又會出現）；成功送出才清掉。
// 提醒元件（畫面上顯示什麼）與 onSend（送出前檢查使用者是否看過）共用這一條規則，兩邊才不會各算各的。
function pendingRisks(risks: Risk[], msg: { to: string; text: string }, account: Bot | null, now: number): Risk[] {
  if (!account) return []
  return risks.filter((x) => x.to === msg.to && x.text === msg.text && (x.basicId !== account.basic_id || now - x.since >= KEY_TTL_MS))
}
const riskId = (x: Risk) => slot(x.basicId, x.to, x.text)

// 確認框裡的舊帳號提醒。放在子元件裡：每次打開確認框都重新算（是否超過期限看打開當下的時間）。
// 提醒再傳一次對方可能收到兩則。
// shown：把「這次打開的確認框目前畫面上」的紀錄記下來，供 onSend 核對。每次畫面更新後整組覆寫，不累加；
// 框關掉（取消、確認）時清空。不累加是重點：在別的框看過的提醒，不能抵掉這個框沒看到的。
// 寫入放在沒有依賴陣列的 useLayoutEffect：每次畫面更新都「清掉舊的、寫入新的」，與畫面同一刻到位；
// 不在 render 期間寫（React 開發模式的 StrictMode 會把 effect 跑「執行→清除→再執行」，再執行時要能把值寫回去）。
function EarlierNote({ risks, msg, account, shown }: { risks: Risk[]; msg: { to: string; text: string }; account: Bot | null; shown: { current: Set<string> } }) {
  const hit = pendingRisks(risks, msg, account, Date.now())
  useLayoutEffect(() => {
    shown.current = new Set(hit.map(riskId))
    return () => { shown.current = new Set() }
  })
  if (!account || !hit.length) return null
  return (
    <p className="break-words font-medium">
      注意：上一次可能已經從{hit.map((x) => `「${x.name}（${x.basicId}）」${x.basicId === account.basic_id ? '' : '（舊帳號）'}`).join('、')}送出，再傳一次對方可能收到兩則。
    </p>
  )
}

// 使用者按確認時才發現有提醒沒顯示過（確認框開著的時候跨過了期限）：這次不送，請他重新按「傳送」看過提醒再決定
const NOT_SHOWN = '這則上一次可能已經送出，確認框剛才沒有提醒到，所以這次沒有送出。請重新按「傳送」，看過提醒再決定。'

export default function Panel({ locked }: { locked: boolean }) {
  const ids = [useId(), useId()]
  const [bot, setBot] = useState<Bot | null>(null)
  const [to, setTo] = useState('')
  const [text, setText] = useState('')
  const [sent, setSent] = useState(false)
  const [risks, setRisks] = useState<Risk[]>([])
  const keys = useRef(new Map<string, Sent>())
  const shownRisks = useRef(new Set<string>())
  const [notice, setNotice] = useState('')
  const load = useTask()
  const send = useTask()

  // 確認框顯示的與實際送出的取自同一份：前後空白去掉、\r\n 換成 \n（後端也是這樣處理）
  const msg = { to: to.trim(), text: text.replace(/\r\n/g, '\n').trim() }
  const toBad = msg.to !== '' && !TO_RE.test(msg.to)
  const textBad = [...msg.text].length > TEXT_LIMIT
  const invalid = !msg.to || !msg.text || toBad || textBad
  const off = locked || send.busy

  async function onLoad() {
    setBot(null) // 沒讀到官方帳號就不能傳：確認框要讓使用者核對是從哪個帳號送出
    const r = await load.run(getBot)
    if (r) setBot(r.value)
  }
  useEffect(() => {
    void onLoad()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  // 確認框顯示的與 onConfirm 送出的官方帳號取自同一份（shown）：重讀完成換了帳號，兩邊一起換
  const shown = bot
  const edit = (set: (v: string) => void) => (v: string) => {
    set(v)
    setSent(false)
    setNotice('')
  }

  async function onSend(account: Bot) {
    setSent(false)
    setNotice('')
    const m = msg
    const now = Date.now() // 檢查提醒與決定 key 用同一個時間，兩邊不會對「有沒有過期」得出不同答案
    if (pendingRisks(risks, m, account, now).some((x) => !shownRisks.current.has(riskId(x)))) {
      send.clear()
      setNotice(NOT_SHOWN)
      return
    }
    const k = slot(account.basic_id, m.to, m.text)
    let entry = keys.current.get(k)
    if (!entry || now - entry.since >= KEY_TTL_MS) {
      entry = { to: m.to, text: m.text, basicId: account.basic_id, key: newRetryKey(), since: now }
      keys.current.set(k, entry)
    }
    const { key, since } = entry
    let changed = false
    const r = await send.run(async () => {
      try {
        return await pushText(m.to, m.text, key, account.basic_id)
      } catch (e) {
        if (e instanceof ApiError && e.reason === ACCOUNT_CHANGED) changed = true
        else if (maybeSent(e)) {
          // 同一個帳號已有紀錄就保留最早的時間：舊的那次可能已送出，之後超過期限仍要提醒
          setRisks((all) => {
            const old = all.find((x) => x.basicId === account.basic_id && x.to === m.to && x.text === m.text)
            const rest = all.filter((x) => x !== old)
            return [...rest, { to: m.to, text: m.text, basicId: account.basic_id, name: account.name, since: Math.min(since, old?.since ?? since) }]
          })
        }
        throw e
      }
    })
    if (r) {
      for (const [id, v] of keys.current) if (v.to === m.to && v.text === m.text) keys.current.delete(id)
      setRisks((all) => all.filter((x) => !(x.to === m.to && x.text === m.text)))
      setSent(true)
      setText('')
      void onLoad() // 更新本月則數
    } else if (changed) {
      void onLoad() // 官方帳號換了：重讀新帳號；收件人、內容與錯誤訊息都留在畫面上，使用者核對後重新按傳送
    }
  }

  const quota = bot ? (bot.quota === null ? '沒有上限' : `上限 ${bot.quota} 則`) : ''

  return (
    <div className="space-y-3">
      <p className="text-sm text-muted-foreground">
        需要先到平台的「我的連線」連結 LINE，對方也要先加這個官方帳號為好友。有個人的官方帳號就用個人的，沒有才用公司的（個人的連線失效時，不會改用公司的）。傳送前請核對確認框裡的帳號名稱。
      </p>
      <div className="space-y-1">
        {load.busy && <Busy label="載入中…" />}
        {bot && (
          <>
            <p className="font-medium">{bot.name}</p>
            <p className="text-sm text-muted-foreground">官方帳號 ID：{bot.basic_id}</p>
            <p className="text-sm text-muted-foreground">本月已用 {bot.used} 則／{quota}</p>
          </>
        )}
        {load.error && <ErrorText>{load.error}</ErrorText>}
        <button className="rounded-md border px-3 py-2 disabled:opacity-50" disabled={locked || load.busy || send.busy} onClick={() => void onLoad()}>
          重新載入
        </button>
      </div>
      <label htmlFor={ids[0]} className="block text-sm">收件人 ID（U 開頭、共 33 個字元的 LINE 使用者 ID）</label>
      <input id={ids[0]} aria-label="收件人 ID" className={INPUT} value={to} maxLength={64} disabled={off} onChange={(e) => edit(setTo)(e.target.value)} placeholder="例如：U0123456789abcdef0123456789abcdef" />
      {toBad && <p className="text-sm text-destructive">收件人 ID 要是 U 開頭、共 33 個字元（小寫英文與數字），不支援群組或多人。請修改後再傳。</p>}
      <label htmlFor={ids[1]} className="block text-sm">內容（最多 {TEXT_LIMIT} 字，可換行）</label>
      <textarea id={ids[1]} aria-label="內容" className={`${INPUT} min-h-24`} value={text} disabled={off} onChange={(e) => edit(setText)(e.target.value)} />
      {textBad && <p className="text-sm text-destructive">內容最多 {TEXT_LIMIT} 字，請縮短後再傳。</p>}
      <ConfirmAction
        label="傳送"
        busyLabel="傳送中…"
        disabled={off || !bot || invalid}
        onConfirm={() => (shown ? onSend(shown) : undefined)}
        summary={
          <div className="space-y-1">
            <p>這會用下面這個官方帳號真的傳出這則訊息，傳出後無法收回。</p>
            <p className="break-words">官方帳號：{shown?.name}（ID：{shown?.basic_id}）</p>
            <EarlierNote risks={risks} msg={msg} account={shown} shown={shownRisks} />
            <p className="break-all">收件人：{msg.to}</p>
            <p>內容：</p>
            <p className="whitespace-pre-wrap break-words">{msg.text}</p>
          </div>
        }
      />
      {send.busy && <Busy label="傳送中…" warn />}
      {sent && <p role="status" className="text-sm">已交給 LINE 傳送。</p>}
      {send.error && <ErrorText>{send.error}</ErrorText>}
      {notice && <ErrorText>{notice}</ErrorText>}
    </div>
  )
}
