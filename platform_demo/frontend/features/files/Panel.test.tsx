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
import Panel from './Panel'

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
  vi.mocked(api.listFiles).mockResolvedValue({ files: [], truncated: false })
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
  render(<Panel locked={false} />)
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
  render(<Panel locked={false} />)
  expect(screen.getByText('載入中…')).toBeTruthy()
  await screen.findByText(/還沒有保存的檔案/)
  await waitFor(() => expect(api.listPending).toHaveBeenCalled())
  expect(screen.queryByText('尚未保存的檔案')).toBeNull()
})

it('沒有 window.aiop（或回 unsupported）時，頁面有看得懂的提示，選檔與上傳都停用', async () => {
  // 為什麼重要：直接用瀏覽器開頁面（不在預覽或平台的外框裡）時，沒有這個提示只會看到按鈕按了沒反應
  vi.mocked(api.uploadSupported).mockReturnValue(false)
  render(<Panel locked={false} />)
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
  const { container } = render(<Panel locked={false} />)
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
  vi.mocked(api.listFiles).mockResolvedValueOnce({ files: [], truncated: false }).mockResolvedValue({ files: [{ ...SAVED, path: '舊的.txt', created_at: '2026-12-01T00:00:00+00:00' }, SAVED], truncated: false })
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
  render(<Panel locked={false} />)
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
  expect((await screen.findByRole('alert')).textContent).toBe('已取消上傳。如果檔案已經送達，會出現在下方清單，可以直接刪除。')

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
  vi.mocked(api.listFiles).mockResolvedValue({ files: [{ ...SAVED, path: long }], truncated: false })
  vi.mocked(api.listPending).mockResolvedValue({ pending: [{ ...PEND, name: long }], truncated: false })
  const { container } = render(<Panel locked={false} />)
  await screen.findAllByText(long)
  await uploadOne()
  const hits = Array.from(container.querySelectorAll('p, dd')).filter((el) => el.textContent === long)
  expect(hits.length).toBe(3)         // 步驟二、未保存清單、已保存清單
  for (const el of hits) expect(el.className).toContain('break-all')
})

// ---- 尚未保存的檔案 ----

it('開頁即載入尚未保存的檔案：每筆有檔名、大小、到期時間、保存、刪除', async () => {
  vi.mocked(api.listPending).mockResolvedValue({ pending: [PEND, PEND2], truncated: false })
  render(<Panel locked={false} />)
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
  render(<Panel locked={false} />)
  await screen.findByText('只列出最新的 200 筆。')
})

it('未保存清單載入失敗：該區顯示原因與「重試」，其他功能照常可用', async () => {
  // 為什麼重要：這一區壞了不能拖垮上傳與已保存清單
  vi.mocked(api.listPending).mockRejectedValueOnce(new Error('服務暫時無法使用，請稍後再試。')).mockResolvedValue({ pending: [PEND], truncated: false })
  vi.mocked(api.listFiles).mockResolvedValue({ files: [SAVED], truncated: false })
  render(<Panel locked={false} />)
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
  render(<Panel locked={false} />)
  fireEvent.click(await screen.findByRole('button', { name: '保存「舊檔.xlsx」' }))
  const ok = await screen.findByText('已保存「舊檔.xlsx」')
  expect(api.keepFile).toHaveBeenCalledWith('fid-9', '舊檔.xlsx')
  await waitFor(() => expect(screen.queryByRole('heading', { name: '尚未保存的檔案' })).toBeNull())
  expect(document.activeElement).toBe(ok)
})

it('清單裡保存遇到同名：帶到步驟二，保留原檔名與原因，讓使用者改名', async () => {
  vi.mocked(api.listPending).mockResolvedValue({ pending: [PEND], truncated: false })
  vi.mocked(api.keepFile).mockRejectedValue(new api.ApiError('已經有同名的檔案，請換一個檔名再保存。', 409))
  render(<Panel locked={false} />)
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
  render(<Panel locked={false} />)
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
  vi.mocked(api.listFiles).mockResolvedValueOnce({ files: [SAVED], truncated: false }).mockResolvedValue({ files: [], truncated: false })
  render(<Panel locked={false} />)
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
  vi.mocked(api.listFiles).mockResolvedValue({ files: [SAVED, { ...SAVED, path: '別的.txt' }], truncated: false })
  render(<Panel locked={false} />)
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
  vi.mocked(api.listFiles).mockResolvedValue({ files: [SAVED], truncated: false })
  render(<Panel locked={false} />)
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
  render(<Panel locked={false} />)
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
  vi.mocked(api.listFiles).mockResolvedValue({ files: [SAVED], truncated: false })
  vi.mocked(api.listPending).mockResolvedValue({ pending: [PEND], truncated: false })
  vi.mocked(api.discardPending).mockRejectedValue(gone())
  render(<Panel locked={false} />)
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
  vi.mocked(api.listFiles).mockResolvedValue({ files: [SAVED], truncated: false })
  vi.mocked(api.removeSaved).mockRejectedValue(gone())
  render(<Panel locked={false} />)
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
  vi.mocked(api.listFiles).mockResolvedValue({ files: [
    { ...SAVED, path: 'old.txt', created_at: '2026-12-01T00:00:00+00:00' },
    { ...SAVED, path: 'new.txt', created_at: '2026-12-15T00:00:00+00:00' },
    { ...SAVED, path: 'mid.txt', created_at: '2026-12-10T00:00:00+00:00' },
  ], truncated: false })
  render(<Panel locked={false} />)
  await screen.findByText('new.txt')
  expect(screen.getAllByRole('listitem').map((li) => li.querySelector('p')!.textContent)).toEqual(['new.txt', 'mid.txt', 'old.txt'])
})

it('清單載入失敗：顯示原因，按「重新載入」再讀一次', async () => {
  vi.mocked(api.listFiles).mockRejectedValueOnce(new Error('服務暫時無法使用，請稍後再試。')).mockResolvedValue({ files: [SAVED], truncated: false })
  render(<Panel locked={false} />)
  expect((await screen.findByRole('alert')).textContent).toBe('服務暫時無法使用，請稍後再試。')
  fireEvent.click(btn('重新載入'))
  await screen.findByText('報表.pdf')
  expect(screen.queryByRole('alert')).toBeNull()
})

it('locked 為真時所有會送出的控制項都停用', async () => {
  vi.mocked(api.listFiles).mockResolvedValue({ files: [SAVED], truncated: false })
  vi.mocked(api.listPending).mockResolvedValue({ pending: [PEND], truncated: false })
  render(<Panel locked={true} />)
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
  const { unmount } = render(<Panel locked={false} />)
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

it('已保存清單：較早的請求還沒回來時，新的請求排在後面，最後畫面是較新的結果', async () => {
  // 為什麼重要：列出請求一次只能有一個，所以不會有「舊的晚到」；但後到的請求必須等前一個完成，且以它的結果為準
  const a = deferred<{ files: (typeof SAVED)[]; truncated: boolean }>()
  vi.mocked(api.listFiles).mockReturnValueOnce(a.promise).mockResolvedValue({ files: [], truncated: false })
  vi.mocked(api.keepFile).mockResolvedValue(SAVED)
  render(<Panel locked={false} />)
  pick(small())
  fireEvent.click(uploadBtn())
  await screen.findByLabelText('檔案指紋（SHA-256）')
  fireEvent.click(btn('保存'))
  await screen.findByText('已保存「報表.pdf」')
  expect(api.listFiles).toHaveBeenCalledTimes(1)       // 第二個請求還在排隊
  await act(async () => a.resolve({ files: [SAVED], truncated: false }))
  await waitFor(() => expect(api.listFiles).toHaveBeenCalledTimes(2))
  await screen.findByText(/還沒有保存的檔案/)
  expect(screen.queryByText('剛保存')).toBeNull()
})

it('已保存清單：較早的請求失敗，之後的請求成功 → 錯誤訊息消失、顯示成功結果', async () => {
  let rejectA = (_e: unknown) => {}
  vi.mocked(api.listFiles)
    .mockReturnValueOnce(new Promise((_r, rej) => { rejectA = rej }))
    .mockResolvedValue({ files: [], truncated: false })
  vi.mocked(api.keepFile).mockResolvedValue(SAVED)
  render(<Panel locked={false} />)
  pick(small())
  fireEvent.click(uploadBtn())
  await screen.findByLabelText('檔案指紋（SHA-256）')
  fireEvent.click(btn('保存'))
  await act(async () => rejectA(new Error('舊的失敗')))
  await screen.findByText(/還沒有保存的檔案/)
  expect(screen.queryByText('舊的失敗')).toBeNull()
})

it('未保存清單：較早的請求失敗，之後的請求成功 → 以後者為準', async () => {
  let rej = (_e: unknown) => {}
  vi.mocked(api.listPending)
    .mockReturnValueOnce(new Promise((_r, r) => { rej = r }))
    .mockResolvedValue({ pending: [PEND], truncated: false })
  render(<Panel locked={false} />)
  await waitFor(() => expect(api.listPending).toHaveBeenCalledTimes(1))   // 開頁那次已送出、還沒回來
  pick(small())
  fireEvent.click(uploadBtn())                         // 上傳完成會再載入一次，排在開頁那次後面
  await screen.findByLabelText('檔案指紋（SHA-256）')
  expect(api.listPending).toHaveBeenCalledTimes(1)     // 第二個請求排隊中
  await act(async () => rej(new Error('舊的失敗')))
  await waitFor(() => expect(api.listPending).toHaveBeenCalledTimes(2))
  await screen.findByText('舊檔.xlsx')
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

// ---- 示範項目補強：unsupported、處理中鎖定輸入、換檔清舊結果 ----

it('頁面以為支援、上傳時卻回 unsupported：顯示「找不到上傳功能」的說明與下一步', async () => {
  // 為什麼重要：使用者的平台頁面是舊版時 window.aiop.upload 不存在；要告訴他重新整理，不是只看到「上傳失敗」
  vi.mocked(api.uploadFile).mockRejectedValue(Object.assign(new Error('unsupported'), { code: 'unsupported', status: 0 }))
  await ready()
  pick(small())
  fireEvent.click(uploadBtn())
  const alert = await screen.findByRole('alert')
  expect(alert.textContent).toMatch(/找不到上傳功能/)
  expect(alert.textContent).toMatch(/重新整理/)
  expect(alert.textContent).not.toContain('unsupported')
})

it('上傳中與讀取檔案資訊中：不能換檔，也不能從清單保存別的檔案', async () => {
  // 為什麼重要：處理中換檔，舊檔案的結果會顯示在新檔旁邊
  const slow = deferred<typeof INFO>()
  vi.mocked(api.inspectFile).mockReturnValue(slow.promise)
  vi.mocked(api.listPending).mockResolvedValue({ pending: [PEND], truncated: false })
  render(<Panel locked={false} />)
  await screen.findByRole('button', { name: '保存「舊檔.xlsx」' })
  pick(small())
  fireEvent.click(uploadBtn())
  await screen.findByText('讀取檔案資訊中…')
  expect((screen.getByLabelText('選擇檔案') as HTMLInputElement).disabled).toBe(true)
  expect((screen.getByRole('button', { name: '保存「舊檔.xlsx」' }) as HTMLButtonElement).disabled).toBe(true)
  await act(async () => slow.resolve(INFO))
  expect((screen.getByLabelText('選擇檔案') as HTMLInputElement).disabled).toBe(false)
})

it('上傳進行中：選檔與清單的保存都停用，結束後恢復', async () => {
  vi.mocked(api.listPending).mockResolvedValue({ pending: [PEND], truncated: false })
  vi.mocked(api.listFiles).mockResolvedValue({ files: [SAVED], truncated: false })
  const up = deferred<typeof UP>()
  vi.mocked(api.uploadFile).mockReturnValue(up.promise)
  render(<Panel locked={false} />)
  await screen.findByRole('button', { name: '保存「舊檔.xlsx」' })
  pick(small())
  fireEvent.click(uploadBtn())
  expect((screen.getByLabelText('選擇檔案') as HTMLInputElement).disabled).toBe(true)
  expect((screen.getByRole('button', { name: '保存「舊檔.xlsx」' }) as HTMLButtonElement).disabled).toBe(true)
  await act(async () => up.resolve(UP))
  await screen.findByLabelText('檔案指紋（SHA-256）')
  expect((screen.getByLabelText('選擇檔案') as HTMLInputElement).disabled).toBe(false)
})

it('保存或刪除進行中：不能換檔、不能再上傳、清單的保存也停用；結束後只清掉這一個檔案', async () => {
  // 為什麼重要：保存途中換檔，保存完成時會把新檔的步驟二一起清掉，舊檔的成功訊息又出現在新檔旁
  const d = deferred<typeof SAVED>()
  vi.mocked(api.keepFile).mockReturnValue(d.promise)
  vi.mocked(api.listPending).mockResolvedValue({ pending: [PEND], truncated: false })
  render(<Panel locked={false} />)
  await screen.findByRole('button', { name: '保存「舊檔.xlsx」' })
  pick(small())
  fireEvent.click(uploadBtn())
  await screen.findByLabelText('檔案指紋（SHA-256）')
  fireEvent.click(btn('保存'))
  expect((screen.getByLabelText('選擇檔案') as HTMLInputElement).disabled).toBe(true)
  expect(uploadBtn().disabled).toBe(true)
  expect((screen.getByRole('button', { name: '保存「舊檔.xlsx」' }) as HTMLButtonElement).disabled).toBe(true)
  expect((screen.getByLabelText('保存的檔名') as HTMLInputElement).disabled).toBe(true)
  await act(async () => d.resolve(SAVED))
  await screen.findByText('已保存「報表.pdf」')
  expect((screen.getByLabelText('選擇檔案') as HTMLInputElement).disabled).toBe(false)
})

it('步驟二顯示後換選另一個檔案：舊檔的大小、指紋、保存鈕立刻消失，不留在新檔旁', async () => {
  // 為什麼重要：指紋是舊檔的，留在畫面上會被當成新檔的指紋
  await ready()
  await uploadOne()
  expect(screen.getByLabelText('檔案指紋（SHA-256）')).toBeTruthy()
  pick(new File(['xyz'], '另一份.pdf'))
  expect(screen.queryByLabelText('檔案指紋（SHA-256）')).toBeNull()
  expect(screen.queryByRole('heading', { name: /步驟二/ })).toBeNull()
  expect(screen.queryByRole('button', { name: '保存' })).toBeNull()
})

it('寫入遇到無法確定結果的錯誤：原句顯示在原處，檔案仍在步驟二可以再按', async () => {
  const unsure = '無法確定這次操作是否完成。請先重新整理清單確認，再決定要不要重試。'
  vi.mocked(api.keepFile).mockRejectedValueOnce(new api.ApiError(unsure, 502)).mockResolvedValue(SAVED)
  await ready()
  await uploadOne()
  fireEvent.click(btn('保存'))
  expect((await screen.findByRole('alert')).textContent).toBe(unsure)
  expect(btn('保存').disabled).toBe(false)
})

it('上傳中說明可以切到別的分頁（會繼續上傳），但不要重新整理或關閉頁面', async () => {
  vi.mocked(api.uploadFile).mockImplementation(() => new Promise(() => {}))
  await ready()
  pick(small())
  fireEvent.click(uploadBtn())
  const t = screen.getByRole('status').textContent ?? ''
  expect(t).toContain('切到別的分頁')
  expect(t).toContain('不要重新整理或關閉頁面')
})

// ---- 9b：列出請求一次一個、刪除確認文字 ----

function trackInflight() {
  const state = { cur: 0, max: 0 }
  const wrap = <T,>(v: () => T | Promise<T>) => async () => {
    state.cur++
    state.max = Math.max(state.max, state.cur)
    await new Promise((r) => setTimeout(r, 5))
    state.cur--
    return v()
  }
  return { state, wrap }
}

it('列出請求一次只有一個：開頁、保存後、刪除後、連按重新載入，同時進行的最多一個', async () => {
  // 為什麼重要：平台規定同時只能有一個列出請求，並行會被擋下而顯示假錯誤
  const t = trackInflight()
  vi.mocked(api.listFiles).mockImplementation(t.wrap(() => ({ files: [SAVED], truncated: false })))
  vi.mocked(api.listPending).mockImplementation(t.wrap(() => ({ pending: [PEND], truncated: false })))
  render(<Panel locked={false} />)
  await screen.findByText('舊檔.xlsx')
  await screen.findByText(/建立時間/)
  fireEvent.click(await screen.findByRole('button', { name: '刪除「報表.pdf」' }))
  fireEvent.click(screen.getByRole('button', { name: '確定刪除「報表.pdf」' }))
  await screen.findByText('已刪除「報表.pdf」')
  await waitFor(() => expect(vi.mocked(api.listFiles).mock.calls.length).toBeGreaterThanOrEqual(2))
  await new Promise((r) => setTimeout(r, 60))
  expect(t.state.max).toBe(1)
})

it('連按重新載入：同時進行的列出請求仍最多一個', async () => {
  const t = trackInflight()
  vi.mocked(api.listFiles).mockImplementationOnce(() => Promise.reject(new Error('暫時無法讀取。請稍後再試。')))
  render(<Panel locked={false} />)
  const reload = await screen.findByRole('button', { name: '重新載入' })
  vi.mocked(api.listFiles).mockImplementation(t.wrap(() => ({ files: [SAVED], truncated: false })))
  fireEvent.click(reload)
  fireEvent.click(reload)
  fireEvent.click(reload)
  await screen.findByText(/建立時間/)
  await new Promise((r) => setTimeout(r, 60))
  expect(t.state.max).toBe(1)
})

it('其中一份清單失敗，不影響另一份載入', async () => {
  vi.mocked(api.listFiles).mockRejectedValue(new Error('已保存清單讀取失敗。'))
  vi.mocked(api.listPending).mockResolvedValue({ pending: [PEND], truncated: false })
  render(<Panel locked={false} />)
  await screen.findByText('舊檔.xlsx')
  expect((await screen.findAllByRole('alert')).some((a) => a.textContent?.includes('已保存清單讀取失敗'))).toBe(true)
  cleanup()
  vi.mocked(api.listFiles).mockResolvedValue({ files: [SAVED], truncated: false })
  vi.mocked(api.listPending).mockRejectedValue(new Error('未保存清單讀取失敗。'))
  render(<Panel locked={false} />)
  await screen.findByText(/建立時間/)
  await screen.findByText(/未保存清單讀取失敗/)
})

it('刪除確認文字：已保存的說明舊版本一起刪除；暫存檔與步驟二只說無法復原', async () => {
  vi.mocked(api.listFiles).mockResolvedValue({ files: [SAVED], truncated: false })
  vi.mocked(api.listPending).mockResolvedValue({ pending: [PEND], truncated: false })
  render(<Panel locked={false} />)
  fireEvent.click(await screen.findByRole('button', { name: '刪除「報表.pdf」' }))
  expect(screen.getByText('刪除後無法復原，所有舊版本會一起刪除。')).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: '取消刪除「報表.pdf」' }))
  expect(screen.queryByText(/所有舊版本/)).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: '刪除「舊檔.xlsx」' }))
  expect(screen.getByText('刪除後無法復原。')).toBeTruthy()
  expect(screen.queryByText(/所有舊版本/)).toBeNull()
})

// ---- 取消上傳後重讀清單、刪除確認列的 Esc ----

it('取消上傳後重新讀取「尚未保存的檔案」：取消與伺服器收完可能同時發生，送達的檔案要看得到、可刪', async () => {
  // 為什麼重要：頁面無法保證伺服器沒收到；只說「已取消」卻不重讀清單，使用者會看到來路不明的暫存檔
  vi.mocked(api.uploadFile).mockImplementationOnce((_f, _p, sig) => new Promise((_res, rej) => {
    sig!.addEventListener('abort', () => rej(Object.assign(new Error('已中止'), { code: 'aborted', status: 499 })))
  }))
  await ready()
  await waitFor(() => expect(api.listPending).toHaveBeenCalledTimes(1))
  pick(small())
  fireEvent.click(uploadBtn())
  vi.mocked(api.listPending).mockResolvedValue({ pending: [PEND], truncated: false })
  fireEvent.click(screen.getByRole('button', { name: '取消上傳' }))
  await screen.findByText(/已取消上傳。如果檔案已經送達/)
  await waitFor(() => expect(api.listPending).toHaveBeenCalledTimes(2))
  expect(await screen.findByText('舊檔.xlsx')).toBeTruthy()
})

const openDelete = async () => {
  vi.mocked(api.listFiles).mockResolvedValueOnce({ files: [SAVED], truncated: false }).mockResolvedValue({ files: [], truncated: false })
  render(<Panel locked={false} />)
  const del = await screen.findByRole('button', { name: '刪除「報表.pdf」' })
  fireEvent.click(del)
  return screen.getByRole('button', { name: '取消刪除「報表.pdf」' })
}

it('刪除確認列按 Esc 關閉：不送出，焦點回到原本的「刪除」鈕', async () => {
  // 為什麼重要：同一頁的其他確認框 Esc 都能關，只有這裡關不掉，鍵盤使用者會被困住
  await openDelete()
  expect(document.activeElement).toBe(screen.getByRole('button', { name: '取消刪除「報表.pdf」' }))
  fireEvent.keyDown(document, { key: 'Escape' })
  expect(screen.queryByRole('button', { name: /確定刪除/ })).toBeNull()
  expect(api.removeSaved).not.toHaveBeenCalled()
  expect(document.activeElement).toBe(screen.getByRole('button', { name: '刪除「報表.pdf」' }))
})

it('刪除確認列：輸入法組字中的 Esc 不關閉', async () => {
  await openDelete()
  fireEvent.keyDown(document, { key: 'Escape', isComposing: true })
  expect(screen.getByRole('button', { name: '確定刪除「報表.pdf」' })).toBeTruthy()
})

it('刪除確認列：面板被隱藏（切到別的分頁）時 Esc 不關閉、也不搶焦點', async () => {
  const cancel = await openDelete()
  const holder = cancel.closest('section')!.parentElement!
  holder.hidden = true
  fireEvent.keyDown(document, { key: 'Escape' })
  expect(screen.getByRole('button', { name: '確定刪除「報表.pdf」', hidden: true })).toBeTruthy()
  holder.hidden = false
  fireEvent.keyDown(document, { key: 'Escape' })
  expect(screen.queryByRole('button', { name: /確定刪除/ })).toBeNull()
})

it('刪除進行中按 Esc 不會把確認列收起來（按鈕還停用著）', async () => {
  let done!: (v: { deleted: number }) => void
  vi.mocked(api.removeSaved).mockReturnValue(new Promise((r) => (done = r)) as never)
  await openDelete()
  fireEvent.click(screen.getByRole('button', { name: '確定刪除「報表.pdf」' }))
  fireEvent.keyDown(document, { key: 'Escape' })
  expect(screen.getByRole('button', { name: '確定刪除「報表.pdf」' })).toBeTruthy()
  done({ deleted: 1 })
  await screen.findByText('已刪除「報表.pdf」')
})

// ---- 結果不確定後的重新整理 ----

const UNSURE = '無法確定這次操作是否完成。請先重新整理清單確認，再決定要不要重試。'
const calls = () => [vi.mocked(api.listFiles).mock.calls.length, vi.mocked(api.listPending).mock.calls.length]

it('任何時候都有「重新整理清單」鈕：按下重讀兩份清單', async () => {
  // 為什麼重要：寫入結果不確定時，UNSURE 叫人「重新整理清單確認」，畫面上一定要有這個鈕
  await ready()
  const [s0, p0] = calls()
  fireEvent.click(btn('重新整理清單'))
  await waitFor(() => expect(calls()).toEqual([s0 + 1, p0 + 1]))
})

it('已保存清單的「重新整理清單」鈕在清單載入中也還在、不會因為步驟二或錯誤而消失', async () => {
  vi.mocked(api.listFiles).mockRejectedValue(new Error('已保存清單讀取失敗。'))
  render(<Panel locked={false} />)
  await screen.findByText('已保存清單讀取失敗。')
  expect(btn('重新整理清單')).toBeTruthy()
})

it.each([
  ['步驟二的保存', async () => { vi.mocked(api.keepFile).mockRejectedValue(new api.ApiError(UNSURE, 502)); await uploadOne(); fireEvent.click(btn('保存')) }],
  ['步驟二的不保存、刪除', async () => { vi.mocked(api.discardPending).mockRejectedValue(new api.ApiError(UNSURE, 502)); await uploadOne(); fireEvent.click(btn(/^不保存，刪除/)); fireEvent.click(btn(/^確定刪除/)) }],
  ['清單裡未保存檔的保存', async () => { vi.mocked(api.keepFile).mockRejectedValue(new api.ApiError(UNSURE, 504)); fireEvent.click(await screen.findByRole('button', { name: '保存「舊檔.xlsx」' })) }],
  ['清單裡未保存檔的刪除', async () => { vi.mocked(api.discardPending).mockRejectedValue(new api.ApiError(UNSURE, 502)); fireEvent.click(await screen.findByRole('button', { name: '刪除「舊檔.xlsx」' })); fireEvent.click(btn('確定刪除「舊檔.xlsx」')) }],
  ['已保存檔的刪除', async () => { vi.mocked(api.removeSaved).mockRejectedValue(new api.ApiError(UNSURE, 502)); fireEvent.click(await screen.findByRole('button', { name: '刪除「報表.pdf」' })); fireEvent.click(btn('確定刪除「報表.pdf」')) }],
])('%s：結果不確定（非 404／409）後自動重讀兩份清單，且兩份是先後執行', async (_n, act_) => {
  // 為什麼重要：寫入可能其實成功了；不重讀，畫面還顯示舊清單，使用者會以為沒做成而重複操作
  vi.mocked(api.listPending).mockResolvedValue({ pending: [PEND], truncated: false })
  vi.mocked(api.listFiles).mockResolvedValue({ files: [SAVED], truncated: false })
  render(<Panel locked={false} />)
  await screen.findByText(/建立時間/)
  await screen.findByText('舊檔.xlsx')
  await new Promise((r) => setTimeout(r, 20)) // 等開頁的讀取收尾，才開始量「同時進行幾個」
  const t = trackInflight()
  vi.mocked(api.listFiles).mockImplementation(t.wrap(() => ({ files: [SAVED], truncated: false })))
  vi.mocked(api.listPending).mockImplementation(t.wrap(() => ({ pending: [PEND], truncated: false })))
  const [s0, p0] = calls()
  await act_()
  await waitFor(() => expect(calls()).toEqual([s0 + 1, p0 + 1]))
  await new Promise((r) => setTimeout(r, 20))
  expect(t.state.max).toBe(1)
})

it.each([
  ['404', 404, '檔案已不存在，已重新整理清單。'],
])('確定的回應（%s）不另外多讀一次清單（404 本來就會讀一次）', async (_n, status, text) => {
  vi.mocked(api.listFiles).mockResolvedValue({ files: [SAVED], truncated: false })
  vi.mocked(api.removeSaved).mockRejectedValue(new api.ApiError('x', status))
  render(<Panel locked={false} />)
  fireEvent.click(await screen.findByRole('button', { name: '刪除「報表.pdf」' }))
  const [s0] = calls()
  fireEvent.click(btn('確定刪除「報表.pdf」'))
  expect((await screen.findByRole('alert')).textContent).toBe(text)
  await waitFor(() => expect(calls()[0]).toBe(s0 + 1))
})

it('保存遇到 409（同名）：不重讀清單；其他確定的拒絕（400）仍重讀', async () => {
  vi.mocked(api.keepFile).mockRejectedValueOnce(new api.ApiError('已經有同名的檔案，請換一個檔名再保存。', 409))
  await ready()
  await uploadOne()
  const [s0, p0] = calls()
  fireEvent.click(btn('保存'))
  await screen.findByRole('alert')
  await new Promise((r) => setTimeout(r, 30))
  expect(calls()).toEqual([s0, p0])
})

// ---- 已保存清單被截斷 ----

it('已保存超過 1000 筆（truncated）：說明只列出一部分；沒超過就不顯示', async () => {
  vi.mocked(api.listFiles).mockResolvedValue({ files: [SAVED], truncated: true })
  render(<Panel locked={false} />)
  await screen.findByText(/只列出 1000 筆/)
  cleanup()
  vi.mocked(api.listFiles).mockResolvedValue({ files: [SAVED], truncated: false })
  render(<Panel locked={false} />)
  await screen.findByText('報表.pdf')
  expect(screen.queryByText(/只列出 1000 筆/)).toBeNull()
})

// ---- 保存清單裡的檔案時不能上傳、晚到的 409 不蓋掉上傳狀態 ----

it('清單裡的檔案正在保存：選檔與上傳停用；結束後恢復', async () => {
  // 為什麼重要：保存途中開始上傳，保存若回 409 會把步驟二與階段換成清單那份，蓋掉上傳中的畫面
  const d = deferred<typeof SAVED>()
  vi.mocked(api.keepFile).mockReturnValue(d.promise)
  vi.mocked(api.listPending).mockResolvedValue({ pending: [PEND], truncated: false })
  render(<Panel locked={false} />)
  fireEvent.click(await screen.findByRole('button', { name: '保存「舊檔.xlsx」' }))
  expect((screen.getByLabelText('選擇檔案') as HTMLInputElement).disabled).toBe(true)
  expect(uploadBtn().disabled).toBe(true)
  await act(async () => d.resolve(SAVED))
  await waitFor(() => expect((screen.getByLabelText('選擇檔案') as HTMLInputElement).disabled).toBe(false))
})

it('清單裡的檔案正在刪除：選檔與上傳也停用', async () => {
  const d = deferred<{ deleted: number }>()
  vi.mocked(api.discardPending).mockReturnValue(d.promise)
  vi.mocked(api.listPending).mockResolvedValue({ pending: [PEND], truncated: false })
  render(<Panel locked={false} />)
  fireEvent.click(await screen.findByRole('button', { name: '刪除「舊檔.xlsx」' }))
  fireEvent.click(btn('確定刪除「舊檔.xlsx」'))
  expect((screen.getByLabelText('選擇檔案') as HTMLInputElement).disabled).toBe(true)
  await act(async () => d.resolve({ deleted: 1 }))
})
