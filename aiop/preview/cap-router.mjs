// 本機 cap 路由：模擬平台 ${AIP_CALLBACK_URL}/v1/capabilities/<kind>（舊路徑 /cap/<kind> 同一支）。
// 處理順序由 capabilities.json 的 order 決定（每個步驟一個函式；order 與步驟表不一致 → 建構時丟錯）。
// 錯誤一律回 {"error": code}；provider 丟 CapError(status, code[, costUsd]) 表示要回特定錯誤（costUsd＝這次已發生、尚未 charge 的成本）。
//
// provider 介面（T5 的 providers 照這個實作）：
//   async (body, { signal, charge }) => { result, costUsd?, problem? }
//   - charge(usd)：每完成一筆上游呼叫就記一次實際成本（例：ocr 每頁、llm 一次）；記進請求的能力成本與當日累計。
//   - 回傳的 costUsd＝「還沒 charge 的剩餘成本」（預設 0；舊式「整筆回傳」＝一次都沒 charge、全放在 costUsd）。
//   - problem：計量問題代碼（例：'usage_missing'）；請求結算時整個付費請求 503、不扣點。
//   - signal：被取消（drain 逾時）或請求時限到時 abort；provider 應停止等待上游。
//   - 取消／逾時時 router 只對「進行中、還沒 charge」的那一筆收上限估價（llm＝estimateLlmUsd、ocr＝page_cap_usd 單頁、
//     search／places／fetch＝0），已 charge 的不重複收，取消之後 provider 才 charge 的不再計。
//   - provider 自己偵測到上游逾時（平台的 APITimeoutError）：丟 CapError(504, 'timeout', 估價)。
//   - CapError 第 4 參數 problem：丟錯的同時標計量問題（例：ocr 上游 200 沒 usage → CapError(502,'upstream',0,'usage_missing')）。
//   - CapError 第 5 參數 extra：併進錯誤回應的欄位（例：model_unsupported 的 feature）。
import { kindSpec } from '../capabilities.mjs';
import { validateBody } from './cap-validate.mjs';
import { imagesOf, validateLlmBody } from './llm-validate.mjs';
import { estimateCallUsd, estimateCancelUsd, estimateLlmUsd } from './ledger.mjs';
import { createRefSigner, normalizeUrl, site } from './url-ref.mjs';
import { hasPersonalData } from './query-guard.mjs';

const UTF8 = new TextDecoder('utf-8', { fatal: true });

export class CapError extends Error {
  constructor(status, code, costUsd = 0, problem = null, extra = null) {
    super(code);
    this.extra = extra;
    this.status = status;
    this.code = code;
    this.costUsd = costUsd;
    this.problem = problem; // 選用：計量問題代碼（例：ocr 上游 200 但沒有 usage → 502 同時標 usage_missing）
  }
}

function sendJson(res, status, obj, extra = {}) {
  const b = Buffer.from(JSON.stringify(obj));
  res.writeHead(status, { 'content-type': 'application/json', 'content-length': b.length, ...extra });
  res.end(b);
}

// 讀 body；超過 limit 回 null（不再累積）。剛好 limit 位元組算通過。
function readBody(req, limit) {
  return new Promise((resolve, reject) => {
    const cl = req.headers['content-length'];
    if (cl !== undefined && /^\d+$/.test(cl) && Number(cl) > limit) { req.resume(); return resolve(null); }
    const chunks = [];
    let n = 0;
    let over = false;
    req.on('data', (c) => {
      if (over) return;
      n += c.length;
      if (n > limit) { over = true; chunks.length = 0; return; }
      chunks.push(c);
    });
    req.on('end', () => resolve(over ? null : Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

/** 請求登記表：T4 的請求生命週期呼叫 open／close；cap 路由靠它判斷「請求還在進行」。 */
export function createRegistry() {
  const m = new Map();
  return {
    // allowed 給定＝對話類 write 請求：只准這幾種能力，且每次呼叫前逐次加押（沒有預扣）
    // who＝{ mid, staffid, item }（簽 ref 用）；userUrls＝使用者這次打的網址
    open(requestId, { deadline, avail_usd = null, test_mid = false, allowed = null, free = false, who = null, userUrls = new Set() }) {
      const entry = {
        calls: {}, inflight: 0, spentUsd: 0, closed: false, deadline, pending: new Set(),
        avail_usd, test_mid, requestId, who, userUrls,
        refSites: new Map(), // 憑 ref 抓網頁：各網站已抓次數
        free, // 免費端點（points: 0）的請求：只准能力表標為可用的能力
        allowed: allowed === null ? null : new Set(allowed), holds: allowed !== null, reservedUsd: 0,
        problems: new Set(), // 計量問題（例：usage_missing）：非空 → 整個付費請求結算 503、不扣點
        capEstimated: false, // 能力成本含「上限估價」成分（逾時／取消）
        drainTimedOut: false,
      };
      m.set(requestId, entry);
      return entry;
    },
    close(requestId) {
      const e = m.get(requestId);
      if (e) { e.closed = true; m.delete(requestId); }
    },
    /** 先標記關閉（之後進來的呼叫 410），再等進行中的能力呼叫做完；等超過 drainMs 就取消它們（照扣上限估價）並標記 drainTimedOut。
     *  timers＝可注入的 { setTimeout, clearTimeout }（測試用假時鐘）。 */
    async drain(requestId, { drainMs, timers = { setTimeout, clearTimeout } }) {
      const e = m.get(requestId);
      if (!e) return null;
      e.closed = true;
      m.delete(requestId);
      if (e.pending.size > 0) {
        const settledAll = Promise.allSettled([...e.pending].map((p) => p.done));
        let t;
        const r = await Promise.race([
          settledAll.then(() => 'done'),
          new Promise((resolve) => { t = timers.setTimeout(() => resolve('timeout'), drainMs); }),
        ]);
        timers.clearTimeout(t);
        if (r === 'timeout' && e.pending.size > 0) {
          e.drainTimedOut = true;
          for (const p of [...e.pending]) p.cancel();
        }
      }
      return e;
    },
    get(requestId) { return m.get(requestId) ?? null; },
  };
}

// 沒接帳本時（單元測試／T4 之前）：餘額無限、當日 0、不記
export const NULL_LEDGER = Object.freeze({
  available: () => Infinity, dailyUsd: () => 0, addDaily: () => {},
  tryCapHold: () => true, shrinkCapHold: () => {}, releaseCapHold: () => {},
});

// 本機沒有行程級 OCR 名額（只有一個預覽使用者、一次一個請求），所以永遠拿得到名額；保留 hook 讓順序與平台一致。
const ALWAYS_SLOT = () => () => {};

const STEP_NAMES = ['auth', 'slot', 'body', 'schema', 'closed', 'declared', 'call_limit', 'inflight', 'fuse', 'deadline', 'provider'];

export function createCapRouter({ caps, tokens, registry, providers = {}, ledger = NULL_LEDGER, now = Date.now, slots = {} }) {
  const order = caps.order;
  if (order.length !== STEP_NAMES.length || !STEP_NAMES.every((s) => order.includes(s))) {
    throw new Error(`capabilities.order 與路由步驟不一致：${order.join(',')}`);
  }
  const slotFor = (kind) => (kind === 'ocr' ? (slots.ocr ?? ALWAYS_SLOT) : null);
  const refs = createRefSigner(); // 每次啟動換金鑰
  const nowSec = () => Math.floor(now() / 1000);

  // ---- 對話類 write 的資料出口限制（同平台；paid 一律不套用）----
  // 回 { stop }＝擋下；否則 { value }＝交給 provider 的值
  function guardOutbound(e, kind, value) {
    const personal = { stop: [400, 'personal_data_in_query'] };
    if (kind === 'search' && hasPersonalData(value.q, value.lang)) return personal;
    if (kind === 'places' && hasPersonalData(value.keyword, value.location, value.custom_keyword)) return personal;
    if (kind !== 'fetch') return { value };
    const url = normalizeUrl(value.url);
    const denied = { stop: [403, 'url_not_allowed'] };
    if (url === null || e.who === null) return denied;
    if (!e.userUrls.has(url)) { // 使用者親手貼的：不計也不限
      if (!refs.verify(value.ref, value.url, e.who, nowSec())) return denied;
      const key = site(url);
      const used = e.refSites.get(key) ?? 0;
      if (used >= caps.limits.fetch_max_per_site) return { stop: [429, 'call_limit'], extra: { scope: 'site' } }; // 只限這個網站；被擋的這次仍計入 fetch 總次數
      e.refSites.set(key, used + 1); // 抓之前就算（失敗也計）
    }
    return { value: { ...value, url } }; // 拿正規化後的網址去抓
  }

  // 對話類 write：預覽給出的網址附簽章（google_maps_url 不開放抓）；url＝送來的網址
  function withRefs(e, kind, value, result) {
    if (e.who === null) return result;
    const sign = (row, urlKey, refKey) => {
      const ref = refs.issue(row[urlKey], e.who, nowSec());
      return ref === null ? row : { ...row, [refKey]: ref };
    };
    if (kind === 'search') return { ...result, hits: result.hits.map((h) => sign(h, 'url', 'ref')) };
    if (kind === 'places') return { ...result, places: result.places.map((p) => sign(p, 'website', 'website_ref')) };
    if (kind === 'fetch') return sign({ ...result, url: value.url }, 'url', 'ref');
    return result;
  }

  // 每個步驟回 undefined＝通過；回 [status, code]＝結束
  const steps = {
    auth(c) {
      const claims = tokens.verify(c.req.headers['x-aip-callback-token']);
      if (!claims) return [401, 'invalid_token'];
      c.claims = claims;
    },
    slot(c) {
      const acquire = slotFor(c.kind);
      if (!acquire) return;
      const release = acquire();
      if (!release) return [429, 'busy'];
      c.release = release;
    },
    async body(c) {
      // 超過文字上限的只可能是帶圖的 llm 請求（沒帶 Content-Length 的照文字上限）
      const cl = c.req.headers['content-length'];
      c.big = c.kind === 'llm' && /^\d+$/.test(cl ?? '') && Number(cl) > c.spec.max_body;
      c.raw = await readBody(c.req, c.big ? caps.llm.image_max_body : c.spec.max_body);
      if (c.raw === null) return [413, 'body_too_large'];
    },
    schema(c) {
      // 同平台：不看 content-type，直接把 raw body 當 JSON 解析
      const raw = c.raw;
      c.raw = null;
      let v = null;
      try {
        const obj = JSON.parse(UTF8.decode(raw));
        v = c.kind === 'llm' ? validateLlmBody(caps, c.spec, obj) : validateBody(c.spec, obj);
      } catch { /* 不是合法 JSON：v 維持 null */ }
      // 大請求：扣掉圖片後仍超過文字上限、或沒有圖 → 413；解析失敗但看得出想放圖的照回 422
      if (c.big) {
        const images = v?.ok ? imagesOf(v.value) : null;
        const ok = images === null ? raw.includes('input_image')
          : images.length > 0 && raw.length - images.reduce((n, p) => n + p.b64.length, 0) <= c.spec.max_body;
        if (!ok) return [413, 'body_too_large'];
      }
      if (!v) return [422, 'invalid_body'];
      if (!v.ok) return [v.status, v.error];
      c.value = v.value;
    },
    closed(c) {
      // read token、沒宣告能力的 write（不在登記表）、或請求已結束 → 410
      const found = c.claims.kind === 'read' ? null : registry.get(c.claims.requestId);
      const entry = c.claims.kind === 'write' && !found?.holds ? null : found;
      if (!entry || entry.closed) return [410, 'request_closed'];
      c.entry = entry;
    },
    declared(c) {
      if (c.entry.free && c.spec.free_endpoint_allowed !== true) return [403, 'paid_capability_in_free_endpoint'];
      if (c.entry.allowed && !c.entry.allowed.has(c.kind)) return [403, 'capability_not_declared'];
    },
    call_limit(c) {
      if ((c.entry.calls[c.kind] ?? 0) >= c.spec.call_limit) return [429, 'call_limit']; // 每 kind 各算
    },
    inflight(c) {
      // 免費請求沒有計費鎖與預扣，能力呼叫一次只能一個（同平台）
      if (c.entry.inflight >= (c.entry.free ? 1 : caps.limits.max_inflight)) return [429, 'busy'];
      // 通過後在同一段同步程式裡預留：進行中＋嘗試次數（嘗試就算一次；之後被保險絲／時限擋下會退回）
      c.entry.inflight += 1;
      c.holdsInflight = true;
      c.entry.calls[c.kind] = (c.entry.calls[c.kind] ?? 0) + 1;
      c.reserved = true;
    },
    async fuse(c) {
      const e = c.entry;
      try {
        // 免費請求只能用免費能力，不看餘額、不套單次請求上限（同平台）
        if (!e.holds && !e.free) { // holds 的餘額在下面逐次加押，不用快取
          if (e.avail_usd === null || e.avail_usd === undefined) e.avail_usd = await ledger.available();
          if (e.spentUsd >= e.avail_usd) return [402, 'insufficient_points'];
        }
        // holds 的單次請求上限在讀完當日累計後、和加押一起比較（同平台順序）
        if (!e.holds && !e.free && e.spentUsd >= caps.limits.hard_usd_per_request) return [402, 'request_limit'];
        const lim = e.test_mid ? caps.limits.daily_usd_test : caps.limits.daily_usd;
        if ((await ledger.dailyUsd()) >= lim) return [402, 'daily_limit'];
        if (e.holds) {
          if (e.closed) return [410, 'request_closed']; // 讀帳本期間請求已結束：押了沒人放
          const est = estimateCallUsd(caps, c.kind, c.value);
          // 以下到加押完沒有 await：上限與餘額的比較都含進行中的呼叫，並行呼叫不能一起衝過
          if (e.spentUsd + e.reservedUsd >= caps.limits.hard_usd_per_write_request) return [402, 'request_limit'];
          if (est > caps.limits.hard_usd_per_write_request) return [402, 'request_limit']; // 單一次就超過上限
          if (est > 0) { // 估價 0（抓網頁）：不看餘額、不押
            if (!ledger.tryCapHold(e.requestId, e.spentUsd + e.reservedUsd + est)) return [402, 'insufficient_points'];
            e.reservedUsd += est;
            c.heldUsd = est;
          }
        }
      } catch {
        return [503, 'unavailable']; // 帳本讀不到 → fail closed（同平台）；步驟迴圈會退回已預留的次數
      }
    },
    deadline(c) {
      if (c.entry.closed) return [410, 'request_closed']; // 保險絲讀帳本期間請求已結束 → 不打上游（同平台）
      if (c.entry.deadline <= now()) return [504, 'timeout'];
    },
    async provider(c) {
      const e = c.entry;
      const fn = Object.hasOwn(providers, c.kind) ? providers[c.kind] : null;
      c.attempted = true; // 次數已在 inflight 步驟預留（失敗的上游呼叫也可能已被收費，所以嘗試就算）
      if (!fn) return [503, 'unavailable'];
      let value = c.value;
      if (e.holds) {
        const g = guardOutbound(e, c.kind, value);
        if (g.stop) { c.extra = g.extra; return g.stop; }
        value = g.value;
      }
      const charge = (usd, estimated = false) => {
        if (Number.isFinite(usd) && usd > 0) {
          e.spentUsd += usd;
          ledger.addDaily(usd);
          if (estimated) e.capEstimated = true;
        }
      };
      // state：running → done／cancelled（請求時限到或 drain 逾時：照扣進行中那一筆的上限估價，之後的 charge／完成都不再計）
      let state = 'running';
      let timer;
      let wake;
      const ac = new AbortController();
      const providerCharge = (usd) => { if (state === 'running') charge(usd); };
      const p = (async () => fn(value, { signal: ac.signal, charge: providerCharge }))();
      const tracked = p;
      const rec = {
        done: tracked,
        cancel() {
          if (state !== 'running') return;
          state = 'cancelled';
          e.pending.delete(rec); // 已取消的不再算「進行中」（drain 不必等它、也不會誤標 drain 逾時）
          ac.abort();
          // 這裡常在計時器回呼裡跑：帳本寫檔失敗（磁碟滿、權限）不得讓整個預覽進程崩潰；印一行，請求照回 504
          try { charge(estimateCancelUsd(caps, c.kind, c.value), true); } catch (er) {
            console.error('[cap] 請求逾時的扣款沒寫進帳本(' + (er?.message ?? er) + '),本機預覽繼續運作');
          }
          wake('cancelled');
        },
      };
      e.pending.add(rec);
      tracked.then(() => e.pending.delete(rec), () => e.pending.delete(rec));
      const limit = new Promise((resolve) => {
        wake = resolve;
        timer = setTimeout(() => rec.cancel(), Math.max(0, e.deadline - now())); // 平台：timeout_at 取消 task，llm 在取消處理裡照扣估價
      });
      try {
        const r = await Promise.race([tracked, limit]);
        if (r === 'cancelled') return [504, 'timeout'];
        state = 'done';
        charge(r.costUsd);
        // 上游 200 但沒給用量：paid 整筆 503 不出貨；write 會照送回應 → 以單次上限計
        if (r.problem === 'usage_missing' && e.holds) charge(estimateLlmUsd(caps, c.value), true);
        else if (r.problem) e.problems.add(r.problem);
        c.result = e.holds ? withRefs(e, c.kind, c.value, r.result) : r.result;
      } catch (er) {
        if (state === 'cancelled') return [504, 'timeout'];
        state = 'done';
        if (er instanceof CapError) {
          charge(er.costUsd, er.code === 'timeout');
          if (er.problem) e.problems.add(er.problem);
          // write 沒有結算的 503：OCR 上游沒給用量（或為 0）→ 以單張上限計
          if (er.problem === 'usage_missing' && e.holds && c.kind === 'ocr') charge(caps.ocr.page_cap_usd, true);
          c.extra = er.extra;
          return [er.status, er.code];
        }
        return [502, 'upstream'];
      } finally {
        clearTimeout(timer);
      }
    },
  };

  async function handle(req, res, kind) {
    const spec = kindSpec(caps, kind);
    // 未知 kind、方法不對：平台是 FastAPI 的預設回應（路由比對先於 token 驗證，所以不帶 token 也是這兩個）
    if (!spec) return sendJson(res, 404, { detail: 'Not Found' });
    if (req.method !== 'POST') return sendJson(res, 405, { detail: 'Method Not Allowed' }, { allow: 'POST' });
    const c = { req, kind, spec };
    try {
      for (const name of order) {
        // 同步步驟不 await：call_limit → inflight 預留要在同一段同步程式裡，不給別的請求插隊
        let stop = steps[name](c);
        if (stop instanceof Promise) stop = await stop;
        if (stop && c.reserved && !c.attempted) { c.entry.calls[c.kind] -= 1; c.reserved = false; }
        if (stop) return sendJson(res, stop[0], { error: stop[1], ...c.extra });
      }
      return sendJson(res, 200, c.result);
    } catch {
      if (c.reserved && !c.attempted) { c.entry.calls[c.kind] -= 1; c.reserved = false; }
      if (!res.headersSent) sendJson(res, 500, { error: 'internal' });
    } finally {
      if (c.heldUsd !== undefined) { // 這次的估價換成已花的實際成本
        c.entry.reservedUsd = Math.max(0, c.entry.reservedUsd - c.heldUsd);
        ledger.shrinkCapHold(c.entry.requestId, c.entry.spentUsd + c.entry.reservedUsd);
      }
      if (c.holdsInflight) c.entry.inflight -= 1;
      if (c.release) c.release();
    }
  }

  // GET /v1/capabilities/llm/models：不打上游，不加押、不看餘額與每日上限、不計入 llm 次數
  function listModels(req, res) {
    if (req.method !== 'GET') return sendJson(res, 405, { detail: 'Method Not Allowed' }, { allow: 'GET' });
    const claims = tokens.verify(req.headers['x-aip-callback-token']);
    if (!claims) return sendJson(res, 401, { error: 'invalid_token' });
    const e = claims.kind === 'read' ? null : registry.get(claims.requestId);
    if (!e || e.closed || (claims.kind === 'write' && !e.holds)) return sendJson(res, 410, { error: 'request_closed' });
    if (e.free) return sendJson(res, 403, { error: 'paid_capability_in_free_endpoint' });
    if (e.allowed && !e.allowed.has('llm')) return sendJson(res, 403, { error: 'capability_not_declared' });
    if ((e.calls.llm_models ?? 0) >= caps.llm.list_call_limit) return sendJson(res, 429, { error: 'call_limit' });
    e.calls.llm_models = (e.calls.llm_models ?? 0) + 1;
    const models = caps.llm.models.map((id) => ({ id, ...caps.llm.model_info[id] }));
    return sendJson(res, 200, { default: caps.llm.default_model, models });
  }

  return { handle, listModels };
}
