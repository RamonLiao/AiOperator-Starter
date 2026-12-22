import { afterEach, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { ApiError } from '../api'
import { google, googleWrite, SelectableUrl } from './google'

afterEach(() => {
  vi.unstubAllGlobals()
  cleanup()
})

async function fail(p: Promise<unknown>): Promise<ApiError> {
  try { await p } catch (e) { return e as ApiError }
  throw new Error('應該要丟錯')
}

const stub = (status: number, body: unknown) => {
  const f = vi.fn().mockImplementation(async () => new Response(JSON.stringify(body), { status }))
  vi.stubGlobal('fetch', f)
  return f
}

it.each(['請先連結 Google', '平台以後可能改的另一句話'])('google：409 直接顯示 detail「%s」並指路到「我的連線」，不比對文字', async (detail) => {
  stub(409, { detail: { message: detail, reason: 'x', extra: 1 } })
  const e = await fail(google('/x', { method: 'POST' }))
  expect(e).toBeInstanceOf(ApiError)
  expect(e.status).toBe(409)
  expect(e.message).toContain(detail)
  expect(e.message).toContain('我的連線')
  expect(e.reason).toBe('x')
})

it('google：後端的 409 帶 no_connect_hint 時不補「我的連線」（不是連線問題，別叫人去重連）', async () => {
  stub(409, { detail: { message: '這次操作沒有執行', reason: 'x', no_connect_hint: true } })
  const e = await fail(google('/x', { method: 'POST' }))
  expect(e.message).toBe('這次操作沒有執行')
  expect(e.status).toBe(409)
})

it('google：其他錯誤原樣丟出，不加「我的連線」', async () => {
  stub(507, { detail: '空間不足' })
  const e = await fail(google('/x', { method: 'POST' }))
  expect(e.message).toBe('空間不足')
})

const MAYBE = '這封信可能已寄出，請先確認。'

it('googleWrite：逾時、斷線 → 換成「結果不確定」的說明（平台共用文字沒說到要確認哪裡）', async () => {
  // 為什麼重要：共用層對 504 一律不看內容，寄信／建立行程要自己說明到哪裡確認
  stub(504, {})
  expect((await fail(googleWrite('/x', { method: 'POST' }, MAYBE))).message).toBe(MAYBE)
  vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new TypeError('x')))
  expect((await fail(googleWrite('/x', { method: 'POST' }, MAYBE))).message).toBe(MAYBE)
})

it('googleWrite：平台自己回的 502（沒提醒）補上說明；後端已說「可能」的不重複；確定的錯誤不加', async () => {
  stub(502, { detail: '服務暫時無法使用。' })
  expect((await fail(googleWrite('/x', { method: 'POST' }, MAYBE))).message).toBe('服務暫時無法使用。' + MAYBE)
  stub(502, { detail: '信可能已寄出，請確認。' })
  expect((await fail(googleWrite('/x', { method: 'POST' }, MAYBE))).message).toBe('信可能已寄出，請確認。')
  stub(400, { detail: 'Google 不接受這次送出的內容，請確認後再試。' })
  expect((await fail(googleWrite('/x', { method: 'POST' }, MAYBE))).message).not.toContain(MAYBE)
})

it('googleWrite：partial（已建立）的錯誤原樣保留，連 detail 物件一起', async () => {
  stub(502, { detail: { message: '表單已建立，但尚未發布', reason: 'partial', edit_url: 'https://docs.google.com/forms/d/a/edit' } })
  const e = await fail(googleWrite('/x', { method: 'POST' }, MAYBE))
  expect(e.message).toBe('表單已建立，但尚未發布')
  expect(e.reason).toBe('partial')
  expect(e.detail?.edit_url).toBe('https://docs.google.com/forms/d/a/edit')
})

it('SelectableUrl：唯讀的可選取文字，不是連結；聚焦時全選', () => {
  render(<SelectableUrl label="網址" value="https://docs.google.com/forms/d/a/edit" />)
  const box = screen.getByDisplayValue('https://docs.google.com/forms/d/a/edit') as HTMLInputElement
  expect(box.readOnly).toBe(true)
  expect(document.querySelector('a')).toBeNull()
  const sel = vi.spyOn(box, 'select')
  fireEvent.focus(box)
  expect(sel).toHaveBeenCalled()
  expect(box.className).toContain('text-base')
})

it('googleWrite：500、斷線、外框代發逾時都說「可能已完成」；503 是送出前擋下，維持原訊息', async () => {
  // 為什麼重要：500 時 Google 可能已經執行；叫使用者「稍後再試」會變成重複寄出或重複建立
  stub(500, { detail: '服務發生錯誤。' })
  expect((await fail(googleWrite('/x', { method: 'POST' }, MAYBE))).message).toContain(MAYBE)
  stub(504, { error: 'frame_fetch_failed' })
  expect((await fail(googleWrite('/x', { method: 'POST' }, MAYBE))).message).toBe(MAYBE)
  stub(503, { detail: '服務暫時無法使用，請稍後再試。' })
  expect((await fail(googleWrite('/x', { method: 'POST' }, MAYBE))).message).toBe('服務暫時無法使用，請稍後再試。')
})
