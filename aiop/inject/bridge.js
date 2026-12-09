// AI 營運官 — 沙箱 iframe 內的 fetch 橋。
// 廠商頁跑在 sandbox（null origin）＋ CSP connect-src 'none'，無法直接連線；
// 本檔把對 /v1/vendor/<本項目>/… 的 fetch 改成 postMessage 交給外框代發，其餘 fetch 維持原樣（會被 CSP 擋）。
// 這裡的代號解析與路徑前綴檢查只是「第一層」；權威檢查在外框的 frame-guard.mjs，不可依賴本檔。
// 本檔是 classic script，不能 import；MAX_INFLIGHT 抄自 frame-guard.mjs，兩處要一起改。
// 只用 Node 20／常青瀏覽器支援的語法。
(function () {
  'use strict';

  var MAX_INFLIGHT = 16; // 同 frame-guard.mjs 的 MAX_INFLIGHT
  // 單一請求等外框回應的上限（300 秒只是外層保險）。平台閘道對廠商後端的總時限是 60 秒，
  // 預覽閘道同（逾時回 504 backend_timeout），所以廠商端點要在 60 秒內回完，不要靠這個上限。
  // 逾時要釋放名額，否則外框拒收（不回應）的請求會永久佔住 16 個名額。
  // 測試可在載入前設 window.__aiopTestTimeoutMs 縮短；正式環境沒人設，用預設值。
  var REQUEST_TIMEOUT_MS = typeof window.__aiopTestTimeoutMs === 'number' ? window.__aiopTestTimeoutMs : 300000;

  var m = /^\/vendor-pages\/([^/]+)\/[^/]+(?:\/|$)/.exec(location.pathname);
  var item = m && /^[a-z][a-z0-9_]{2,63}$/.test(m[1]) ? m[1] : null;
  var prefix = item ? '/v1/vendor/' + item + '/' : null;

  var origFetch = window.fetch ? window.fetch.bind(window) : null;
  var pending = new Map();
  var seq = 0;

  function post(msg, transfer) {
    window.parent.postMessage(msg, '*', transfer || []);
  }

  window.addEventListener('message', function (ev) {
    if (ev.source !== window.parent) return;
    var d = ev.data;
    if (!d || typeof d !== 'object' || d.aiop !== 1 || d.type !== 'response') return;
    var p = pending.get(d.id);
    if (!p) return;
    pending.delete(d.id);
    clearTimeout(p.timer);
    try {
      p.resolve(new Response(d.body == null ? null : d.body, { status: d.status, headers: d.headers || {} }));
    } catch (e) {
      p.reject(new TypeError('外框回應格式錯誤'));
    }
  });

  function bridgedFetch(input, init) {
    var req;
    try {
      var src = typeof input === 'object' && input !== null && typeof input.url === 'string'
        ? input
        : new URL(String(input), location.href).href;
      req = new Request(src, init);
    } catch (e) {
      return origFetch ? origFetch(input, init) : Promise.reject(e);
    }
    var u = new URL(req.url);
    var self = new URL(location.href);
    if (!prefix || u.origin !== self.origin || u.pathname.indexOf(prefix) !== 0) {
      return origFetch ? origFetch(input, init) : Promise.reject(new TypeError('fetch 不可用'));
    }
    if (pending.size >= MAX_INFLIGHT) {
      return Promise.reject(new TypeError('請求太多，請稍後再試'));
    }
    var id = 'f' + (++seq) + '-' + Math.random().toString(36).slice(2, 10);
    // 先佔位再 await，避免並行請求繞過上限
    var entry = {};
    var result = new Promise(function (resolve, reject) {
      entry.resolve = resolve;
      entry.reject = reject;
    });
    pending.set(id, entry);
    entry.timer = setTimeout(function () {
      if (pending.delete(id)) entry.reject(new TypeError('請求逾時'));
    }, REQUEST_TIMEOUT_MS);

    var sig = req.signal;
    if (sig) {
      var onAbort = function () {
        if (pending.delete(id)) { clearTimeout(entry.timer); entry.reject(new DOMException('The operation was aborted.', 'AbortError')); }
      };
      if (sig.aborted) onAbort();
      else sig.addEventListener('abort', onAbort, { once: true });
    }

    var method = req.method.toUpperCase();
    var headers = {};
    var ct = req.headers.get('content-type');
    var ac = req.headers.get('accept');
    if (ct) headers['content-type'] = ct;
    if (ac) headers['accept'] = ac;

    var bodyP = method === 'GET' || method === 'HEAD' ? Promise.resolve(null) : req.arrayBuffer();
    bodyP.then(function (buf) {
      if (!pending.has(id)) return;
      var body = buf && buf.byteLength > 0 ? buf : null;
      post(
        { aiop: 1, id: id, type: 'fetch', path: u.pathname + u.search, method: method, headers: headers, body: body },
        body ? [body] : []
      );
    }, function (e) {
      if (pending.delete(id)) { clearTimeout(entry.timer); entry.reject(e); }
    });
    return result;
  }

  window.fetch = bridgedFetch;

  // 高度回報：外框依此調整 iframe 高度
  if (typeof ResizeObserver === 'function') {
    var last = -1;
    new ResizeObserver(function () {
      // 量內容高度（不是 scrollHeight：它會被 viewport 墊高，只增不減）
      var h = Math.ceil(document.documentElement.getBoundingClientRect().height);
      if (h === last) return;
      last = h;
      post({ aiop: 1, type: 'resize', height: h });
    }).observe(document.documentElement);
  }
})();
