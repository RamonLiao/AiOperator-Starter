import { postJson } from '../../api'
import { google, googleWrite } from '../../lib/google'

export type Folder = { name: string; url: string; created_at: string }

export async function listFolders(): Promise<Folder[]> {
  return (await google<{ folders: Folder[] }>('/folders')).folders
}

// 建立沒有去重：逾時、斷線、500、502 時資料夾可能已建立，直接重送會多一個。
const MAYBE_CREATED = '這個資料夾可能已經建立，請先按「重新整理清單」確認，再決定要不要重建。'

export const createFolder = (name: string) => googleWrite<Folder>('/folders', postJson({ name }), MAYBE_CREATED)
