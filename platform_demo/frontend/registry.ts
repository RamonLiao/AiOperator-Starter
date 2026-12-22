// 此檔由 tools/generate.mjs 產生，請勿手改；要增減能力請改 tools/features/ 後執行 npm run demo:generate。
import type { FC } from 'react'
import KvPanel from './features/kv/Panel'
import FilesPanel from './features/files/Panel'
import FetchPanel from './features/fetch/Panel'
import LlmPanel from './features/llm/Panel'
import OcrPanel from './features/ocr/Panel'
import PlacesPanel from './features/places/Panel'
import SearchPanel from './features/search/Panel'
import CalendarPanel from './features/calendar/Panel'
import DrivePanel from './features/drive/Panel'
import FormsPanel from './features/forms/Panel'
import GmailPanel from './features/gmail/Panel'
import SheetsPanel from './features/sheets/Panel'
import LinePanel from './features/line/Panel'
import TdxPanel from './features/tdx/Panel'
import StatesPanel from './features/states/Panel'

export type PanelDef = { id: string; label: string; Panel: FC<{ locked: boolean }> }
export type TabDef = { tab: string; note?: string; panels: PanelDef[] }

export const TABS: TabDef[] = [
  {
    tab: '資料存放',
    panels: [
      { id: 'kv', label: '個人設定與公司公告', Panel: KvPanel },
    ],
  },
  {
    tab: '檔案存放',
    panels: [
      { id: 'files', label: '上傳、保存與刪除檔案', Panel: FilesPanel },
    ],
  },
  {
    tab: '平台能力',
    panels: [
      { id: 'fetch', label: '網頁抓取', Panel: FetchPanel },
      { id: 'llm', label: '文字生成（LLM）', Panel: LlmPanel },
      { id: 'ocr', label: '圖片文字辨識（OCR）', Panel: OcrPanel },
      { id: 'places', label: '地點搜尋', Panel: PlacesPanel },
      { id: 'search', label: '網頁搜尋', Panel: SearchPanel },
    ],
  },
  {
    tab: 'Google',
    note: '在平台上，要先到「我的連線」連結你的 Google 帳號，這一頁的功能才用得了。本機預覽沒有「我的連線」這一頁，要在 aiop.local.json 填 Google access token（做法見 README〈Google 連線〉）。沒連結時表單照樣可以填，按下送出後由平台判斷並回說明。Google 權限是整包授權：同意後，這個平台能用到那一類權限涵蓋的所有資料，不只限於這個項目要處理的那一份（各功能的說明有寫細節）。',
    panels: [
      { id: 'calendar', label: 'Google 日曆', Panel: CalendarPanel },
      { id: 'drive', label: 'Google 雲端硬碟', Panel: DrivePanel },
      { id: 'forms', label: 'Google 表單', Panel: FormsPanel },
      { id: 'gmail', label: 'Gmail 寄信', Panel: GmailPanel },
      { id: 'sheets', label: 'Google 試算表', Panel: SheetsPanel },
    ],
  },
  {
    tab: 'LINE',
    panels: [
      { id: 'line', label: 'LINE 傳訊息', Panel: LinePanel },
    ],
  },
  {
    tab: '外部服務',
    panels: [
      { id: 'tdx', label: '外部服務（TDX 高鐵車站）', Panel: TdxPanel },
    ],
  },
  {
    tab: '下載與狀態',
    panels: [
      { id: 'states', label: 'CSV 下載與三種畫面', Panel: StatesPanel },
    ],
  },
]
