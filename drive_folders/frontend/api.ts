export interface Folder {
  id: string
  name: string
  url: string
  created_at: string
}

// 後端與平台都用 {"detail": "<中文>"} 回錯誤（含平台的 409「請先連結 Google」），有 detail 就直接顯示。
// 沒帶 detail 時（例如平台閘道自己擋下，body 格式不同）才用這裡的狀態碼說明。
const STATUS_TEXT: Record<number, string> = {
  403: 'Google 拒絕這次操作，請確認已同意雲端硬碟權限',
  // 409 有兩種訊息（未連結／授權已失效），都由 detail 顯示；這裡只是沒 detail 時的備援
  409: '請先連結 Google',
  429: 'Google 暫時限制呼叫次數，請稍後再試',
  507: 'Google 雲端硬碟空間不足，請清出空間後再試',
  504: 'Google 回應逾時，請稍後再試',
}

async function call<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch('/v1/vendor/drive_folders' + path, init)
  const data = await res.json().catch(() => ({}))
  if (!res.ok) {
    if (typeof data.detail === 'string') throw new Error(data.detail)
    throw new Error(STATUS_TEXT[res.status] ?? '操作失敗，請稍後再試。')
  }
  return data as T
}

export async function listFolders(): Promise<Folder[]> {
  const data = await call<{ folders: Folder[] }>('/folders')
  return data.folders
}

export async function createFolder(name: string): Promise<Folder> {
  return call<Folder>('/folders', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name }),
  })
}
