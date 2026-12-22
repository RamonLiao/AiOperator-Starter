import { call } from '../../api'

export type Station = { id: string; name: string; address: string }
export type Stations = { configured: boolean; stations: Station[] }

const BAD_REPLY = '收到的車站資料無法讀取，請稍後再試。'

// 後端已逐筆驗證；這裡只擋形狀不對的整包回應，不讓畫面拿到壞資料。
export async function listStations(): Promise<Stations> {
  const data = await call<unknown>('/stations')
  const d = data && typeof data === 'object' && !Array.isArray(data) ? (data as Record<string, unknown>) : null
  if (!d || typeof d.configured !== 'boolean') throw new Error(BAD_REPLY)
  if (!d.configured) return { configured: false, stations: [] }
  if (!Array.isArray(d.stations)) throw new Error(BAD_REPLY)
  return { configured: true, stations: d.stations as Station[] }
}
