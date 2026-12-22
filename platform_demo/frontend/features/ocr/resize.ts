// 手機拍的大圖會超過 256KB 的請求上限：先縮成 JPEG，逐步縮小到 base64 不超過 MAX_B64 字元才送；做不到就丟錯，不送出。
// 不產生預覽圖、不使用內嵌網址（canvas 輸出走 toBlob，base64 自己編）。
export const MAX_B64 = 240_000

const TOO_BIG = '圖片仍然太大，請裁切後再試。'
const UNREADABLE = '無法讀取這張圖片。請改選一張 JPEG 或 PNG 圖片。'
// 先縮到長邊 2048，再依序縮小；每個尺寸試三種品質
const SIDES = [2048, 1600, 1200, 900, 700, 500, 350]
const QUALITIES = [0.8, 0.6, 0.4]

function toBlob(canvas: HTMLCanvasElement, quality: number): Promise<Blob | null> {
  return new Promise((resolve) => canvas.toBlob(resolve, 'image/jpeg', quality))
}

function toBase64(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => {
      const bytes = new Uint8Array(reader.result as ArrayBuffer)
      let bin = ''
      for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000))
      resolve(btoa(bin))
    }
    reader.onerror = () => reject(new Error(UNREADABLE))
    reader.readAsArrayBuffer(blob)
  })
}

export async function resizeForOcr(file: File): Promise<{ b64: string; mime: 'image/jpeg' }> {
  let bitmap: ImageBitmap
  try {
    bitmap = await createImageBitmap(file)
  } catch {
    throw new Error(UNREADABLE)
  }
  try {
    const longest = Math.max(bitmap.width, bitmap.height)
    if (!longest) throw new Error(UNREADABLE)
    for (const side of SIDES) {
      const scale = Math.min(1, side / longest) // 不放大
      const canvas = document.createElement('canvas')
      canvas.width = Math.max(1, Math.round(bitmap.width * scale))
      canvas.height = Math.max(1, Math.round(bitmap.height * scale))
      const ctx = canvas.getContext('2d')
      if (!ctx) throw new Error(UNREADABLE)
      ctx.fillStyle = 'white' // PNG 透明處轉 JPEG 會變黑，先鋪白底
      ctx.fillRect(0, 0, canvas.width, canvas.height)
      ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height)
      for (const q of QUALITIES) {
        const blob = await toBlob(canvas, q)
        if (!blob) throw new Error(UNREADABLE)
        // base64 長度約為位元組的 4/3；先用大小粗篩，省掉明顯過大的編碼
        if (Math.ceil(blob.size / 3) * 4 > MAX_B64) continue
        const b64 = await toBase64(blob)
        if (b64.length <= MAX_B64) return { b64, mime: 'image/jpeg' }
      }
    }
    throw new Error(TOO_BIG)
  } finally {
    bitmap.close?.()
  }
}
