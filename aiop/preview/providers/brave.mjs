// search provider：廠商自己的 BRAVE_API_KEY 打 Brave Search；沒有 key → 模擬結果。
// 成本＝每次成功呼叫 caps.prices.search_per_call（模擬資料也收同價，讓本機扣點與平台一致）。
import { CapError } from '../cap-router.mjs';
import { classifyNetError, withTimeout } from './net.mjs';

const ENDPOINT = 'https://api.search.brave.com/res/v1/web/search';
const TIMEOUT_MS = 15000; // 同平台的查詢逾時（15 秒）
const LANG = { 'zh-TW': 'zh-hant', 'zh-tw': 'zh-hant', en: 'en' };
const TAG = /<[^>]+>/g;

export function createSearchProvider({ caps, env, fetchImpl, timeoutMs = TIMEOUT_MS }) {
  const price = caps.prices.search_per_call;
  return async (body, { signal, charge }) => {
    if (!env.BRAVE_API_KEY) {
      const hits = Array.from({ length: body.count }, (_, i) => ({
        title: `模擬搜尋結果 ${i + 1}：${body.q}`, url: `https://example.com/mock/${i + 1}`, snippet: '本機模擬資料；填 BRAVE_API_KEY 到 cap.local.env 可改用真搜尋。',
      }));
      charge(price);
      return { result: { hits } };
    }
    const params = new URLSearchParams({ q: body.q, count: String(body.count), country: 'TW' });
    if (Object.hasOwn(LANG, body.lang ?? '')) params.set('search_lang', LANG[body.lang]);
    const t = withTimeout(signal, timeoutMs);
    let r;
    try {
      r = await fetchImpl(`${ENDPOINT}?${params}`, { headers: { accept: 'application/json', 'x-subscription-token': env.BRAVE_API_KEY }, signal: t.signal });
    } catch (e) {
      throw classifyNetError(e, signal, t.timeoutSignal) === 'timeout' ? new CapError(504, 'timeout') : new CapError(502, 'upstream');
    }
    if (r.status < 200 || r.status >= 300 || r.status === 204) throw new CapError(502, 'upstream'); // 含 401／403／429（平台一律 502）
    let data;
    try { data = await r.json(); } catch (e) { throw classifyNetError(e, signal, t.timeoutSignal) === 'timeout' ? new CapError(504, 'timeout') : new CapError(502, 'upstream'); }
    const web = data !== null && typeof data === 'object' && !Array.isArray(data) ? (data.web ?? {}) : null;
    const items = web !== null && typeof web === 'object' && !Array.isArray(web) ? (web.results ?? []) : null;
    if (!Array.isArray(items)) throw new CapError(502, 'upstream');
    const hits = [];
    for (const it of items) {
      if (it === null || typeof it !== 'object' || typeof it.url !== 'string' || !it.url) continue;
      hits.push({
        title: typeof it.title === 'string' ? it.title.replace(TAG, '') : '', url: it.url,
        snippet: typeof it.description === 'string' ? it.description.replace(TAG, '') : '',
      });
    }
    charge(price);
    return { result: { hits } };
  };
}
