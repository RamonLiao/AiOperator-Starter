import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'

// 只換掉「打網路」的函式；錯誤訊息的對照表（describeUploadError）與 ApiError 用真的
vi.mock('./api', async (orig) => ({
  ...(await orig<typeof import('./api')>()),
  uploadFile: vi.fn(),
  uploadSupported: vi.fn(),
  inspectFile: vi.fn(),
  keepFile: vi.fn(),
  listFiles: vi.fn(),
  listPending: vi.fn(),
  discardPending: vi.fn(),
  removeSaved: vi.fn(),
}))

import * as api from './api'
import Page from './Page'

const UP = { file_id: 'fid-1', name: '報表.pdf', size: 3, expires_at: '2026-12-18T00:00:00+00:00' }
const INFO = { size: 3, sha256: 'a'.repeat(64) }
const SAVED = { path: '報表.pdf', size: 3, created_at: '2026-12-15T01:02:03+00:00' }
const PEND = { file_id: 'fid-9', name: '舊檔.xlsx', size: 2048, created_at: '2026-12-15T00:00:00+00:00', expires_at: '2026-12-18T00:00:00+00:00' }
const PEND2 = { ...PEND, file_id: 'fid-8', name: '更舊.txt', size: 5 }
const gone = () => new api.ApiError('找不到這個檔案。', 404)

beforeEach(() => {
  for (const f of [api.uploadFile, api.inspectFile, api.keepFile, api.listFiles, api.listPending, api.discardPending, api.removeSaved]) {
    vi.mocked(f).mockReset()
  }
  vi.mocked(api.uploadSupported).mockReturnValue(true)
  vi.mocked(api.listFiles).mockResolvedValue([])
  vi.mocked(api.listPending).mockResolvedValue({ pending: [], truncated: false })
  vi.mocked(api.uploadFile).mockResolvedValue(UP)
  vi.mocked(api.inspectFile).mockResolvedValue(INFO)
  vi.mocked(api.discardPending).mockResolvedValue({ deleted: 1 })
  vi.mocked(api.removeSaved).mockResolvedValue({ deleted: 1 })
})
afterEach(cleanup)

const pick = (file: File) => fireEvent.change(screen.getByLabelText('選擇檔案'), { target: { files: [file] } })
const uploadBtn = () => screen.getByRole('button', { name: /^上傳$|上傳中…/ }) as HTMLButtonElement
const small = () => new File(['abc'], '報表.pdf', { type: 'application/pdf' })
const btn = (name: string | RegExp) => screen.getByRole('button', { name }) as HTMLButtonElement
const ready = async () => {
  render(<Page locked={false} />)
  await screen.findByText(/還沒有保存的檔案/)
}
const uploadOne = async () => {
  pick(small())
  fireEvent.click(uploadBtn())
  await screen.findByLabelText('檔案指紋（SHA-256）')
}
// 請求先不回，讓測試能在「處理中」檢查畫面
function deferred<T>() {
  let resolve!: (v: T) => void
  const promise = new Promise<T>((res) => {
    resolve = res
  })
  return { promise, resolve }
}

it('載入時先顯示「載入中…」，沒有檔案時顯示提示；沒有未保存的檔案就不顯示那一區', async () => {
  render(<Page locked={false} />)
  expect(screen.getByText('載入中…')).toBeTruthy()
  await screen.findByText(/還沒有保存的檔案/)
  await waitFor(() => expect(api.listPending).toHaveBeenCalled())
  expect(screen.queryByText('尚未保存的檔案')).toBeNull()
})

it('沒有 window.aiop（或回 unsupported）時，頁面有看得懂的提示，選檔與上傳都停用', async () => {
  // 為什麼重要：直接用瀏覽器開頁面（不在預覽或平台的外框裡）時，沒有這個提示只會看到按鈕按了沒反應
  vi.mocked(api.uploadSupported).mockReturnValue(false)
  render(<Page locked={false} />)
  const alert = await screen.findByRole('alert')
  expect(alert.textContent).toMatch(/找不到上傳功能/)
  expect((screen.getByLabelText('選擇檔案') as HTMLInputElement).disabled).toBe(true)
  expect(uploadBtn().disabled).toBe(true)
})

it('選檔後才能按上傳；上傳中顯示進度與百分比，可取消', async () => {
  let report: (l: number, t: number) => void = () => {}
  let signal: AbortSignal | undefined
  vi.mocked(api.uploadFile).mockImplementation((_f, onProgress, sig) => {
    report = onProgress
    signal = sig
    return new Promise(() => {})
  })
  await ready()
  expect(uploadBtn().disabled).toBe(true)
  pick(small())
  expect(uploadBtn().disabled).toBe(false)
  fireEvent.click(uploadBtn())
  expect(screen.getByRole('button', { name: '上傳中…' })).toBeTruthy()
  act(() => report(1, 4))
  expect(screen.getByText(/（25%）/)).toBeTruthy()
  expect((screen.getByLabelText('上傳進度') as HTMLProgressElement).value).toBe(25)
  fireEvent.click(screen.getByRole('button', { name: '取消上傳' }))
  expect(signal!.aborted).toBe(true)
})

// ---- 上傳完成與步驟二 ----

it('上傳完成：明講「已上傳，還沒保存。3 天後會自動刪除。」，旁邊有「保存」「不保存，刪除」，焦點移到這句', async () => {
  // 為什麼重要：測試者上傳後不知道檔案處於什麼狀態，也不知道不保存會怎樣
  await ready()
  await uploadOne()
  const status = screen.getByText('已上傳，還沒保存。3 天後會自動刪除。')
  expect(status.getAttribute('role')).toBe('status')
  expect(document.activeElement).toBe(status)
  expect(btn('保存')).toBeTruthy()
  expect(btn(/不保存，刪除/)).toBeTruthy()
  expect(screen.getByRole('heading', { name: /步驟二/ })).toBeTruthy()
  expect(api.inspectFile).toHaveBeenCalledWith('fid-1')
})

it('步驟二的用字：檔案指紋有一句用途說明，大小附精確位元組數；不出現術語', async () => {
  vi.mocked(api.inspectFile).mockResolvedValue({ size: 1572864, sha256: 'b'.repeat(64) })
  const { container } = render(<Page locked={false} />)
  await screen.findByText(/還沒有保存的檔案/)
  await uploadOne()
  expect(screen.getByText('檔案指紋（SHA-256）：')).toBeTruthy()
  expect(screen.getByText(/用來確認檔案內容沒有被改動/)).toBeTruthy()
  expect(screen.getByText(/1\.5 MB（1572864 位元組）/)).toBeTruthy()
  const text = container.textContent ?? ''
  for (const bad of ['file_id', '暫存配額', '後端', 'MiB']) expect(text).not.toContain(bad)
})

it('上傳成功 → 按保存：顯示「已保存」、焦點移到結果、清單出現並標示「剛保存」', async () => {
  vi.mocked(api.keepFile).mockResolvedValue(SAVED)
  vi.mocked(api.listFiles).mockResolvedValueOnce([]).mockResolvedValue([{ ...SAVED, path: '舊的.txt', created_at: '2026-12-01T00:00:00+00:00' }, SAVED])
  await ready()
  await uploadOne()
  expect((screen.getByLabelText('保存的檔名') as HTMLInputElement).value).toBe('報表.pdf')
  fireEvent.change(screen.getByLabelText('保存的檔名'), { target: { value: '收據.pdf' } })
  fireEvent.click(btn('保存'))
  const ok = await screen.findByText('已保存「報表.pdf」')
  expect(ok.getAttribute('role')).toBe('status')
  expect(api.keepFile).toHaveBeenCalledWith('fid-1', '收據.pdf')
  await waitFor(() => expect(document.activeElement).toBe(ok))
  expect(screen.queryByRole('heading', { name: /步驟二/ })).toBeNull()          // 保存完不留舊的步驟二
  await screen.findByText('剛保存')
  const items = screen.getAllByRole('listitem')
  expect(items.map((li) => li.querySelector('p')!.textContent)).toEqual(['報表.pdf剛保存', '舊的.txt'])   // 新到舊，剛存的有標示
})

it('上傳失敗：用 role="alert" 顯示中文原因與下一步，不顯示英文代碼，焦點移到訊息', async () => {
  vi.mocked(api.uploadFile).mockRejectedValue(Object.assign(new Error('上傳失敗：file_too_big'), { code: 'weird', status: 500 }))
  await ready()
  pick(small())
  fireEvent.click(uploadBtn())
  const alert = await screen.findByRole('alert')
  expect(alert.textContent).toBe('上傳失敗，請稍後再試。')
  expect(document.activeElement).toBe(alert)
  expect(uploadBtn().disabled).toBe(false)           // 可以重試
  expect(api.inspectFile).not.toHaveBeenCalled()
})

it('額度已滿：提示指向「尚未保存的檔案」，並重新載入該區讓它看得到', async () => {
  // 為什麼重要：使用者被擋下時，提示要把人帶到真的能清的地方
  vi.mocked(api.uploadFile).mockRejectedValue(Object.assign(new Error('x'), { code: 'quota_exceeded', status: 413 }))
  render(<Page locked={false} />)
  await screen.findByText(/還沒有保存的檔案/)
  vi.mocked(api.listPending).mockResolvedValue({ pending: [PEND], truncated: false })
  pick(small())
  fireEvent.click(uploadBtn())
  const alert = await screen.findByRole('alert')
  expect(alert.textContent).toMatch(/尚未保存的檔案/)
  expect(alert.textContent).not.toMatch(/暫存配額|quota/)
  await screen.findByRole('heading', { name: '尚未保存的檔案' })
  expect(screen.getByText('舊檔.xlsx')).toBeTruthy()
})

it('使用者按「取消上傳」：顯示「已取消上傳」；外框自己中止（沒按取消）是另一句，且不會卡在上傳中', async () => {
  vi.mocked(api.uploadFile).mockImplementationOnce((_f, _p, sig) => new Promise((_res, rej) => {
    sig!.addEventListener('abort', () => rej(Object.assign(new Error('已中止'), { code: 'aborted', status: 499 })))
  }))
  await ready()
  pick(small())
  fireEvent.click(uploadBtn())
  fireEvent.click(screen.getByRole('button', { name: '取消上傳' }))
  expect((await screen.findByRole('alert')).textContent).toBe('已取消上傳。')

  // 外框中止：頁面沒有叫它停，收到 code aborted
  vi.mocked(api.uploadFile).mockRejectedValueOnce(Object.assign(new Error('已中止'), { code: 'aborted', status: 499 }))
  fireEvent.click(uploadBtn())
  await waitFor(() => expect(screen.getByRole('alert').textContent).toBe('上傳被中斷了，請再試一次。'))
  expect(uploadBtn().textContent).toBe('上傳')          // 不是停在「上傳中…」
  expect(uploadBtn().disabled).toBe(false)
  expect(screen.queryByRole('button', { name: '取消上傳' })).toBeNull()
})

it('超過 50 MB 或空檔：選檔時就擋下，不呼叫上傳；單位一律 MB', async () => {
  await ready()
  const big = new File(['x'], 'big.bin')
  Object.defineProperty(big, 'size', { value: 50 * 1024 * 1024 + 1 })
  pick(big)
  expect((await screen.findByRole('alert')).textContent).toBe('檔案超過 50 MB，請縮小後再試。')
  expect(uploadBtn().disabled).toBe(true)
  pick(new File([], 'empty.txt'))
  expect((await screen.findByRole('alert')).textContent).toMatch(/檔案是空的/)
  expect(uploadBtn().disabled).toBe(true)
  expect(api.uploadFile).not.toHaveBeenCalled()
})

it('讀取失敗：說明「檔案已上傳，但讀取內容失敗」，提供「再讀一次」，不留空的步驟二', async () => {
  vi.mocked(api.inspectFile).mockRejectedValueOnce(new Error('服務暫時無法使用，請稍後再試。')).mockResolvedValue(INFO)
  await ready()
  pick(small())
  fireEvent.click(uploadBtn())
  const alert = await screen.findByRole('alert')
  expect(alert.textContent).toBe('檔案已上傳，但讀取內容失敗。服務暫時無法使用，請稍後再試。')
  expect(screen.queryByLabelText('檔案指紋（SHA-256）')).toBeNull()
  expect(btn('保存').disabled).toBe(false)             // 檔案在，仍可保存或刪除
  fireEvent.click(btn('再讀一次'))
  await screen.findByLabelText('檔案指紋（SHA-256）')
  expect(api.inspectFile).toHaveBeenCalledTimes(2)
  expect(screen.queryByRole('alert')).toBeNull()
  expect(screen.queryByRole('button', { name: '再讀一次' })).toBeNull()
})

it('保存失敗（同名已存在）：在步驟內顯示原句，可改名再按保存', async () => {
  vi.mocked(api.keepFile).mockRejectedValueOnce(new api.ApiError('已經有同名的檔案，請換一個檔名再保存。', 409)).mockResolvedValue(SAVED)
  await ready()
  await uploadOne()
  fireEvent.click(btn('保存'))
  expect((await screen.findByRole('alert')).textContent).toBe('已經有同名的檔案，請換一個檔名再保存。')
  expect(screen.getByLabelText('保存的檔名')).toBeTruthy()
  fireEvent.change(screen.getByLabelText('保存的檔名'), { target: { value: '新名字.pdf' } })
  fireEvent.click(btn('保存'))
  await screen.findByText('已保存「報表.pdf」')
  expect(screen.queryByText('已經有同名的檔案，請換一個檔名再保存。')).toBeNull()
})

it('保存的檔名：有看得見的標籤；留空時說明原因；255 字可存、256 字提示字數且不能存，輸入框不截斷', async () => {
  await ready()
  await uploadOne()
  const input = screen.getByLabelText('保存的檔名') as HTMLInputElement
  expect(screen.getByText('保存的檔名').tagName).toBe('LABEL')
  expect(input.hasAttribute('maxlength')).toBe(false)           // 不悄悄截斷
  fireEvent.change(input, { target: { value: '   ' } })
  expect(screen.getByText('檔名不能留空。請輸入要保存的檔名。')).toBeTruthy()
  expect(btn('保存').disabled).toBe(true)
  fireEvent.change(input, { target: { value: 'x'.repeat(255) } })
  expect(btn('保存').disabled).toBe(false)
  fireEvent.change(input, { target: { value: 'x'.repeat(256) } })
  expect(screen.getByText('檔名最多 255 個字，目前 256 個字。請縮短後再保存。')).toBeTruthy()
  expect(btn('保存').disabled).toBe(true)
  expect(input.value.length).toBe(256)
  expect(api.keepFile).not.toHaveBeenCalled()
})

it('長檔名（200 字、無空白）在步驟二與各清單都可換行', async () => {
  // 為什麼重要：沒有 break-all，長檔名會把 375px 寬的版面撐出橫向捲軸（實際寬度另在瀏覽器量過）
  const long = '長'.repeat(200)
  vi.mocked(api.uploadFile).mockResolvedValue({ ...UP, name: long })
  vi.mocked(api.listFiles).mockResolvedValue([{ ...SAVED, path: long }])
  vi.mocked(api.listPending).mockResolvedValue({ pending: [{ ...PEND, name: long }], truncated: false })
  const { container } = render(<Page locked={false} />)
  await screen.findAllByText(long)
  await uploadOne()
  const hits = Array.from(container.querySelectorAll('p, dd')).filter((el) => el.textContent === long)
  expect(hits.length).toBe(3)         // 步驟二、未保存清單、已保存清單
  for (const el of hits) expect(el.className).toContain('break-all')
})

// ---- 尚未保存的檔案 ----

it('開頁即載入尚未保存的檔案：每筆有檔名、大小、到期時間、保存、刪除', async () => {
  vi.mocked(api.listPending).mockResolvedValue({ pending: [PEND, PEND2], truncated: false })
  render(<Page locked={false} />)
  await screen.findByRole('heading', { name: '尚未保存的檔案' })
  const items = screen.getAllByRole('listitem')
  const first = within(items[0])
  expect(first.getByText('舊檔.xlsx')).toBeTruthy()
  expect(first.getByText(/2\.0 KB/)).toBeTruthy()
  expect(first.getByText(/到期時間：/)).toBeTruthy()
  expect(first.getByRole('button', { name: '保存「舊檔.xlsx」' })).toBeTruthy()
  expect(first.getByRole('button', { name: '刪除「舊檔.xlsx」' })).toBeTruthy()
  expect(items[1].textContent).toContain('更舊.txt')           // 順序照平台給的（新到舊）
})

it('超過 200 筆時說明只列出最新的', async () => {
  vi.mocked(api.listPending).mockResolvedValue({ pending: [PEND], truncated: true })
  render(<Page locked={false} />)
  await screen.findByText('只列出最新的 200 筆。')
})

it('未保存清單載入失敗：該區顯示原因與「重試」，其他功能照常可用', async () => {
  // 為什麼重要：這一區壞了不能拖垮上傳與已保存清單
  vi.mocked(api.listPending).mockRejectedValueOnce(new Error('服務暫時無法使用，請稍後再試。')).mockResolvedValue({ pending: [PEND], truncated: false })
  vi.mocked(api.listFiles).mockResolvedValue([SAVED])
  render(<Page locked={false} />)
  const alert = await screen.findByRole('alert')
  expect(alert.textContent).toBe('讀取尚未保存的檔案失敗。服務暫時無法使用，請稍後再試。')
  await screen.findByText('報表.pdf')                                   // 已保存清單照常
  expect((screen.getByLabelText('選擇檔案') as HTMLInputElement).disabled).toBe(false)
  fireEvent.click(btn('重試'))
  await screen.findByText('舊檔.xlsx')
  expect(screen.queryByRole('alert')).toBeNull()
})

it('清單裡按「保存」：用原檔名直接保存，成功後清單與結果更新', async () => {
  vi.mocked(api.listPending).mockResolvedValueOnce({ pending: [PEND], truncated: false }).mockResolvedValue({ pending: [], truncated: false })
  vi.mocked(api.keepFile).mockResolvedValue({ ...SAVED, path: '舊檔.xlsx' })
  render(<Page locked={false} />)
  fireEvent.click(await screen.findByRole('button', { name: '保存「舊檔.xlsx」' }))
  const ok = await screen.findByText('已保存「舊檔.xlsx」')
  expect(api.keepFile).toHaveBeenCalledWith('fid-9', '舊檔.xlsx')
  await waitFor(() => expect(screen.queryByRole('heading', { name: '尚未保存的檔案' })).toBeNull())
  expect(document.activeElement).toBe(ok)
})

it('清單裡保存遇到同名：帶到步驟二，保留原檔名與原因，讓使用者改名', async () => {
  vi.mocked(api.listPending).mockResolvedValue({ pending: [PEND], truncated: false })
  vi.mocked(api.keepFile).mockRejectedValue(new api.ApiError('已經有同名的檔案，請換一個檔名再保存。', 409))
  render(<Page locked={false} />)
  fireEvent.click(await screen.findByRole('button', { name: '保存「舊檔.xlsx」' }))
  await screen.findByRole('heading', { name: /步驟二/ })
  expect((screen.getByLabelText('保存的檔名') as HTMLInputElement).value).toBe('舊檔.xlsx')
  expect(screen.getByRole('alert').textContent).toBe('已經有同名的檔案，請換一個檔名再保存。')
  expect(api.inspectFile).toHaveBeenCalledWith('fid-9')
  expect(screen.queryByRole('button', { name: '保存「舊檔.xlsx」' })).toBeNull()     // 不在清單重複出現
})

// ---- 刪除與確認 ----

it('刪除未保存的檔案要確認一次：第一下只是詢問，按「確定刪除」才送出；取消不送、焦點回到「刪除」', async () => {
  // 為什麼重要：刪除不可復原，一次誤點不能就刪掉
  vi.mocked(api.listPending).mockResolvedValueOnce({ pending: [PEND], truncated: false }).mockResolvedValue({ pending: [], truncated: false })
  render(<Page locked={false} />)
  const del = await screen.findByRole('button', { name: '刪除「舊檔.xlsx」' })
  fireEvent.click(del)
  expect(api.discardPending).not.toHaveBeenCalled()
  expect(document.activeElement).toBe(screen.getByRole('button', { name: '取消刪除「舊檔.xlsx」' }))
  fireEvent.click(screen.getByRole('button', { name: '取消刪除「舊檔.xlsx」' }))
  expect(api.discardPending).not.toHaveBeenCalled()
  expect(screen.queryByRole('button', { name: /確定刪除/ })).toBeNull()
  expect(document.activeElement).toBe(screen.getByRole('button', { name: '刪除「舊檔.xlsx」' }))
  fireEvent.click(screen.getByRole('button', { name: '刪除「舊檔.xlsx」' }))
  fireEvent.click(screen.getByRole('button', { name: '確定刪除「舊檔.xlsx」' }))
  const ok = await screen.findByText('已刪除「舊檔.xlsx」')
  expect(api.discardPending).toHaveBeenCalledTimes(1)
  expect(api.discardPending).toHaveBeenCalledWith('fid-9')
  await waitFor(() => expect(document.activeElement).toBe(ok))
})

it('刪除已保存的檔案要確認一次，確定後送出並更新清單，焦點移到結果', async () => {
  vi.mocked(api.listFiles).mockResolvedValueOnce([SAVED]).mockResolvedValue([])
  render(<Page locked={false} />)
  fireEvent.click(await screen.findByRole('button', { name: '刪除「報表.pdf」' }))
  expect(api.removeSaved).not.toHaveBeenCalled()
  fireEvent.click(screen.getByRole('button', { name: '確定刪除「報表.pdf」' }))
  const ok = await screen.findByText('已刪除「報表.pdf」')
  expect(api.removeSaved).toHaveBeenCalledTimes(1)
  expect(api.removeSaved).toHaveBeenCalledWith('報表.pdf')
  await waitFor(() => expect(document.activeElement).toBe(ok))
  await screen.findByText(/還沒有保存的檔案/)
})

it('步驟二的「不保存，刪除」也要確認；刪除後步驟二消失', async () => {
  await ready()
  await uploadOne()
  fireEvent.click(btn(/不保存，刪除/))
  expect(api.discardPending).not.toHaveBeenCalled()
  fireEvent.click(btn(/確定刪除/))
  await screen.findByText('已刪除「報表.pdf」')
  expect(api.discardPending).toHaveBeenCalledTimes(1)
  expect(api.discardPending).toHaveBeenCalledWith('fid-1')
  expect(screen.queryByRole('heading', { name: /步驟二/ })).toBeNull()
})

it('連點「確定刪除」只送出一次，處理中該列的按鈕停用', async () => {
  // 為什麼重要：連點重複送出會讓第二次得到「檔案已不存在」，使用者以為出錯
  const d = deferred<{ deleted: number }>()
  vi.mocked(api.removeSaved).mockReturnValue(d.promise)
  vi.mocked(api.listFiles).mockResolvedValue([SAVED, { ...SAVED, path: '別的.txt' }])
  render(<Page locked={false} />)
  fireEvent.click(await screen.findByRole('button', { name: '刪除「報表.pdf」' }))
  const sure = screen.getByRole('button', { name: '確定刪除「報表.pdf」' })
  fireEvent.click(sure)
  fireEvent.click(sure)
  fireEvent.click(sure)
  expect(api.removeSaved).toHaveBeenCalledTimes(1)
  expect((screen.getByRole('button', { name: '確定刪除「報表.pdf」' }) as HTMLButtonElement).disabled).toBe(true)
  expect((screen.getByRole('button', { name: '取消刪除「報表.pdf」' }) as HTMLButtonElement).disabled).toBe(true)
  expect((screen.getByRole('button', { name: '刪除「別的.txt」' }) as HTMLButtonElement).disabled).toBe(false)   // 別列不受影響
  await act(async () => d.resolve({ deleted: 1 }))
  expect(api.removeSaved).toHaveBeenCalledTimes(1)
})

it('同一瞬間連按兩次（畫面還來不及停用按鈕）也只送出一次', async () => {
  // 為什麼重要：停用按鈕靠重新繪製；兩次點擊在同一個事件迴圈內到達時，只有程式內的鎖擋得住
  const d = deferred<{ deleted: number }>()
  vi.mocked(api.removeSaved).mockReturnValue(d.promise)
  vi.mocked(api.listFiles).mockResolvedValue([SAVED])
  render(<Page locked={false} />)
  fireEvent.click(await screen.findByRole('button', { name: '刪除「報表.pdf」' }))
  const sure = screen.getByRole('button', { name: '確定刪除「報表.pdf」' })
  act(() => {
    sure.click()
    sure.click()
  })
  expect(api.removeSaved).toHaveBeenCalledTimes(1)
  await act(async () => d.resolve({ deleted: 1 }))
})

it('連點未保存清單的「保存」只送出一次，該列按鈕停用', async () => {
  const d = deferred<typeof SAVED>()
  vi.mocked(api.keepFile).mockReturnValue(d.promise)
  vi.mocked(api.listPending).mockResolvedValue({ pending: [PEND], truncated: false })
  render(<Page locked={false} />)
  const save = await screen.findByRole('button', { name: '保存「舊檔.xlsx」' })
  fireEvent.click(save)
  fireEvent.click(save)
  expect(api.keepFile).toHaveBeenCalledTimes(1)
  expect((save as HTMLButtonElement).disabled).toBe(true)
  expect((screen.getByRole('button', { name: '刪除「舊檔.xlsx」' }) as HTMLButtonElement).disabled).toBe(true)
  await act(async () => d.resolve(SAVED))
})

it('檔案已被別的分頁刪除或到期（404）：說明「檔案已不存在」並重新整理清單', async () => {
  // 為什麼重要：舊畫面上的檔案按下去回 404，使用者要知道是檔案不在了，不是自己操作錯
  vi.mocked(api.listFiles).mockResolvedValue([SAVED])
  vi.mocked(api.listPending).mockResolvedValue({ pending: [PEND], truncated: false })
  vi.mocked(api.discardPending).mockRejectedValue(gone())
  render(<Page locked={false} />)
  fireEvent.click(await screen.findByRole('button', { name: '刪除「舊檔.xlsx」' }))
  const savedCalls = vi.mocked(api.listFiles).mock.calls.length
  const pendingCalls = vi.mocked(api.listPending).mock.calls.length
  fireEvent.click(screen.getByRole('button', { name: '確定刪除「舊檔.xlsx」' }))
  const alert = await screen.findByRole('alert')
  expect(alert.textContent).toBe('檔案已不存在，已重新整理清單。')
  await waitFor(() => {
    expect(vi.mocked(api.listFiles).mock.calls.length).toBe(savedCalls + 1)
    expect(vi.mocked(api.listPending).mock.calls.length).toBe(pendingCalls + 1)
  })
})

it('保存或刪除已保存檔案時回 404 同樣說「檔案已不存在」', async () => {
  vi.mocked(api.listFiles).mockResolvedValue([SAVED])
  vi.mocked(api.removeSaved).mockRejectedValue(gone())
  render(<Page locked={false} />)
  fireEvent.click(await screen.findByRole('button', { name: '刪除「報表.pdf」' }))
  fireEvent.click(screen.getByRole('button', { name: '確定刪除「報表.pdf」' }))
  expect((await screen.findByRole('alert')).textContent).toBe('檔案已不存在，已重新整理清單。')

  vi.mocked(api.keepFile).mockRejectedValue(gone())
  await uploadOne()
  fireEvent.click(btn('保存'))
  await waitFor(() => expect(screen.queryByRole('heading', { name: /步驟二/ })).toBeNull())
  expect(screen.getByRole('alert').textContent).toBe('檔案已不存在，已重新整理清單。')
})

it('已保存的清單依時間新到舊', async () => {
  vi.mocked(api.listFiles).mockResolvedValue([
    { ...SAVED, path: 'old.txt', created_at: '2026-12-01T00:00:00+00:00' },
    { ...SAVED, path: 'new.txt', created_at: '2026-12-15T00:00:00+00:00' },
    { ...SAVED, path: 'mid.txt', created_at: '2026-12-10T00:00:00+00:00' },
  ])
  render(<Page locked={false} />)
  await screen.findByText('new.txt')
  expect(screen.getAllByRole('listitem').map((li) => li.querySelector('p')!.textContent)).toEqual(['new.txt', 'mid.txt', 'old.txt'])
})

it('清單載入失敗：顯示原因，按「重新載入」再讀一次', async () => {
  vi.mocked(api.listFiles).mockRejectedValueOnce(new Error('服務暫時無法使用，請稍後再試。')).mockResolvedValue([SAVED])
  render(<Page locked={false} />)
  expect((await screen.findByRole('alert')).textContent).toBe('服務暫時無法使用，請稍後再試。')
  fireEvent.click(btn('重新載入'))
  await screen.findByText('報表.pdf')
  expect(screen.queryByRole('alert')).toBeNull()
})

it('locked 為真時所有會送出的控制項都停用', async () => {
  vi.mocked(api.listFiles).mockResolvedValue([SAVED])
  vi.mocked(api.listPending).mockResolvedValue({ pending: [PEND], truncated: false })
  render(<Page locked={true} />)
  await screen.findByText('報表.pdf')
  await screen.findByText('舊檔.xlsx')
  expect((screen.getByLabelText('選擇檔案') as HTMLInputElement).disabled).toBe(true)
  expect(uploadBtn().disabled).toBe(true)
  const row = screen.getAllByRole('button', { name: /保存「|刪除「/ })
  expect(row.length).toBe(3)
  for (const b of row) expect((b as HTMLButtonElement).disabled).toBe(true)
})

it('離開頁面時中止進行中的上傳', async () => {
  let signal: AbortSignal | undefined
  vi.mocked(api.uploadFile).mockImplementation((_f, _p, sig) => {
    signal = sig
    return new Promise(() => {})
  })
  const { unmount } = render(<Page locked={false} />)
  await screen.findByText(/還沒有保存的檔案/)
  pick(small())
  fireEvent.click(uploadBtn())
  expect(signal!.aborted).toBe(false)
  unmount()
  expect(signal!.aborted).toBe(true)
})

// ---- 審查補強：亂序回應、讀取 404、額度滿的指引 ----

it('上傳後讀取檔案資訊得到 404：清掉步驟二、回到可上傳、說「檔案已不存在」並重新整理未保存清單', async () => {
  // 為什麼重要：舊版這裡卡在「讀取中」，選檔、上傳、保存全部停用，只能重新整理頁面
  vi.mocked(api.inspectFile).mockRejectedValue(gone())
  await ready()
  const before = vi.mocked(api.listPending).mock.calls.length
  pick(small())
  fireEvent.click(uploadBtn())
  expect((await screen.findByRole('alert')).textContent).toBe('檔案已不存在，已重新整理清單。')
  expect(screen.queryByRole('heading', { name: /步驟二/ })).toBeNull()
  expect((screen.getByLabelText('選擇檔案') as HTMLInputElement).disabled).toBe(false)
  expect(uploadBtn().disabled).toBe(false)
  expect(vi.mocked(api.listPending).mock.calls.length).toBeGreaterThan(before + 1)   // 上傳後一次、404 後再一次
})

it('讀取還在進行時刪掉檔案：晚到的讀取結果（成功或失敗）一律丟棄，不改動已清空的步驟二', async () => {
  const slow = deferred<typeof INFO>()
  vi.mocked(api.inspectFile).mockReturnValueOnce(slow.promise)
  await ready()
  pick(small())
  fireEvent.click(uploadBtn())
  await screen.findByRole('heading', { name: /步驟二/ })
  fireEvent.click(btn(/不保存，刪除/))
  fireEvent.click(btn(/確定刪除/))
  await screen.findByText('已刪除「報表.pdf」')
  expect(screen.queryByRole('heading', { name: /步驟二/ })).toBeNull()
  await act(async () => slow.resolve(INFO))
  expect(screen.queryByRole('heading', { name: /步驟二/ })).toBeNull()
  expect(screen.queryByLabelText('檔案指紋（SHA-256）')).toBeNull()
  expect(uploadBtn().disabled).toBe(false)
})

it('讀取失敗晚到也丟棄；且不影響下一次上傳', async () => {
  const slow = { reject: (_e: unknown) => {} }
  vi.mocked(api.inspectFile).mockReturnValueOnce(new Promise((_r, rej) => { slow.reject = rej }))
  await ready()
  pick(small())
  fireEvent.click(uploadBtn())
  await screen.findByRole('heading', { name: /步驟二/ })
  fireEvent.click(btn(/不保存，刪除/))
  fireEvent.click(btn(/確定刪除/))
  await screen.findByText('已刪除「報表.pdf」')
  vi.mocked(api.uploadFile).mockResolvedValue({ ...UP, file_id: 'fid-2' })
  await uploadOne()                                   // 第二次上傳，讀取成功
  await act(async () => slow.reject(new Error('舊的讀取失敗')))
  expect(screen.queryByText(/舊的讀取失敗/)).toBeNull()
  expect(screen.getByLabelText('檔案指紋（SHA-256）')).toBeTruthy()
})

it('已保存清單：舊的回應晚到不會讓剛變動的清單倒退，失敗回應也一樣', async () => {
  // 為什麼重要：先送出的請求可能後回來，直接採用會讓剛刪掉的列復活
  const a = deferred<typeof SAVED[]>()
  let rejectA = (_e: unknown) => {}
  vi.mocked(api.listFiles)
    .mockReturnValueOnce(a.promise)
    .mockResolvedValue([])
  vi.mocked(api.keepFile).mockResolvedValue(SAVED)
  render(<Page locked={false} />)
  pick(small())
  fireEvent.click(uploadBtn())
  await screen.findByLabelText('檔案指紋（SHA-256）')
  fireEvent.click(btn('保存'))
  await screen.findByText('已保存「報表.pdf」')
  await screen.findByText(/還沒有保存的檔案/)          // 較新的回應（空清單）已採用
  await act(async () => a.resolve([SAVED]))            // 較舊的回應才到
  expect(screen.queryByText('剛保存')).toBeNull()
  expect(screen.getByText(/還沒有保存的檔案/)).toBeTruthy()
  void rejectA
})

it('已保存清單：舊的失敗回應晚到，不會蓋掉較新的成功結果', async () => {
  let rejectA = (_e: unknown) => {}
  vi.mocked(api.listFiles)
    .mockReturnValueOnce(new Promise((_r, rej) => { rejectA = rej }))
    .mockResolvedValue([])
  vi.mocked(api.keepFile).mockResolvedValue(SAVED)
  render(<Page locked={false} />)
  pick(small())
  fireEvent.click(uploadBtn())
  await screen.findByLabelText('檔案指紋（SHA-256）')
  fireEvent.click(btn('保存'))
  await screen.findByText(/還沒有保存的檔案/)
  await act(async () => rejectA(new Error('舊的失敗')))
  expect(screen.queryByText('舊的失敗')).toBeNull()
  expect(screen.getByText(/還沒有保存的檔案/)).toBeTruthy()
})

it('未保存清單：舊的回應（成功或失敗）晚到都不採用', async () => {
  const a = deferred<{ pending: typeof PEND[]; truncated: boolean }>()
  vi.mocked(api.listPending).mockReturnValueOnce(a.promise).mockResolvedValue({ pending: [], truncated: false })
  const { unmount } = render(<Page locked={false} />)
  pick(small())
  fireEvent.click(uploadBtn())                         // 上傳完成會再載入一次（較新）
  await screen.findByLabelText('檔案指紋（SHA-256）')
  await act(async () => a.resolve({ pending: [PEND], truncated: false }))
  expect(screen.queryByRole('heading', { name: '尚未保存的檔案' })).toBeNull()
  unmount()
  cleanup()

  let rej = (_e: unknown) => {}
  vi.mocked(api.listPending).mockReset()
  vi.mocked(api.listPending).mockReturnValueOnce(new Promise((_r, r) => { rej = r })).mockResolvedValue({ pending: [], truncated: false })
  render(<Page locked={false} />)
  pick(small())
  fireEvent.click(uploadBtn())
  await screen.findByLabelText('檔案指紋（SHA-256）')
  await act(async () => rej(new Error('舊的失敗')))
  expect(screen.queryByText(/舊的失敗/)).toBeNull()
})

it('額度已滿而本人沒有未保存的檔案（是同公司別人用滿的）：不指向不存在的區塊，改說公司的暫存空間已滿', async () => {
  vi.mocked(api.uploadFile).mockRejectedValue(Object.assign(new Error('x'), { code: 'quota_exceeded', status: 413 }))
  await ready()
  pick(small())
  fireEvent.click(uploadBtn())
  const alert = await screen.findByRole('alert')
  await waitFor(() => expect(vi.mocked(api.listPending).mock.calls.length).toBeGreaterThan(1))
  expect(alert.textContent).toBe('公司的暫存空間已滿。請稍後再試，或請同事清理他們尚未保存的檔案。')
  expect(screen.queryByRole('heading', { name: '尚未保存的檔案' })).toBeNull()
})

it('舊檔案的讀取結果晚到，不會填進下一次上傳還在讀取中的步驟二', async () => {
  const a = deferred<typeof INFO>()
  const b = deferred<typeof INFO>()
  vi.mocked(api.inspectFile).mockReturnValueOnce(a.promise).mockReturnValueOnce(b.promise)
  await ready()
  pick(small())
  fireEvent.click(uploadBtn())
  await screen.findByRole('heading', { name: /步驟二/ })
  fireEvent.click(btn(/不保存，刪除/))
  fireEvent.click(btn(/確定刪除/))
  await screen.findByText('已刪除「報表.pdf」')
  vi.mocked(api.uploadFile).mockResolvedValue({ ...UP, file_id: 'fid-2' })
  pick(small())
  fireEvent.click(uploadBtn())
  await screen.findByText('讀取檔案資訊中…')
  await act(async () => a.resolve({ size: 3, sha256: 'c'.repeat(64) }))     // 舊檔案的結果先到
  expect(screen.queryByLabelText('檔案指紋（SHA-256）')).toBeNull()
  expect(screen.getByText('讀取檔案資訊中…')).toBeTruthy()
  await act(async () => b.resolve(INFO))
  expect((screen.getByLabelText('檔案指紋（SHA-256）') as HTMLInputElement).value).toBe(INFO.sha256)
})
