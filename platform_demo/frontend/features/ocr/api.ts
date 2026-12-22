import { paidPost } from '../../lib/paid'

export async function readImage(image: { b64: string; mime: 'image/jpeg' }): Promise<string> {
  return (await paidPost<{ text: string }>('/ocr', image)).text
}
