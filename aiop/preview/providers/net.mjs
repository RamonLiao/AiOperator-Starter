// providers 共用的小工具：上游 JSON 呼叫、錯誤分類、字元計數。
import { CapError } from '../cap-router.mjs';

export const cpLen = (s) => (typeof s === 'string' ? [...s].length : 0);

const NOT_SENT = new Set(['ECONNREFUSED', 'ENOTFOUND', 'EAI_AGAIN', 'ENETUNREACH', 'EHOSTUNREACH', 'EADDRNOTAVAIL']);

/** fetch 丟出的錯誤：'timeout'（我們自己的時限）、'aborted'（被 router 取消）、'connect_timeout'（undici 自己的連線逾時：請求沒送出）、
 *  'not_sent'（連線沒建立）、'failed'（送出後才斷／判不出）。
 *  只有 undici 自己丟的 UND_ERR_CONNECT_TIMEOUT 才算 connect_timeout；我們的整體時限（AbortSignal.timeout）無法分辨觸發時是連線還是讀取階段，仍歸 'timeout'。 */
export function classifyNetError(err, signal, timeoutSignal) {
  if (timeoutSignal?.aborted) return 'timeout';
  if (signal?.aborted) return 'aborted';
  if (err?.name === 'TimeoutError') return 'timeout';
  const code = err?.cause?.code ?? err?.code;
  if (code === 'UND_ERR_CONNECT_TIMEOUT') return 'connect_timeout';
  if (NOT_SENT.has(code)) return 'not_sent';
  return 'failed';
}

/** 合併 router 的 signal 與逾時；回 { signal, timeoutSignal }。 */
export function withTimeout(signal, ms) {
  const timeoutSignal = AbortSignal.timeout(ms);
  return { signal: signal ? AbortSignal.any([signal, timeoutSignal]) : timeoutSignal, timeoutSignal };
}

/** POST JSON 到上游；回 { status, json }。2xx 時讀 body／JSON 解析失敗（含讀 body 途中被逾時或取消 abort）一律丟出，
 *  由呼叫端用 classifyNetError 分類；非 2xx 的 body 不重要（解析失敗 → json=null）。 */
export async function postJson(fetchImpl, url, headers, body, signal) {
  const r = await fetchImpl(url, {
    method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body), signal,
  });
  let json = null;
  if (r.status >= 200 && r.status < 300) json = await r.json();
  else { try { json = await r.json(); } catch { json = null; } }
  return { status: r.status, json };
}

export const unavailable = () => new CapError(503, 'unavailable');
