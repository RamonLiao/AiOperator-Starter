import { call, request } from '../../api'

export type Sample = { sku: string; name: string; qty: number; note: string }
export type Case = 'ok' | 'empty' | 'error'

export async function listSamples(kind: Case): Promise<Sample[]> {
  const data = await call<{ rows: Sample[] }>('/samples?case=' + encodeURIComponent(kind))
  return data.rows
}

// 取回 CSV 的 Blob；下載動作在 Panel 做
export async function downloadSamples(): Promise<Blob> {
  const res = await request('/samples/export')
  return res.blob()
}
