import { postJson } from '../../api'
import { google, googleWrite } from '../../lib/google'

export type SheetData = { title: string; rows: string[][] }

export const readSheet = (url: string) => google<SheetData>('/sheet/read', postJson({ url }), { read: true })

// 新增一列沒有去重：逾時、斷線、500、502 時這一列可能已寫入，直接重送會多一列。
// 新的一列加在資料最下方，不在前 10 列：叫人到 Google 試算表捲到最下面確認。
const MAYBE_WRITTEN = '這一列可能已經寫入。新的一列會加在資料最下方，請到 Google 試算表捲到最下面確認，再決定要不要重送。'

export const appendRow = (url: string, cells: string[]) => googleWrite<{ ok: true; updated_range: string | null }>('/sheet/append', postJson({ url, cells }), MAYBE_WRITTEN)
