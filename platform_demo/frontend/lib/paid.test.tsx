import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { ApiError } from '../api'
import { PaidAction, paidPost } from './paid'

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

function stubFetch(status: number, body: unknown) {
  const f = vi.fn().mockResolvedValue(new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } }))
  vi.stubGlobal('fetch', f)
  return f
}

async function failure(free = false): Promise<ApiError> {
  try {
    await paidPost('/x', { a: 1 }, free ? { free: true } : undefined)
  } catch (e) {
    return e as ApiError
  }
  throw new Error('應該要失敗')
}

beforeEach(() => vi.unstubAllGlobals())

it('PaidAction：未按確認不呼叫 onConfirm，確認框寫出內容與兩筆金額', () => {
  // 為什麼重要：扣點的動作一定要先讓使用者看到內容與金額
  const onConfirm = vi.fn()
  render(<PaidAction label="送出（會扣點）" busyLabel="送出中…" estUsd="0.01" capEstUsd="0.005" detail="將送出：範例內容" disabled={false} onConfirm={onConfirm} />)
  fireEvent.click(screen.getByRole('button', { name: '送出（會扣點）' }))
  expect(onConfirm).not.toHaveBeenCalled()
  expect(screen.getByText('將送出：範例內容')).toBeTruthy()
  expect(screen.getByText(/項目 US\$0\.01/)).toBeTruthy()
  expect(screen.getByText(/預估約 US\$0\.005/)).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: '確認送出' }))
  expect(onConfirm).toHaveBeenCalledTimes(1)
})

it('PaidAction：沒有 capEstUsd 時寫「本身不收費，只收項目費」，不寫平台能力預估', () => {
  render(<PaidAction label="抓取" busyLabel="抓取中…" estUsd="0.01" disabled={false} onConfirm={vi.fn()} />)
  fireEvent.click(screen.getByRole('button', { name: '抓取' }))
  expect(screen.getByText(/這個能力本身不收費，只收項目費 US\$0\.01/)).toBeTruthy()
  expect(screen.queryByText(/預估約/)).toBeNull()
})

it('PaidAction：文案不出現換算比例', () => {
  render(<PaidAction label="x" busyLabel="y" estUsd="0.01" capEstUsd="0.005" disabled={false} onConfirm={vi.fn()} />)
  fireEvent.click(screen.getByRole('button', { name: 'x' }))
  expect(document.body.textContent).not.toMatch(/倍|\u532f\u7387|×|NT\$/)
})

it('paidPost：成功時 POST JSON 到 /v1/vendor/platform_demo 下', async () => {
  const f = stubFetch(200, { ok: 1 })
  await expect(paidPost('/x', { a: 1 })).resolves.toEqual({ ok: 1 })
  expect(f.mock.calls[0][0]).toBe('/v1/vendor/platform_demo/x')
  expect(f.mock.calls[0][1].method).toBe('POST')
})

it('paidPost：後端自己的 402 中文說明原樣顯示（確定沒呼叫上游）', async () => {
  stubFetch(402, { detail: '點數不足，這次不會扣點。請先儲值後再試。' })
  expect((await failure()).message).toContain('點數不足')
})

it('paidPost：閘道的 402 與 429 用我們的說明，且兩者不同', async () => {
  // 為什麼重要：閘道在轉送之前就擋下，確定沒扣；平台原文之後會改，不能照轉
  stubFetch(402, { detail: { reason: 'insufficient_points', message: 'GATE-TEXT-402' } })
  const a = (await failure()).message
  stubFetch(429, { detail: { reason: 'paid_in_flight', message: 'GATE-TEXT-429' } })
  const b = (await failure()).message
  expect(a).toContain('點數不足')
  expect(a).toContain('不會扣點')
  expect(b).toContain('不會扣點')
  expect(b).not.toBe(a)
  expect(a + b).not.toContain('GATE-TEXT')
})

it('paidPost：閘道的 503（detail 是物件）不承諾扣或不扣，也不顯示原文', async () => {
  // 為什麼重要：charge_unavailable 時不確定有沒有扣；「不會扣點」會誤導
  stubFetch(503, { detail: { reason: 'charge_unavailable', message: 'GATE-TEXT-503 未扣點' } })
  const m = (await failure()).message
  expect(m).not.toContain('GATE-TEXT')
  expect(m).not.toMatch(/不會扣點|已扣|未扣/)
  expect(m).toMatch(/[一-鿿]/)
})

it('paidPost：後端自己的 503（字串 detail）照轉', async () => {
  stubFetch(503, { detail: '服務暫時無法使用，這次不會扣點。請稍後再試。' })
  expect((await failure()).message).toContain('不會扣點')
})

it('paidPost：504 與斷線都說「可能已扣少量點數」，不說「可能已完成」', async () => {
  // 為什麼重要：逾時後平台照上限收能力費；通用文案只說可能已完成，看不出和扣點的關係
  stubFetch(504, { detail: '服務回應逾時' })
  const t = (await failure()).message
  expect(t).toContain('可能已扣')
  vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new TypeError('x')))
  const c = (await failure()).message
  expect(c).toContain('可能已扣')
  expect(t + c).not.toContain('不會扣點')
})

it('paidPost：代理自己的 502（沒說扣點）補上「可能已扣」', async () => {
  stubFetch(502, { detail: '服務暫時無法使用' })
  expect((await failure()).message).toContain('可能已扣')
})

it('paidPost：後端的 502 已帶說明就不重複補', async () => {
  stubFetch(502, { detail: '服務暫時無法使用，這次可能已扣少量點數。請稍後再試。' })
  const m = (await failure()).message
  expect(m.match(/可能已扣/g)?.length).toBe(1)
})

// fetch（能力費為 0）：後端回任何錯誤項目費都不收；只有「前端沒收到回應」時後端可能已回 2xx
it('免費能力：閘道 504 與代理 502 說「不會扣點」', async () => {
  stubFetch(504, { detail: '服務回應逾時' })
  const t = (await failure(true)).message
  stubFetch(502, { detail: '服務暫時無法使用' })
  const b = (await failure(true)).message
  expect(t).toContain('不會扣點')
  expect(b).toContain('不會扣點')
  expect(t + b).not.toContain('可能已扣')
})

it('免費能力：收不到回應（斷線、外框 frame_fetch_failed）說「可能已收項目費，請先確認餘額」', async () => {
  // 為什麼重要：後端可能已回 2xx 並收了項目費，只是回應沒到使用者手上
  vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new TypeError('x')))
  const cut = (await failure(true)).message
  stubFetch(504, { error: 'frame_fetch_failed' })
  const f504 = (await failure(true)).message
  stubFetch(502, { error: 'frame_fetch_failed' })
  const f502 = (await failure(true)).message
  for (const m of [cut, f504, f502]) {
    expect(m).toContain('可能已收項目費')
    expect(m).toContain('請先確認餘額')
    expect(m).not.toContain('不會扣點')
  }
})

it('對照：付費能力的 504 與 502 仍說「可能已扣」', async () => {
  stubFetch(504, { detail: '服務回應逾時' })
  const a = (await failure(false)).message
  stubFetch(502, { detail: '服務暫時無法使用' })
  const b = (await failure(false)).message
  expect(a).toContain('可能已扣')
  expect(b).toContain('可能已扣')
})

it('免費能力：後端自己帶「不會扣點」的 502 照轉', async () => {
  stubFetch(502, { detail: '對外服務暫時無法使用，這次不會扣點。請稍後再試。' })
  expect((await failure(true)).message).toContain('不會扣點')
})

it('後端回 2xx 但內容讀不懂：付費能力說「可能已扣點」（不再是英文解析錯誤）；免費能力說「可能已收項目費」', async () => {
  // 為什麼重要：共用層 call() 現在把讀不懂的 2xx 轉成 status 0 的 ApiError，扣點說法由這裡接手；這條固定住它
  vi.stubGlobal('fetch', vi.fn().mockImplementation(async () => new Response('<html>oops', { status: 200 })))
  const paid = await failure()
  expect(paid.message).toContain('可能已扣少量點數')
  expect(paid.message).not.toMatch(/JSON|Unexpected/i)
  const free = await failure(true)
  expect(free.message).toContain('可能已收項目費')
})
