// 本機 cap providers：每個 kind 一個 async (body, { signal, charge }) => { result, costUsd?, problem? }（介面見 ../cap-router.mjs 檔頭）。
// 有金鑰（cap.local.env）→ 打廠商自己的上游；沒有 → llm 回 503、ocr／search／places 回模擬資料；fetch 一律真抓（守衛同平台）。
import { createLlmProvider, createOcrProvider } from './openai.mjs';
import { createSearchProvider } from './brave.mjs';
import { createPlacesProvider } from './places.mjs';
import { createFetchProvider } from './fetch.mjs';

/** 各能力的模式：'real'（真金鑰）｜'mock'（假資料）｜'off'（llm 沒金鑰，回 503）｜'live'（fetch）。給 cli 啟動時印。 */
export function capModes(env = {}) {
  return {
    llm: env.OPENAI_API_KEY ? 'real' : 'off',
    ocr: env.OPENAI_API_KEY ? 'real' : 'mock',
    search: env.BRAVE_API_KEY ? 'real' : 'mock',
    places: env.GOOGLE_PLACES_API_KEY ? 'real' : 'mock',
    fetch: 'live',
  };
}

// llm 上游保險上限：平台不替 llm 自設逾時（只受這個請求的時限約束：一般 60 秒、manifest 有 cap_est_usd 時 150 秒，
// 由 cap 路由的 signal 帶進來）；這裡只留一個與 OpenAI SDK 預設讀取逾時同量級的上限（600 秒），避免本機比平台嚴。
export const LLM_UPSTREAM_MAX_MS = 600000;

export function createProviders({ caps, env = {}, config = {}, fetchImpl = globalThis.fetch, log = () => {}, resolver, transport, upstreamTimeoutMs } = {}) {
  const llmMs = upstreamTimeoutMs ?? LLM_UPSTREAM_MAX_MS;
  const ocrMs = upstreamTimeoutMs ?? caps.ocr.batch_timeout_sec * 1000;
  return {
    llm: createLlmProvider({ caps, env, fetchImpl, log, timeoutMs: llmMs }),
    ocr: createOcrProvider({ caps, env, fetchImpl, log, timeoutMs: ocrMs }),
    search: createSearchProvider({ caps, env, fetchImpl, ...(upstreamTimeoutMs ? { timeoutMs: upstreamTimeoutMs } : {}) }),
    places: createPlacesProvider({ caps, env, fetchImpl, ...(upstreamTimeoutMs ? { timeoutMs: upstreamTimeoutMs } : {}) }),
    fetch: createFetchProvider({ caps, config, log, ...(resolver ? { resolver } : {}), ...(transport ? { transport } : {}) }),
  };
}
