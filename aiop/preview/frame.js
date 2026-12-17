// 預覽外框：沙箱 iframe 與本機閘道之間的橋。權威檢查是 frame-guard.mjs 的 validateMessage。
// handleMessage 是純函式（依賴全由 deps 注入），方便不開瀏覽器測試。

const enc = new TextEncoder();
const FETCH_TIMEOUT_MS = 280000; // 整趟（送出＋讀完 body）時限：要比後端最壞的處理時間更長、又小於 bridge 的 300 秒；後端卡住時才釋放名額

// 鎖定切換只改 hash：解鎖用 '#'（空 fragment），讓瀏覽器做同文件 fragment 導覽，不重新載入 iframe
export function iframeSrcFor(base, locked) {
  return base + (locked ? '#locked' : '#');
}

function reply(deps, id, status, headers, body) {
  const msg = { aiop: 1, id, type: 'response', status, headers, body };
  deps.post(msg, body ? [body] : []);
}

function errorReply(deps, id, status, code) {
  const buf = enc.encode(JSON.stringify({ error: code })).buffer;
  reply(deps, id, status, { 'content-type': 'application/json' }, buf);
}

// 外框頁卸載（pagehide）時中止所有進行中的上傳；平台外框在 src 變更與卸載時也這樣做。
// iframe 重新載入不看 load 事件（新頁面可能在 load 前就已送出 upload），改由 bridge 的 hello 訊息觸發，見 handleMessage。
export function abortOnReload({ win, uploader }) {
  win.addEventListener('pagehide', () => uploader.abortAll());
}

// 回傳 'dropped' | 'resized' | 'replied' | 'upload' | 'upload_abort' | 'hello'
export async function handleMessage(event, deps) {
  if (event.source !== deps.iframeWindow) {
    deps.warn('外框丟棄來源不明的訊息');
    return 'dropped';
  }
  const data = event.data;
  const v = deps.validate(data, deps.item);
  if (!v.ok) {
    deps.warn('外框丟棄不合規的訊息:' + v.reason);
    // id 合法的 upload 失敗一定要回應（頁面等著結果、佔著上傳名額）：狀態碼與代碼由 validateMessage 給
    if (v.replyId !== undefined && typeof v.status === 'number') {
      errorReply(deps, v.replyId, v.status, v.reason);
      return 'replied';
    }
    // 帶 id 的 fetch 一定要回應，否則 iframe 內的請求會一直佔名額
    if (data && data.aiop === 1 && data.type === 'fetch' && typeof data.id === 'string' && data.id.length > 0 && data.id.length <= 64) {
      errorReply(deps, data.id, 400, v.reason);
      return 'replied';
    }
    return 'dropped';
  }
  const msg = v.msg;
  if (msg.type === 'resize') {
    deps.setHeight(msg.height);
    return 'resized';
  }
  // 上傳與 fetch 分開計（上傳同時數由 uploader 自己限制）；訊息已由 validateMessage 驗過，網址由外框自己組
  if (msg.type === 'upload') {
    deps.uploader.start(msg);
    return 'upload';
  }
  if (msg.type === 'hello') {
    deps.uploader.abortAll(); // 新頁面的 bridge 載入：舊頁面留下的上傳中止（abortAll 會回 499 aborted 給仍在的發起頁）
    return 'hello';
  }
  if (msg.type === 'upload_abort') {
    deps.uploader.abort(msg.id);
    return 'upload_abort';
  }
  if (deps.inflight.n >= deps.maxInflight) {
    errorReply(deps, msg.id, 429, 'too_many_requests');
    return 'replied';
  }
  deps.inflight.n++;
  try {
    // X-Aiop-Frame：閘道只收外框發出的請求（跨站 POST 帶自訂標頭會被 preflight 擋下）
    const init = { method: msg.method, headers: { ...msg.headers, 'x-aiop-frame': '1' }, credentials: 'omit' };
    if (msg.body !== null && msg.method !== 'GET') init.body = msg.body;
    const ac = new AbortController();
    init.signal = ac.signal;
    const ms = typeof deps.timeoutMs === 'number' ? deps.timeoutMs : FETCH_TIMEOUT_MS;
    // 同一個計時器涵蓋「送出＋讀完 body」全程：後端先回標頭、body 卻不結束，一樣要逾時並釋放名額
    let timer;
    const timeout = new Promise((_, rej) => {
      timer = setTimeout(() => { ac.abort(); rej(new Error('timeout')); }, ms);
    });
    try {
      const work = (async () => {
        const res = await deps.doFetch(msg.path, init);
        const headers = {};
        for (const h of deps.responseHeaders) {
          const val = res.headers.get(h);
          if (val !== null && val !== undefined) headers[h] = val;
        }
        const body = res.status === 204 || res.status === 304 ? null : await res.arrayBuffer();
        return { res, headers, body };
      })();
      work.catch(() => {}); // 逾時後它才失敗時不要變成 unhandled rejection
      const { res, headers, body } = await Promise.race([work, timeout]);
      reply(deps, msg.id, res.status, headers, body);
      try { deps.onReply?.({ method: msg.method, ok: res.ok }); } catch (e) { /* 顯示用，不影響回應 */ }
    } finally {
      clearTimeout(timer);
    }
  } catch (e) {
    errorReply(deps, msg.id, e instanceof Error && e.message === 'timeout' ? 504 : 502, 'frame_fetch_failed'); // 逾時 504，其他失敗 502
  } finally {
    deps.inflight.n--;
  }
  return 'replied';
}

// 「本次扣點：US$x（項目 y＋平台能力 z）」；last 為 null（還沒有 paid 結算）→ 空字串
const usd = (n) => 'US$' + String(Number(n.toFixed(6)));
export function chargeText(last) {
  if (!last || typeof last.chargedUsd !== 'number') return '';
  return '本次扣點：' + usd(last.chargedUsd) + '（項目 ' + usd(last.estUsd) + '＋平台能力 ' + usd(last.capUsd) + '）';
}

// 外框「本次」文字：只描述本頁最近一次 paid 請求；outcome 為 null（本頁還沒有 paid 請求）→ 空字串
const BLOCK_WHY = {
  insufficient_points: '點數不足',
  paid_in_flight: '已有計費工作進行中',
  charge_unavailable: '暫時無法扣點',
  payload_too_large: '資料太大',
  pricing_missing: '暫時無法計算用量',
};
export function outcomeText(oc) {
  if (!oc) return '';
  if (oc.type === 'blocked') return '本次未扣點（' + (BLOCK_WHY[oc.reason] ?? '被擋下') + '）';
  const last = oc.last;
  if (!last || typeof last.chargedUsd !== 'number') return '';
  if (oc.gate && last.chargedUsd === 0) return '本次未扣點（' + (BLOCK_WHY[oc.gate] ?? '結果未提供') + '）';
  const t = chargeText(last);
  return last.capEstimated ? t.replace(/）$/, '，能力費為估價）') : t;
}

// 標題列餘額：本機預覽一律用美元（與用量 API 的 leftusd 同單位）；正式平台顯示的是點數，換算由平台處理
export function balanceText(balanceUsd) {
  return typeof balanceUsd === 'number' ? '可用餘額 ' + usd(balanceUsd) : '';
}

// 是否顯示「本次」：載入時記下的 seq 沒變 → 這是上一場的結果，不顯示；baseSeq 還沒取得 → 不顯示
export function shouldShow(baseSeq, seq) {
  return baseSeq !== null && baseSeq !== undefined && seq !== baseSeq;
}

// 平台判定「寫入成功」：回應 ok 且方法不是 GET／HEAD→ 才重抓餘額
export function isWriteOk(method, ok) {
  const m = String(method).toUpperCase();
  return ok === true && m !== 'GET' && m !== 'HEAD';
}

// 序號守衛：begin() 取號，只有最新一號的回應才算數（舊回應晚到不得蓋掉新值；平台餘額刷新同做法）
export function createSeqGuard() {
  let n = 0;
  return { begin() { const mine = ++n; return () => mine === n; } };
}

async function boot() {
  const { validateMessage, MAX_INFLIGHT, RESPONSE_HEADERS } = await import('/_aiop/frame-guard.mjs');
  const cfg = JSON.parse(document.getElementById('aiop-cfg').textContent);
  const iframe = document.getElementById('vendor');
  document.getElementById('title').textContent = cfg.title;
  if (cfg.mode === 'dev') document.getElementById('devbanner').hidden = false;

  const lastEl = document.getElementById('lastcharge');
  const pointsEl = document.getElementById('points');
  const getStatus = async () => {
    try { const r = await fetch('/_aiop/ledger/status'); return r.ok ? await r.json() : null; } catch (e) { return null; }
  };
  // 序號守衛：舊回應晚到不得蓋掉新值（平台餘額刷新同做法）
  const pointsGuard = createSeqGuard();
  const outcomeGuard = createSeqGuard();
  let baseSeq = null; // 載入時的 seq：之前的 paid 結果屬於上一場，不顯示
  async function refreshPoints() {
    const current = pointsGuard.begin();
    const s = await getStatus();
    if (s && current()) pointsEl.textContent = balanceText(s.balanceUsd);
  }
  async function refreshOutcome() {
    const current = outcomeGuard.begin();
    const s = await getStatus();
    if (!s || !current()) return;
    if (baseSeq === null) baseSeq = s.seq;
    lastEl.textContent = shouldShow(baseSeq, s.seq) ? outcomeText(s.outcome) : '';
  }
  await Promise.all([refreshPoints(), refreshOutcome()]); // 先記下起始 seq 再載入項目頁，避免漏掉第一個請求的結果
  iframe.src = cfg.iframeSrc;

  let locked = false;
  const lock = document.getElementById('lock');
  lock.addEventListener('click', () => {
    locked = !locked;
    lock.textContent = locked ? '鎖定狀態：開' : '鎖定狀態：關';
    // 只變 hash，iframe 不會重新載入；頁面內 hashchange 會處理
    iframe.src = iframeSrcFor(cfg.iframeSrc, locked);
  });

  // 上傳：外框代傳。XHR 為了上傳進度；X-Aiop-Frame 讓閘道只收外框自己發的請求（同 fetch）
  const { createUploader } = await import('/_aiop/upload-core.mjs');
  const uploader = createUploader({
    item: cfg.item,
    url: '/v1/vendor-files/' + cfg.item + '/upload',
    headers: () => ({ 'x-aiop-frame': '1' }),
    post: (msg, transfer) => iframe.contentWindow.postMessage(msg, '*', transfer),
    makeXhr: () => new XMLHttpRequest(),
  });
  abortOnReload({ win: window, uploader });

  const inflight = { n: 0 };
  const deps = {
    uploader,
    get iframeWindow() { return iframe.contentWindow; },
    item: cfg.item,
    validate: validateMessage,
    maxInflight: MAX_INFLIGHT,
    responseHeaders: RESPONSE_HEADERS,
    inflight,
    doFetch: (p, init) => fetch(p, init),
    post: (msg, transfer) => iframe.contentWindow.postMessage(msg, '*', transfer),
    setHeight: (h) => { iframe.style.height = Math.ceil(h) + 'px'; },
    warn: (m) => console.warn(m),
    // 「本次」每次 paid 請求結束（含被擋）都更新；點數只在寫入成功後重抓（同平台：預扣不顯示、扣款後才變）
    onReply: (r) => { refreshOutcome(); if (isWriteOk(r.method, r.ok)) refreshPoints(); },
  };
  window.addEventListener('message', (ev) => { handleMessage(ev, deps).then(() => {}, () => {}); });
}

if (typeof document !== 'undefined') boot();
