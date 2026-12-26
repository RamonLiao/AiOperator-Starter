// AI 營運官 — 沙箱 iframe 內的 fetch 橋。
// 廠商頁跑在 sandbox（null origin）＋ CSP connect-src 'none'，無法直接連線；
// 本檔把對 /v1/vendor/<本項目>/… 的 fetch 改成 postMessage 交給外框代發，其餘 fetch 維持原樣（會被 CSP 擋）。
// 這裡的代號解析與路徑前綴檢查只是「第一層」；權威檢查在外框的 frame-guard.mjs，不可依賴本檔。
// 本檔是 classic script，不能 import；MAX_INFLIGHT 抄自 frame-guard.mjs，兩處要一起改。
// 只用 Node 22／常青瀏覽器支援的語法。
(function () {
  'use strict';

  var MAX_INFLIGHT = 16; // 同 frame-guard.mjs 的 MAX_INFLIGHT
  var MAX_UPLOAD = 52428800; // 同 frame-guard.mjs 的 MAX_UPLOAD
  var MAX_UPLOADS = 2; // 同 frame-guard.mjs 的 MAX_UPLOADS
  // 上傳時限（從送出起算，不含排隊）：後端收 body 600 秒 < 外框 660 秒（upload-core.mjs）< 本檔 700 秒，
  // 外框的 504 才回得來。常數由平台端測試鎖住。
  var UPLOAD_TIMEOUT_MS = 700000;
  // 舊版外框不認得 upload 訊息、不會回任何東西；新版外框收到會立刻回 progress 0 當確認。
  var UPLOAD_CONFIRM_MS = 10000;
  // 單一請求等外框回應的上限（300 秒只是外層保險）。平台閘道對廠商後端的總時限是 60 秒，
  // 預覽閘道同（逾時回 504「服務回應逾時」），所以廠商端點要在 60 秒內回完，不要靠這個上限。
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
    // 頁面不再等這個請求：已送出的要告訴外框（外框關掉確認扣點框）。呼叫端都先 pending.delete，所以最多送一次
    function tellAbort() {
      if (entry.sent) post({ aiop: 1, type: 'fetch_abort', id: id });
    }
    entry.timer = setTimeout(function () {
      if (pending.delete(id)) { tellAbort(); entry.reject(new TypeError('請求逾時')); }
    }, REQUEST_TIMEOUT_MS);

    var sig = req.signal;
    if (sig) {
      var onAbort = function () {
        if (pending.delete(id)) { clearTimeout(entry.timer); tellAbort(); entry.reject(new DOMException('The operation was aborted.', 'AbortError')); }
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
      entry.sent = true;
    }, function (e) {
      if (pending.delete(id)) { clearTimeout(entry.timer); entry.reject(e); }
    });
    return result;
  }

  window.fetch = bridgedFetch;

  // ---- window.aiop.upload：檔案交給外框代傳（沙箱頁 connect-src 'none'，自己連不出去）----
  var uploads = new Map(); // id → entry（只放已送出的）
  var uploadQueue = [];
  var uploadSeq = 0;

  // 超過 1024（frame-guard 的 name 上限）時保留副檔名再截；同 upload-core.mjs 的 sanitizeFilename（max=1024），
  // 兩邊結果由 bridge.test.mjs 鎖住。外框之後還會再截到 255。
  var NAME_MAX = 1024;
  var EXT_MAX = 32;
  function clampName(s) {
    s = s.replace(/[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/g, '_');
    if (s.length > NAME_MAX) {
      var dot = s.lastIndexOf('.');
      var ext = dot > 0 && s.length - dot <= EXT_MAX ? s.slice(dot) : '';
      var base = s.slice(0, NAME_MAX - ext.length);
      if (/[\ud800-\udbff]$/.test(base)) base = base.slice(0, -1);
      s = base + ext;
    }
    return s;
  }

  function uploadError(message, status, code) {
    var e = new Error(message);
    e.status = status;
    e.code = code;
    return e;
  }

  function releaseUpload(entry) {
    uploads.delete(entry.id);
    clearTimeout(entry.confirmTimer);
    clearTimeout(entry.timer);
    if (entry.signal && entry.onAbort) entry.signal.removeEventListener('abort', entry.onAbort);
  }

  // 結束（成功或失敗）一個已送出的上傳，名額讓給排隊中的下一個
  function settleUpload(entry, err, value, tellFrame) {
    if (!uploads.has(entry.id)) return;
    releaseUpload(entry);
    if (tellFrame) post({ aiop: 1, type: 'upload_abort', id: entry.id });
    if (err) entry.reject(err); else entry.resolve(value);
    pumpUploads();
  }

  function sendUpload(entry) {
    uploads.set(entry.id, entry);
    entry.confirmTimer = setTimeout(function () {
      settleUpload(entry, uploadError('外框不支援上傳，請重新整理平台頁面', 0, 'unsupported'), null, true);
    }, UPLOAD_CONFIRM_MS);
    entry.timer = setTimeout(function () {
      settleUpload(entry, uploadError('上傳逾時', 504, 'timeout'), null, true);
    }, UPLOAD_TIMEOUT_MS);
    // File 不能 transfer，用結構化複製（內容不會先讀進記憶體）
    post({ aiop: 1, type: 'upload', id: entry.id, name: entry.name, file: entry.file });
  }

  function pumpUploads() {
    while (uploads.size < MAX_UPLOADS && uploadQueue.length > 0) sendUpload(uploadQueue.shift());
  }

  window.addEventListener('message', function (ev) {
    if (ev.source !== window.parent) return;
    var d = ev.data;
    if (!d || typeof d !== 'object' || d.aiop !== 1 || (d.type !== 'progress' && d.type !== 'response')) return;
    var entry = uploads.get(d.id);
    if (!entry) return;
    if (d.type === 'progress') {
      clearTimeout(entry.confirmTimer);
      if (entry.onProgress && typeof d.loaded === 'number' && typeof d.total === 'number') {
        try { entry.onProgress(d.loaded, d.total); } catch (e) { /* 頁面的回呼出錯不影響上傳 */ }
      }
      return;
    }
    var body = null;
    try {
      body = JSON.parse(new TextDecoder().decode(d.body));
    } catch (e) { /* 非 JSON（例如 WAF 的 HTML）→ 下面當 network */ }
    var ok = d.status >= 200 && d.status < 300;
    if (ok && body && typeof body === 'object' && typeof body.file_id === 'string') {
      settleUpload(entry, null, body, false);
    } else if (!ok && body && typeof body === 'object' && typeof body.error === 'string') {
      settleUpload(entry, uploadError('上傳失敗：' + body.error, d.status, body.error), null, false);
    } else {
      settleUpload(entry, uploadError('上傳失敗：回應格式不符', d.status, 'network'), null, false);
    }
  });

  function upload(file, opts) {
    opts = opts || {};
    if (typeof Blob !== 'function' || !(file instanceof Blob)) {
      return Promise.reject(new TypeError('upload 只接受 File 或 Blob'));
    }
    var signal = opts.signal || null;
    if (signal && signal.aborted) return Promise.reject(uploadError('已中止', 0, 'aborted'));
    // 與外框相同的結果代碼；外框還是會再驗一次（那才是權威）
    if (file.size > MAX_UPLOAD) return Promise.reject(uploadError('檔案超過 50 MiB', 413, 'too_large'));
    if (file.size === 0) return Promise.reject(uploadError('檔案是空的', 400, 'empty_file'));
    var name = typeof file.name === 'string' && file.name.length > 0 ? clampName(file.name) : 'upload.bin';
    var entry = {
      id: 'u' + (++uploadSeq) + '-' + Math.random().toString(36).slice(2, 10),
      file: file,
      name: name,
      onProgress: typeof opts.onProgress === 'function' ? opts.onProgress : null,
      signal: signal,
    };
    var result = new Promise(function (resolve, reject) { entry.resolve = resolve; entry.reject = reject; });
    if (signal) {
      entry.onAbort = function () {
        var qi = uploadQueue.indexOf(entry);
        if (qi >= 0) { // 還在排隊：外框不知道有這個上傳，不必通知
          uploadQueue.splice(qi, 1);
          signal.removeEventListener('abort', entry.onAbort);
          entry.reject(uploadError('已中止', 0, 'aborted'));
          return;
        }
        settleUpload(entry, uploadError('已中止', 0, 'aborted'), null, true);
      };
      signal.addEventListener('abort', entry.onAbort);
    }
    uploadQueue.push(entry);
    pumpUploads();
    return result;
  }

  // ---- window.aiop.confirmTool：請使用者在平台外框確認一個平台工具 ----
  // 頁面只給確認單編號、只拿得到 status；框裡的內容由平台外框自己讀取與顯示。
  var TOOL_ACK_MS = 10000; // 舊版外框不認得這個訊息、不會回任何東西
  var TOOL_WAIT_MS = 660000; // 要大於確認單的有效時間，外框自己到期的結果才回得來
  var TOOL_STATUS = ['approved', 'declined', 'expired', 'busy'];
  var confirms = new Map();
  var confirmSeq = 0;

  function takeConfirm(id) {
    var entry = confirms.get(id);
    if (!entry) return null;
    confirms.delete(id);
    clearTimeout(entry.ackTimer);
    clearTimeout(entry.timer);
    return entry;
  }

  // 頁面不再等了：清掉紀錄並請外框關框
  function dropConfirm(id) {
    var entry = takeConfirm(id);
    if (entry) post({ aiop: 1, type: 'tool_confirm_abort', id: id });
    return entry;
  }

  function confirmTool(confirmId) {
    if (typeof confirmId !== 'string' || !/^[A-Za-z0-9_-]{22,64}$/.test(confirmId)) {
      return Promise.reject(new TypeError('confirmTool 的確認編號格式不正確'));
    }
    var id = 't' + (++confirmSeq) + '-' + Math.random().toString(36).slice(2, 10);
    var entry = {};
    var result = new Promise(function (resolve, reject) { entry.resolve = resolve; entry.reject = reject; });
    confirms.set(id, entry);
    entry.ackTimer = setTimeout(function () {
      var e = dropConfirm(id);
      if (e) e.reject(new TypeError('外框不支援確認，請重新整理平台頁面'));
    }, TOOL_ACK_MS);
    entry.timer = setTimeout(function () {
      var e = dropConfirm(id);
      if (e) e.resolve({ status: 'expired' });
    }, TOOL_WAIT_MS);
    post({ aiop: 1, type: 'tool_confirm', id: id, confirmId: confirmId });
    return result;
  }

  window.addEventListener('message', function (ev) {
    if (ev.source !== window.parent) return;
    var d = ev.data;
    if (!d || typeof d !== 'object' || d.aiop !== 1) return;
    if (d.type === 'tool_confirm_ack') {
      var waiting = confirms.get(d.id);
      if (waiting) clearTimeout(waiting.ackTimer);
    } else if (d.type === 'tool_confirm_result') {
      var entry = takeConfirm(d.id);
      if (!entry) return;
      if (TOOL_STATUS.indexOf(d.status) >= 0) entry.resolve({ status: d.status });
      else entry.reject(new TypeError('外框回應格式錯誤'));
    }
  });

  window.addEventListener('pagehide', function () {
    Array.from(confirms.keys()).forEach(function (id) {
      var e = dropConfirm(id);
      if (e) e.resolve({ status: 'expired' });
    });
  });

  // 不覆蓋既有的 window.aiop（其他能力共用這個物件）
  var aiop = window.aiop && typeof window.aiop === 'object' ? window.aiop : (window.aiop = {});
  aiop.upload = upload;
  aiop.confirmTool = confirmTool;

  // 載入時先告訴外框「新頁面來了」：外框據此中止上一個頁面留下的上傳。放在所有 listener 安裝之後、
  // 頁面程式之前（本檔在 <head> 最前面）；同一個 window 的 postMessage 保序，所以 hello 必先於本頁任何 upload。
  // 舊外框收到會當不合法訊息丟棄，無副作用。
  post({ aiop: 1, type: 'hello' });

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
