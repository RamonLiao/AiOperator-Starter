import type { ReactNode } from 'react'
import { ApiError, call, postJson } from '../api'
import { ConfirmAction } from './ui'

// 會扣點的動作（平台能力）：確認框一律寫「內容＋金額」，金額只用 ops.yaml 上的 US$ 數字，不寫換算比例。
// estUsd＝項目費、capEstUsd＝平台能力的預估金額；沒有 capEstUsd（例如 fetch）＝這個能力本身不收費。
// 呼叫端要把金額常數寫成 ops.yaml 的同一個值，各面板的測試有漂移守衛。
export function PaidAction({
  label,
  busyLabel,
  estUsd,
  capEstUsd,
  detail,
  disabled,
  onConfirm,
}: {
  label: string
  busyLabel: string
  estUsd: string
  capEstUsd?: string
  detail?: ReactNode
  disabled: boolean
  onConfirm: () => void | Promise<void>
}) {
  const cost = capEstUsd
    ? `這次會扣點數：項目 US$${estUsd}＋平台能力依實際用量（預估約 US$${capEstUsd}），確定要送出嗎？`
    : `這個能力本身不收費，只收項目費 US$${estUsd}，確定要送出嗎？`
  return (
    <ConfirmAction
      label={label}
      busyLabel={busyLabel}
      disabled={disabled}
      onConfirm={onConfirm}
      summary={
        <div className="space-y-1">
          {detail && <div className="break-words">{detail}</div>}
          <p>{cost}</p>
        </div>
      }
    />
  )
}

const NO_POINTS = '點數不足，這次不會扣點。請先儲值後再試。'
const IN_FLIGHT = '目前有其他計費工作進行中，這次不會扣點。請稍後再試。'
// 閘道自己的 503（detail 是物件，例如 charge_unavailable）：不一定沒扣，原文之後會改，不顯示原文也不承諾
const GATE_UNAVAILABLE = '平台暫時無法完成，請稍後再試。'
const TIMEOUT = '回應逾時，這次可能已扣少量點數。請先確認餘額，再決定要不要重試。'
const CUT = '連線中斷，這次可能已扣少量點數。請先確認餘額，再決定要不要重試。'
// 免費能力（fetch）：能力費為 0，項目費只在後端回 2xx 時收，所以收到後端或閘道的錯誤一定沒扣；
// 只有前端沒收到回應時，後端可能已回 2xx 並收了項目費
const FREE_TIMEOUT = '回應逾時，這次不會扣點。請稍後再試。'
const FREE_PROXY_FAIL = '服務暫時無法使用，這次不會扣點。請稍後再試。'
const FREE_NO_REPLY = '沒有收到回應，這次可能已收項目費。請先確認餘額，再決定要不要重試。'
const PROXY_FAIL = '服務暫時無法使用，這次可能已扣少量點數。請稍後再試。'

// 平台能力會扣點，所以錯誤說明要區分「確定沒扣」與「可能已扣」。
// 後端自己的錯誤（字串 detail）已帶這個說明，原樣用；閘道與代理產生的錯誤補上同樣的區分。
function paidError(e: unknown, free: boolean): unknown {
  if (!(e instanceof ApiError)) return e
  if (free && (e.status === 0 || e.reason === 'frame_fetch_failed')) return new ApiError(FREE_NO_REPLY, e.status, e.reason)
  if (free && e.status === 504) return new ApiError(FREE_TIMEOUT, 504)
  if (free && e.status === 502 && !/扣/.test(e.message)) return new ApiError(FREE_PROXY_FAIL, 502, e.reason)
  if (e.status === 0) return new ApiError(CUT, 0)
  if (e.status === 504) return new ApiError(TIMEOUT, 504)
  const fromGate = e.reason !== undefined
  if (fromGate && e.status === 402) return new ApiError(NO_POINTS, 402, e.reason)
  if (fromGate && e.status === 429) return new ApiError(IN_FLIGHT, 429, e.reason)
  if (fromGate && e.status === 503) return new ApiError(GATE_UNAVAILABLE, 503, e.reason)
  if (e.status === 502 && !/扣/.test(e.message)) return new ApiError(PROXY_FAIL, 502, e.reason)
  return e
}

// POST JSON 到本項目的後端；失敗丟帶扣點說明的 ApiError
// free：這個能力本身不收費（例如 fetch，ops.yaml 沒有 cap_est_usd）
export async function paidPost<T>(path: string, body: unknown, opts?: { free?: boolean }): Promise<T> {
  try {
    return await call<T>(path, postJson(body))
  } catch (e) {
    throw paidError(e, opts?.free === true)
  }
}
