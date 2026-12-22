import { postJson } from '../../api'
import { googleWrite } from '../../lib/google'

// 寄信沒有去重：逾時、斷線、平台的 502 時信可能已寄出，直接重寄就是兩封。
const MAYBE_SENT = '信可能已寄出，請先到 Gmail 的寄件備份確認，再決定要不要重寄。'

export const sendMail = (to: string, subject: string, body: string) =>
  googleWrite<{ sent: true }>('/mail', postJson({ to, subject, body }), MAYBE_SENT)
