import { afterEach, expect, it, vi } from 'vitest'
import { ApiError } from '../../api'
import { sendMail } from './api'

afterEach(() => vi.unstubAllGlobals())

const stub = (status: number, body: unknown) => {
  const f = vi.fn().mockImplementation(async () => new Response(JSON.stringify(body), { status }))
  vi.stubGlobal('fetch', f)
  return f
}

it('sendMail 只打本項目的 /mail，body 是收件人、主旨、內容', async () => {
  const f = stub(200, { sent: true })
  expect(await sendMail('a@example.com', '主旨', '內容')).toEqual({ sent: true })
  expect(f.mock.calls[0][0]).toBe('/v1/vendor/platform_demo/mail')
  expect(JSON.parse(f.mock.calls[0][1].body)).toEqual({ to: 'a@example.com', subject: '主旨', body: '內容' })
})

it('409 直接顯示平台的 detail，並說明到「我的連線」連結', async () => {
  stub(409, { detail: '平台以後可能改的另一句話' })
  const e = await sendMail('a@example.com', 's', 'b').catch((x) => x)
  expect(e).toBeInstanceOf(ApiError)
  expect(e.message).toContain('平台以後可能改的另一句話')
  expect(e.message).toContain('我的連線')
})

it('逾時與斷線：說「可能已寄出」並叫使用者先看寄件備份', async () => {
  // 為什麼重要：寄信沒有去重，使用者若直接重寄就是兩封
  stub(504, {})
  expect((await sendMail('a@example.com', 's', 'b').catch((x) => x)).message).toMatch(/可能已寄出.*寄件備份/)
  vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new TypeError('x')))
  expect((await sendMail('a@example.com', 's', 'b').catch((x) => x)).message).toMatch(/可能已寄出.*寄件備份/)
})

it('Google 明確拒絕（400）不說「可能已寄出」', async () => {
  stub(400, { detail: 'Google 不接受這次送出的內容，請確認後再試。' })
  expect((await sendMail('a@example.com', 's', 'b').catch((x) => x)).message).not.toContain('可能已寄出')
})

it('2xx 但內容不是 JSON：說「信可能已寄出」，不顯示英文解析錯誤', async () => {
  // 為什麼重要：信可能已經寄出了，英文錯誤會讓使用者以為沒寄而重寄
  vi.stubGlobal('fetch', vi.fn().mockImplementation(async () => new Response('<html>oops', { status: 200 })))
  let msg = ''
  try { await sendMail('a@example.com', 's', 'b') } catch (e) { msg = (e as Error).message }
  expect(msg).toBe('信可能已寄出，請先到 Gmail 的寄件備份確認，再決定要不要重寄。')
})
