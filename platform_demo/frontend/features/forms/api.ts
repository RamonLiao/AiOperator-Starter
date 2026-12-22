import { ApiError, postJson } from '../../api'
import { googleWrite } from '../../lib/google'

export type Question =
  | { title: string; type: 'short' }
  | { title: string; type: 'choice'; options: string[] }

export type Created = { edit_url: string; responder_url: string; published: boolean }

// 建立表單沒有去重：逾時、斷線、平台的 502 時表單可能已建立，叫使用者先到雲端硬碟確認再決定要不要重建。
const MAYBE_CREATED = '表單可能已建立，請先到 Google 雲端硬碟確認有沒有，再決定要不要重新建立。'
const FIND_IT = '請到 Google 雲端硬碟找這份表單，不要重按建立。'
// 網址只收 Google 表單的網址，其他一律不顯示（後端也驗過，這是第二層）
const EDIT_RE = /^https:\/\/docs\.google\.com\/forms\/d\/[A-Za-z0-9_-]{1,200}\/edit$/
const RESPONDER_RE = /^https:\/\/docs\.google\.com\/forms\/\S+$/

/** 表單已建立，但題目沒加完或沒發布（或網址無法顯示）：帶編輯網址讓使用者補完，而不是重按建立。editUrl 為 null＝沒有可信的網址。 */
export class PartialError extends Error {
  editUrl: string | null
  constructor(message: string, editUrl: string | null) {
    super(message)
    this.name = 'PartialError'
    this.editUrl = editUrl
  }
}

export async function createForm(title: string, questions: Question[]): Promise<Created> {
  let created: Created
  try {
    created = await googleWrite<Created>('/forms', postJson({ title, questions }), MAYBE_CREATED)
  } catch (e) {
    if (e instanceof ApiError && e.reason === 'partial') {
      const url = e.detail?.edit_url
      if (typeof url === 'string' && EDIT_RE.test(url)) throw new PartialError(e.message, url)
      throw new PartialError(e.message + FIND_IT, null)
    }
    throw e
  }
  if (!EDIT_RE.test(created.edit_url) || !RESPONDER_RE.test(created.responder_url)) {
    throw new PartialError('表單已建立並發布，但回傳的網址格式不對，無法顯示。' + FIND_IT, null)
  }
  return created
}
