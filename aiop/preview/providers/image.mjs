// ocr 圖片檢查（對齊平台的 ocr 圖片檢查（便宜檢查／解碼／header）；不引入影像套件，只看魔術數字與尺寸）。
import { CapError } from '../cap-router.mjs';

export const MAX_IMAGE_BYTES = 5 * 1024 * 1024;
const MAX_SIDE = 8000;
const MAX_PIXELS = 40_000_000;
const B64 = /^[A-Za-z0-9+/]*={0,2}$/;

const bad = () => new CapError(400, 'bad_image');

/** 不解碼的便宜檢查：字元集／長度／大小。 */
export function precheckB64(b64) {
  if (b64.length % 4 || !B64.test(b64)) throw bad();
  if ((b64.length / 4) * 3 - 2 > MAX_IMAGE_BYTES) throw new CapError(400, 'image_too_large');
}

export function decodeB64(b64) {
  const data = Buffer.from(b64, 'base64');
  if (data.length > MAX_IMAGE_BYTES) throw new CapError(400, 'image_too_large');
  if (data.length === 0) throw bad();
  return data;
}

function pngSize(d) {
  const sig = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  if (d.length < 33 || !d.subarray(0, 8).equals(sig) || d.toString('latin1', 12, 16) !== 'IHDR') return null;
  return [d.readUInt32BE(16), d.readUInt32BE(20)];
}

function jpegSize(d) {
  if (d.length < 4 || d[0] !== 0xff || d[1] !== 0xd8) return null;
  let i = 2;
  while (i + 9 < d.length) {
    if (d[i] !== 0xff) return null;
    const m = d[i + 1];
    if (m === 0xff) { i += 1; continue; }
    if (m >= 0xc0 && m <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(m)) return [d.readUInt16BE(i + 7), d.readUInt16BE(i + 5)];
    if (m === 0xd8 || m === 0x01 || (m >= 0xd0 && m <= 0xd7)) { i += 2; continue; }
    i += 2 + d.readUInt16BE(i + 2);
  }
  return null;
}

/** 內容要符合宣告的格式、邊長與像素不超過上限；否則 bad_image。 */
export function checkImage(data, mime) {
  const size = mime === 'image/png' ? pngSize(data) : jpegSize(data);
  if (!size) throw bad();
  const [w, h] = size;
  if (w < 1 || h < 1 || w > MAX_SIDE || h > MAX_SIDE || w * h > MAX_PIXELS) throw bad();
}
