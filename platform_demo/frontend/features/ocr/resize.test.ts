import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { MAX_B64, resizeForOcr } from './resize'

// 替身：8 MB 的 6000x4000 圖；canvas 的輸出大小約等於「像素數 × 品質 × 0.5」位元組
type Calls = { widths: number[]; qualities: number[] }
let calls: Calls

function stubCanvas(sizeOf: (w: number, h: number, q: number) => number) {
  calls = { widths: [], qualities: [] }
  const real = document.createElement.bind(document)
  vi.spyOn(document, 'createElement').mockImplementation(((tag: string) => {
    if (tag !== 'canvas') return real(tag)
    const c = { width: 0, height: 0 } as { width: number; height: number; getContext: () => unknown; toBlob: (cb: (b: Blob | null) => void, type?: string, q?: number) => void }
    c.getContext = () => ({ drawImage: () => {}, fillRect: () => {}, fillStyle: '' })
    c.toBlob = (cb, type, q = 1) => {
      calls.widths.push(c.width)
      calls.qualities.push(q)
      cb(new Blob([new Uint8Array(sizeOf(c.width, c.height, q))], { type }))
    }
    return c as unknown as HTMLCanvasElement
  }) as typeof document.createElement)
}

beforeEach(() => {
  vi.stubGlobal('createImageBitmap', vi.fn().mockResolvedValue({ width: 6000, height: 4000, close: () => {} }))
})
afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

const bigFile = () => new File([new Uint8Array(8 * 1024 * 1024)], 'photo.jpg', { type: 'image/jpeg' })

it('8 MB 的圖：逐步縮小，輸出 b64 不超過 240,000 字元，mime 是 image/jpeg', async () => {
  // 為什麼重要：請求上限 256KB；手機拍的大圖不先縮就會被閘道擋下
  stubCanvas((w, h, q) => Math.round(w * h * q * 0.5))
  const out = await resizeForOcr(bigFile())
  expect(out.mime).toBe('image/jpeg')
  expect(out.b64.length).toBeLessThanOrEqual(MAX_B64)
  expect(out.b64.length).toBeGreaterThan(0)
  expect(calls.widths.length).toBeGreaterThan(1) // 真的縮了不只一次
  expect(Math.max(...calls.widths)).toBeLessThanOrEqual(2048)
  expect(out.b64).toMatch(/^[A-Za-z0-9+/]+=*$/) // 純 base64，不含 data: 前綴與換行
})

it('MAX_B64 是 240000', () => {
  expect(MAX_B64).toBe(240_000)
})

it('永遠縮不下：丟「圖片仍然太大，請裁切後再試。」', async () => {
  stubCanvas(() => 400_000)
  await expect(resizeForOcr(bigFile())).rejects.toThrow('圖片仍然太大，請裁切後再試。')
})

it('讀不出圖片（createImageBitmap 失敗）：丟中文說明', async () => {
  vi.stubGlobal('createImageBitmap', vi.fn().mockRejectedValue(new Error('x')))
  stubCanvas(() => 10)
  const err = await resizeForOcr(bigFile()).catch((e: Error) => e)
  expect((err as Error).message).toMatch(/無法讀取這張圖片/)
})

it('小圖一次就過，不放大', async () => {
  vi.stubGlobal('createImageBitmap', vi.fn().mockResolvedValue({ width: 300, height: 200, close: () => {} }))
  stubCanvas((w, h) => w * h)
  await resizeForOcr(new File([new Uint8Array(10)], 'a.png', { type: 'image/png' }))
  expect(calls.widths).toEqual([300])
})
