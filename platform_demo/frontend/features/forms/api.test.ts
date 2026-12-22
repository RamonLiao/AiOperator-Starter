import { afterEach, expect, it, vi } from 'vitest'
import { ApiError } from '../../api'
import { createForm, PartialError } from './api'

afterEach(() => vi.unstubAllGlobals())

const stub = (status: number, body: unknown) => {
  const f = vi.fn().mockImplementation(async () => new Response(JSON.stringify(body), { status }))
  vi.stubGlobal('fetch', f)
  return f
}
const Q = [{ title: '姓名', type: 'short' as const }]
const EDIT = 'https://docs.google.com/forms/d/abc_-1/edit'
const RESP = 'https://docs.google.com/forms/d/e/abc/viewform'

it('createForm 只打本項目的 /forms，body 是標題與題目', async () => {
  const f = stub(200, { edit_url: EDIT, responder_url: RESP, published: true })
  expect(await createForm('報名表', Q)).toEqual({ edit_url: EDIT, responder_url: RESP, published: true })
  expect(f.mock.calls[0][0]).toBe('/v1/vendor/platform_demo/forms')
  expect(JSON.parse(f.mock.calls[0][1].body)).toEqual({ title: '報名表', questions: Q })
})

it('409 直接顯示平台的 detail，並說明到「我的連線」連結', async () => {
  stub(409, { detail: '平台以後可能改的另一句話' })
  const e = await createForm('a', Q).catch((x) => x)
  expect(e).toBeInstanceOf(ApiError)
  expect(e.message).toContain('平台以後可能改的另一句話')
  expect(e.message).toContain('我的連線')
})

it('已建立但沒做完（partial）：丟 PartialError，帶驗證過的編輯網址', async () => {
  // 為什麼重要：這時表單已在雲端硬碟；使用者要拿到編輯網址去補完，而不是重按建立
  stub(502, { detail: { message: '表單已建立，但尚未發布（Google 拒絕這次操作）。', reason: 'partial', edit_url: EDIT, stage: 'publish' } })
  const e = await createForm('a', Q).catch((x) => x)
  expect(e).toBeInstanceOf(PartialError)
  expect(e.editUrl).toBe(EDIT)
  expect(e.message).toContain('表單已建立')
})

it.each(['https://evil.example/forms/d/a/edit', 'https://docs.google.com/forms/d/a/b/edit', 'javascript:alert(1)', 'https://docs.google.com/forms/d/a/edit?x=1', 5, undefined])(
  'partial 的編輯網址不合格式（%s）→ 不顯示網址，改請使用者到雲端硬碟找',
  async (url) => {
    stub(502, { detail: { message: '表單已建立，但尚未發布。', reason: 'partial', edit_url: url } })
    const e = await createForm('a', Q).catch((x) => x)
    expect(e).toBeInstanceOf(PartialError)
    expect(e.editUrl).toBeNull()
    expect(e.message).toContain('雲端硬碟')
  },
)

it('成功但網址不是 Google 表單的網址 → 當成「已建立但無法顯示」，不顯示可疑網址', async () => {
  stub(200, { edit_url: 'https://evil.example/x', responder_url: RESP, published: true })
  const e = await createForm('a', Q).catch((x) => x)
  expect(e).toBeInstanceOf(PartialError)
  expect(e.editUrl).toBeNull()
  stub(200, { edit_url: EDIT, responder_url: 'https://evil.example/x', published: true })
  expect(await createForm('a', Q).catch((x) => x)).toBeInstanceOf(PartialError)
})

it('逾時與斷線：說「可能已建立」並叫使用者先到雲端硬碟確認', async () => {
  stub(504, {})
  expect((await createForm('a', Q).catch((x) => x)).message).toContain('可能已建立')
  vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new TypeError('x')))
  const e = await createForm('a', Q).catch((x) => x)
  expect(e.message).toContain('可能已建立')
  expect(e.message).toContain('雲端硬碟')
})

it('確定的錯誤（400）不說「可能已建立」', async () => {
  stub(400, { detail: 'Google 不接受這次送出的內容，請確認後再試。' })
  expect((await createForm('a', Q).catch((x) => x)).message).not.toContain('可能已建立')
})
