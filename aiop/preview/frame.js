// 預覽外框：沙箱 iframe 與本機閘道之間的橋。權威檢查是 frame-guard.mjs 的 validateMessage。
// handleMessage 是純函式（依賴全由 deps 注入），方便不開瀏覽器測試。

const enc = new TextEncoder();
const FETCH_TIMEOUT_MS = 300000; // 同 bridge 的逾時量級；後端卡住時要釋放名額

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

// 回傳 'dropped' | 'resized' | 'replied'
export async function handleMessage(event, deps) {
  if (event.source !== deps.iframeWindow) {
    deps.warn('外框丟棄來源不明的訊息');
    return 'dropped';
  }
  const data = event.data;
  const v = deps.validate(data, deps.item);
  if (!v.ok) {
    deps.warn('外框丟棄不合規的訊息:' + v.reason);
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
    } finally {
      clearTimeout(timer);
    }
  } catch (e) {
    errorReply(deps, msg.id, 502, 'frame_fetch_failed');
  } finally {
    deps.inflight.n--;
  }
  return 'replied';
}

async function boot() {
  const { validateMessage, MAX_INFLIGHT, RESPONSE_HEADERS } = await import('/_aiop/frame-guard.mjs');
  const cfg = JSON.parse(document.getElementById('aiop-cfg').textContent);
  const iframe = document.getElementById('vendor');
  document.getElementById('title').textContent = cfg.title;
  document.getElementById('points').textContent = cfg.points;
  if (cfg.mode === 'dev') document.getElementById('devbanner').hidden = false;
  iframe.src = cfg.iframeSrc;

  let locked = false;
  const lock = document.getElementById('lock');
  lock.addEventListener('click', () => {
    locked = !locked;
    lock.textContent = locked ? '鎖定狀態：開' : '鎖定狀態：關';
    // 只變 hash，iframe 不會重新載入；頁面內 hashchange 會處理
    iframe.src = iframeSrcFor(cfg.iframeSrc, locked);
  });

  const inflight = { n: 0 };
  const deps = {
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
  };
  window.addEventListener('message', (ev) => { handleMessage(ev, deps); });
}

if (typeof document !== 'undefined') boot();
