import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'

vi.mock('./api', async (original) => ({
  // confirmTool、uploadPhoto 用真的：它們只碰 window.aiop，這裡換掉 window.aiop 就能測到
  ...(await original<typeof import('./api')>()),
  send: vi.fn(),
  answer: vi.fn(),
  resume: vi.fn(),
}))

import * as api from './api'
import Page from './Page'

const H = [{ type: 'message', role: 'user', content: 'x' }]
const PENDING = { history: H, reply: '', pending: [{ call_id: 'call_1', summary: '新增記事：買牛奶' }] }

beforeEach(() => {
  vi.mocked(api.send).mockReset()
  vi.mocked(api.answer).mockReset()
  vi.mocked(api.resume).mockReset()
})
afterEach(() => {
  cleanup()
  vi.useRealTimers()
  vi.unstubAllGlobals()
  delete (window as { aiop?: unknown }).aiop
})

const type = (text: string) => fireEvent.change(screen.getByRole('textbox', { name: '訊息' }), { target: { value: text } })
const click = (name: string) => fireEvent.click(screen.getByRole('button', { name }))

it('送出後顯示回覆，下一句帶著上一次的 history', async () => {
  vi.mocked(api.send).mockResolvedValue({ history: H, reply: '週三要開會', pending: [] })
  render(<Page locked={false} />)
  type('我什麼時候開會')
  click('送出')
  await screen.findByText('週三要開會')
  type('還有呢')
  click('送出')
  expect(vi.mocked(api.send).mock.calls[1]).toEqual([H, '還有呢'])
})

it('要寫入時先列出內容，按確認才送出確認', async () => {
  vi.mocked(api.send).mockResolvedValue(PENDING)
  vi.mocked(api.answer).mockResolvedValue({ history: H, reply: '記好了', pending: [] })
  render(<Page locked={false} />)
  type('記買牛奶')
  click('送出')
  await screen.findByText('新增記事：買牛奶')
  expect(api.answer).not.toHaveBeenCalled()
  click('確認')
  await screen.findByText('記好了')
  expect(api.answer).toHaveBeenCalledWith(H, true)
  expect(screen.queryByRole('group', { name: '等待確認' })).toBeNull()
})

it('按取消送出 false', async () => {
  vi.mocked(api.send).mockResolvedValue(PENDING)
  vi.mocked(api.answer).mockResolvedValue({ history: H, reply: '好的，已取消。如果剛才按過確認，請先查一下是否已經寫入。', pending: [] })
  render(<Page locked={false} />)
  type('記買牛奶')
  click('送出')
  await screen.findByText('新增記事：買牛奶')
  click('取消')
  await screen.findByText(/已取消/)
  expect(api.answer).toHaveBeenCalledWith(H, false)
})

it('錯誤用中文顯示在頁內，輸入的內容保留', async () => {
  vi.mocked(api.send).mockRejectedValue(new Error('點數不足，請先儲值後再試。'))
  render(<Page locked={false} />)
  type('hi')
  click('送出')
  expect((await screen.findByRole('alert')).textContent).toBe('點數不足，請先儲值後再試。')
  expect((screen.getByRole('textbox', { name: '訊息' }) as HTMLTextAreaElement).value).toBe('hi')
})

it('locked 時不能送出', () => {
  render(<Page locked />)
  type('hi')
  expect((screen.getByRole('button', { name: '送出' }) as HTMLButtonElement).disabled).toBe(true)
})

// ---- 平台工具：外框跳確認框 ----

const NOT_SURE = '還不確定有沒有完成，請按「繼續」查結果，先不要重新整理。'
const TOO_LONG = '對話太長，請按「新對話」重新開始。如果剛才按過確認，請先查看有沒有完成。'

const reply = (over: Partial<api.ChatReply> = {}): api.ChatReply => ({ history: H, reply: '', pending: [], confirm: null, ...over })
const ask = (n: number) => ({ call_id: `c${n}`, confirm_id: `id${n}` })
const lost = (n: number) => ({ ...ask(n), lost: true })
function aiop(...statuses: string[]) {
  const confirmTool = vi.fn(async () => ({ status: statuses.shift() ?? 'declined' }))
  ;(window as { aiop?: unknown }).aiop = { confirmTool }
  return confirmTool
}
async function say(text: string) {
  render(<Page locked={false} />)
  type(text)
  click('送出')
}

it('兩個要確認的動作依序各問一次；取消、確認都交給後端向平台查', async () => {
  const confirmTool = aiop('declined', 'approved')
  vi.mocked(api.send).mockResolvedValue(reply({ confirm: ask(1) }))
  vi.mocked(api.resume).mockResolvedValueOnce(reply({ confirm: ask(2) })).mockResolvedValueOnce(reply({ reply: '一筆取消、一筆完成' }))
  await say('存兩張名片')
  await screen.findByText('一筆取消、一筆完成')
  expect(confirmTool.mock.calls).toEqual([['id1'], ['id2']])
  expect(vi.mocked(api.resume).mock.calls).toEqual([[H, ask(1)], [H, ask(2)]])
  expect(screen.queryByRole('group', { name: '等待平台確認' })).toBeNull()
})

it('外框忙碌時稍後再叫', async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true })
  const confirmTool = aiop('busy', 'approved')
  vi.mocked(api.send).mockResolvedValue(reply({ confirm: ask(1) }))
  vi.mocked(api.resume).mockResolvedValue(reply({ reply: '好了' }))
  await say('存名片')
  await vi.advanceTimersByTimeAsync(1100)
  await screen.findByText('好了')
  expect(confirmTool).toHaveBeenCalledTimes(2)
})

it('連續 3 次沒同意就停下，不會一直跳框', async () => {
  const confirmTool = aiop()
  vi.mocked(api.send).mockResolvedValue(reply({ confirm: ask(1) }))
  vi.mocked(api.resume).mockResolvedValue(reply({ confirm: ask(1) }))
  await say('存名片')
  await screen.findByRole('group', { name: '等待平台確認' })
  expect(confirmTool).toHaveBeenCalledTimes(3)
})

it('接續失敗留著「繼續」，使用者按了才用同一個編號再查', async () => {
  aiop('approved', 'approved')
  vi.mocked(api.send).mockResolvedValue(reply({ confirm: ask(1) }))
  vi.mocked(api.resume).mockRejectedValueOnce(new Error('服務回應逾時')).mockResolvedValueOnce(reply({ reply: '已存入' }))
  await say('存名片')
  expect((await screen.findByRole('alert')).textContent).toBe(NOT_SURE)
  expect(api.resume).toHaveBeenCalledTimes(1)
  click('繼續')
  await screen.findByText('已存入')
  expect(vi.mocked(api.resume).mock.calls[0]).toEqual([H, ask(1)])
  expect(vi.mocked(api.resume).mock.calls[1]).toEqual([H, lost(1)])      // 續查要告訴後端掉過回應
})

it('重新整理（重新掛載）後什麼都不做', () => {
  const confirmTool = aiop('approved')
  render(<Page locked={false} />)
  expect(confirmTool).not.toHaveBeenCalled()
  expect(api.resume).not.toHaveBeenCalled()
  expect(screen.queryByRole('button', { name: '繼續' })).toBeNull()
})

it('照片先上傳到平台，只把 file_id 交給後端', async () => {
  const upload = vi.fn(async () => ({ file_id: 'f1', name: 'a.jpg', size: 1 }))
  ;(window as { aiop?: unknown }).aiop = { upload }
  vi.mocked(api.send).mockResolvedValue(reply({ reply: '收到' }))
  render(<Page locked={false} />)
  const file = new File(['x'], 'a.jpg', { type: 'image/jpeg' })
  fireEvent.change(screen.getByLabelText(/名片照片/), { target: { files: [file] } })
  type('讀這張')
  click('送出')
  await screen.findByText('收到')
  expect(upload).toHaveBeenCalledWith(file)
  expect(vi.mocked(api.send).mock.calls[0]).toEqual([[], '讀這張', [{ file_id: 'f1', name: 'a.jpg' }]])
})

it('一次選超過 5 張：明白說上限，不默默丟掉，重選之前不能送出', async () => {
  const upload = vi.fn()
  ;(window as { aiop?: unknown }).aiop = { upload }
  render(<Page locked={false} />)
  const files = Array.from({ length: 6 }, (_, i) => new File(['x'], `${i}.jpg`, { type: 'image/jpeg' }))
  fireEvent.change(screen.getByLabelText(/名片照片/), { target: { files } })
  type('讀這些')
  expect(screen.getByRole('alert').textContent).toBe('一次最多 5 張照片，你選了 6 張。請移除多的或重新選擇。')
  expect((screen.getByRole('button', { name: '送出' }) as HTMLButtonElement).disabled).toBe(true)
  fireEvent.change(screen.getByLabelText(/名片照片/), { target: { files: files.slice(0, 5) } })
  expect(screen.queryByRole('alert')).toBeNull()
  expect((screen.getByRole('button', { name: '送出' }) as HTMLButtonElement).disabled).toBe(false)
})

// ---- 上一筆的結果還沒拿到就送新訊息 ----

async function stuck() {
  aiop('approved')
  vi.mocked(api.send).mockResolvedValueOnce(reply({ history: ['h1'], confirm: ask(1) }))
  vi.mocked(api.resume).mockRejectedValueOnce(new Error('服務回應逾時'))
  await say('存名片')
  await screen.findByRole('button', { name: '繼續' })
}

it('先用同一個編號把上一筆查完、顯示結果，再送新訊息', async () => {
  await stuck()
  vi.mocked(api.resume).mockResolvedValueOnce(reply({ history: ['h2'], reply: '上一筆已存入' }))
  vi.mocked(api.send).mockResolvedValueOnce(reply({ reply: '週三開會' }))
  type('我何時開會')
  click('送出')
  await screen.findByText('週三開會')
  expect(vi.mocked(api.resume).mock.calls[1]).toEqual([['h1'], lost(1)])
  expect(vi.mocked(api.send).mock.calls[1]).toEqual([['h2'], '我何時開會'])
  const said = screen.getAllByRole('listitem').map((li) => li.textContent)
  expect(said.findIndex((t) => t?.includes('上一筆已存入'))).toBeLessThan(said.findIndex((t) => t?.includes('我何時開會')))
  expect(screen.queryByRole('group', { name: '等待平台確認' })).toBeNull()
})

it('上一筆查不到結果時，新訊息不送、卡片留著', async () => {
  await stuck()
  vi.mocked(api.resume).mockRejectedValueOnce(new Error('服務回應逾時'))
  type('我何時開會')
  click('送出')
  await screen.findByRole('button', { name: '繼續' })
  expect(api.send).toHaveBeenCalledTimes(1)
  expect((screen.getByRole('textbox', { name: '訊息' }) as HTMLTextAreaElement).value).toBe('我何時開會')
})

it('查完上一筆又冒出下一個要確認的動作：明講沒有執行', async () => {
  await stuck()
  vi.mocked(api.resume).mockResolvedValueOnce(reply({ history: ['h2'], confirm: ask(2) }))
  vi.mocked(api.send).mockResolvedValueOnce(reply({ reply: '好' }))
  type('先聊別的')
  click('送出')
  await screen.findByText('好')
  expect(screen.getByText('還有一個沒確認的動作，這次沒有執行。')).toBeTruthy()
})

// ---- 結果列、照片、首屏 ----

const lines = () => screen.getAllByRole('listitem').map((li) => li.textContent ?? '')
const pick = (...files: File[]) => fireEvent.change(screen.getByLabelText(/名片照片/), { target: { files } })
const photo = (name: string, type = 'image/jpeg', size = 1) => {
  const file = new File(['x'], name, { type })
  Object.defineProperty(file, 'size', { value: size })
  return file
}
const button = (name: string) => screen.getByRole('button', { name }) as HTMLButtonElement

it('平台工具的結果列照後端給的顯示，一個一行、排在小幫手的話前面，當純文字', async () => {
  vi.mocked(api.send).mockResolvedValue(reply({ reply: '都處理好了', notes: ['已取消：存進通訊錄（<b>甲</b>）（沒有執行）', '✓ 已完成：存進通訊錄（乙）'] }))
  await say('存兩張')
  await screen.findByText('都處理好了')
  expect(lines().slice(1)).toEqual(['結果已取消：存進通訊錄（<b>甲</b>）（沒有執行）', '結果✓ 已完成：存進通訊錄（乙）', '小幫手都處理好了'])
})

it('首屏說明這支能做什麼，範例包含名片', () => {
  render(<Page locked={false} />)
  expect(screen.getByText(/也能查名片、存名片、讀名片照片/)).toBeTruthy()
  expect(screen.getByText(/查王小明的電話/)).toBeTruthy()
})

it('選好的照片列出檔名、可移除；只附照片不打字也能送出', async () => {
  const upload = vi.fn(async (f: File) => ({ file_id: f.name, name: f.name, size: 1 }))
  ;(window as { aiop?: unknown }).aiop = { upload }
  vi.mocked(api.send).mockResolvedValue(reply({ reply: '收到' }))
  render(<Page locked={false} />)
  expect(button('送出').disabled).toBe(true)
  pick(photo('a.jpg'), photo('b.png', 'image/png'))
  click('移除 a.jpg')
  expect(screen.queryByText('a.jpg')).toBeNull()
  click('送出')
  await screen.findByText('收到')
  expect(vi.mocked(api.send).mock.calls[0]).toEqual([[], '', [{ file_id: 'b.png', name: 'b.png' }]])
  expect(lines()[0]).toBe('你（附上 1 張照片）')
  expect(screen.queryByText('b.png')).toBeNull()
})

it.each([
  [photo('掃描.pdf', 'application/pdf'), '只支援 JPG、PNG、WEBP（iPhone 的 HEIC 要先轉成 JPG）：掃描.pdf'],
  [photo('大.jpg', 'image/jpeg', 10_000_001), '單張最大 10MB：大.jpg'],
])('不能用的照片說明原因、移除後才能送 %#', (file, message) => {
  render(<Page locked={false} />)
  type('讀這張')
  pick(file)
  expect(screen.getByRole('alert').textContent).toBe(message)
  expect(button('送出').disabled).toBe(true)
  click(`移除 ${file.name}`)
  expect(screen.queryByRole('alert')).toBeNull()
  expect(button('送出').disabled).toBe(false)
})

it('照片合計超過 30MB 也說明', () => {
  render(<Page locked={false} />)
  pick(...[1, 2, 3, 4].map((i) => photo(`${i}.jpg`, 'image/jpeg', 8_000_000)))
  expect(screen.getByRole('alert').textContent).toBe('照片合計最大 30MB，請移除幾張。')
})

// ---- 續查收到 409（工具被停用、清單讀不到…）----

const gone = () => new api.ApiError('沒有等待確認的動作。', 409)
const UNSURE = '上一筆結果不明，請先查看資料有沒有更新'

it('送新訊息時續查收到 409：清掉卡片、說明，新訊息照送', async () => {
  await stuck()
  vi.mocked(api.resume).mockRejectedValueOnce(gone())
  vi.mocked(api.send).mockResolvedValueOnce(reply({ reply: '週三開會' }))
  type('我何時開會')
  click('送出')
  await screen.findByText('週三開會')
  expect(vi.mocked(api.send).mock.calls[1]).toEqual([['h1'], '我何時開會'])
  expect(screen.getByText(UNSURE)).toBeTruthy()
  expect(screen.queryByRole('group', { name: '等待平台確認' })).toBeNull()
  expect(screen.queryByRole('alert')).toBeNull()
})

it('按「繼續」收到 409：清掉卡片並說明', async () => {
  await stuck()
  vi.mocked(api.resume).mockRejectedValueOnce(gone())
  click('繼續')
  await screen.findByText(UNSURE)
  expect(screen.queryByRole('group', { name: '等待平台確認' })).toBeNull()
})

// ---- 確認後那一次請求失敗 ----

it.each([
  ['504', () => new api.ApiError('操作失敗，請稍後再試。', 504)],
  ['斷線', () => new TypeError('Failed to fetch')],
  ['平台外框的錯誤', () => new api.ApiError('上一個動作還在處理中', 429)],
  ['清單暫時讀不到', () => new api.ApiError('暫時讀不到平台工具', 503)],
])('確認後那一次 %s：不能讓人以為沒做，留著「繼續」', async (_, fail) => {
  aiop('approved')
  vi.mocked(api.send).mockResolvedValue(reply({ confirm: ask(1) }))
  vi.mocked(api.resume).mockRejectedValueOnce(fail())
  await say('存名片')
  expect((await screen.findByRole('alert')).textContent).toBe(NOT_SURE)
  expect(screen.getByRole('button', { name: '繼續' })).toBeTruthy()
})

it('對話太長（413）：說明怎麼辦，確認後那一次也一樣', async () => {
  aiop('approved')
  vi.mocked(api.send).mockResolvedValue(reply({ confirm: ask(1) }))
  vi.mocked(api.resume).mockRejectedValueOnce(new api.ApiError(TOO_LONG, 413))
  await say('存名片')
  expect((await screen.findByRole('alert')).textContent).toBe(TOO_LONG)
})

it('413 的回應沒有中文 detail，api 自己給說明', async () => {
  const real = await vi.importActual<typeof import('./api')>('./api')
  vi.stubGlobal('fetch', vi.fn(async () => new Response('<html>413</html>', { status: 413 })))
  try {
    await expect(real.send([], 'x')).rejects.toMatchObject({ message: TOO_LONG, status: 413 })
  } finally {
    vi.unstubAllGlobals()
  }
})

it('續查一直失敗，每次都還帶著 lost；拿到下一個要確認的動作就不帶', async () => {
  aiop('approved', 'approved', 'approved', 'approved')
  vi.mocked(api.send).mockResolvedValue(reply({ confirm: ask(1) }))
  vi.mocked(api.resume)
    .mockRejectedValueOnce(new TypeError('Failed to fetch'))
    .mockRejectedValueOnce(new api.ApiError('暫時讀不到平台工具', 503))
    .mockResolvedValueOnce(reply({ confirm: ask(2) }))
    .mockResolvedValueOnce(reply({ reply: '好了' }))
  await say('存兩張')
  await screen.findByRole('button', { name: '繼續' })
  click('繼續')
  await vi.waitFor(() => expect(api.resume).toHaveBeenCalledTimes(2))
  await screen.findByRole('button', { name: '繼續' })
  click('繼續')
  await screen.findByText('好了')
  expect(vi.mocked(api.resume).mock.calls.map((c) => c[1])).toEqual([ask(1), lost(1), lost(1), ask(2)])
})

// ---- 有沒結果的動作時開新對話 ----

const LEFT_OVER = '上一筆結果不明，請先查看有沒有完成'

it('「繼續」卡還在時按「新對話」：清空後留一行提醒，不默默丟掉那筆', async () => {
  await stuck()
  click('新對話')
  expect(screen.queryByText('存名片')).toBeNull()
  expect(screen.getByText(LEFT_OVER)).toBeTruthy()
  expect(screen.queryByRole('button', { name: '繼續' })).toBeNull()
  vi.mocked(api.send).mockResolvedValueOnce(reply({ reply: '好' }))
  type('你好')
  click('送出')
  await screen.findByText('好')
  expect(vi.mocked(api.send).mock.calls[1]).toEqual([[], '你好'])      // 新對話不帶舊的編號與歷史
  click('新對話')
  expect(screen.queryByText(LEFT_OVER)).toBeNull()
})

it('沒有未確定的動作時，「新對話」就是清空', async () => {
  vi.mocked(api.send).mockResolvedValue(reply({ reply: '週三開會' }))
  await say('我何時開會')
  await screen.findByText('週三開會')
  click('新對話')
  expect(screen.queryAllByRole('listitem')).toHaveLength(0)
})

// ---- 確認後收到的不是平台的回應（入口錯誤頁、外框說結果不明）----

const RESULT_UNKNOWN = '沒有收到完整回應，不確定有沒有執行或扣點。請先查看點數餘額與結果，再決定要不要重試。'
const unknownRes = (status: number) => () => Response.json({ detail: { reason: 'result_unknown', message: RESULT_UNKNOWN } }, { status })
const entryPage = (status: number) => () => new Response('<h1>Bad Gateway</h1>', { status, headers: { 'content-type': 'text/html' } })

// 為什麼重要：兌換那次可能已經執行。說「失敗」或自己重送，使用者就可能做兩次
it.each([
  ['入口的 502 錯誤頁', entryPage(502)],
  ['入口的 504 錯誤頁', entryPage(504)],
  ['外框的 result_unknown', unknownRes(502)],
])('執行那次收到%s：說不確定、不自動重送，「繼續」續查帶 lost', async (_n, res) => {
  const real = await vi.importActual<typeof api>('./api')
  vi.mocked(api.resume).mockImplementation(real.resume)
  const fetched = vi.fn(async (_url: string, _init: RequestInit) => res())
  vi.stubGlobal('fetch', fetched)
  aiop('approved')
  vi.mocked(api.send).mockResolvedValue(reply({ confirm: ask(1) }))
  await say('存名片')
  expect((await screen.findByRole('alert')).textContent).toBe(NOT_SURE)
  expect(fetched).toHaveBeenCalledTimes(1)
  click('繼續')
  await screen.findByRole('button', { name: '繼續' })
  expect(fetched).toHaveBeenCalledTimes(2)
  expect(JSON.parse(String(fetched.mock.calls[1][1].body)).resume).toEqual(lost(1))
})

it('送訊息收到外框的 result_unknown：原樣顯示不確定的說明、不自動重送', async () => {
  const real = await vi.importActual<typeof api>('./api')
  vi.mocked(api.send).mockImplementation(real.send)
  const fetched = vi.fn(async () => unknownRes(504)())
  vi.stubGlobal('fetch', fetched)
  await say('讀名片')
  expect((await screen.findByRole('alert')).textContent).toBe(RESULT_UNKNOWN)
  expect(fetched).toHaveBeenCalledTimes(1)
})
