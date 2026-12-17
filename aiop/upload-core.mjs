// 外框上傳核心：把頁面交來的 File 以 XHR（要上傳進度）POST 到平台。
// 平台外框（VendorFrame.tsx）與本機預覽外框共用；瀏覽器與 Node 共用，依賴全由參數注入。
// 訊息已由 frame-guard.mjs 的 validateMessage 驗過才會進來；這裡不信任任何訊息裡的網址。
import { MAX_UPLOADS, RESPONSE_HEADERS, WAF_PAD_LEN } from './frame-guard.mjs';

// 後端收 body 600 秒 < 外框 660 秒 < bridge 700 秒（平台端測試鎖住這個順序）
export const UPLOAD_TIMEOUT_MS = 660000;
const NAME_MAX = 255;
const EXT_MAX = 32; // 超過這長度的「副檔名」視為沒有副檔名
const enc = new TextEncoder();

// 孤立 surrogate 會讓 encodeURIComponent 丟 URIError → 先換成 _。再截到 255 並保留副檔名。
// max 預設 255；bridge.js（classic script，不能 import）以 1024 抄了同一份邏輯，bridge.test.mjs 鎖住兩邊結果相同。
export function sanitizeFilename(name, max = NAME_MAX) {
  let s = typeof name === 'string' ? name : '';
  s = s.replace(/[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/g, '_');
  if (s.length > max) {
    const dot = s.lastIndexOf('.');
    const ext = dot > 0 && s.length - dot <= EXT_MAX ? s.slice(dot) : '';
    let base = s.slice(0, max - ext.length);
    if (/[\ud800-\udbff]$/.test(base)) base = base.slice(0, -1); // 不留切半的 surrogate pair
    s = base + ext;
  }
  return s === '' ? 'upload.bin' : s;
}

function errorBody(code) {
  return enc.encode(JSON.stringify({ error: code })).buffer;
}

/**
 * @param {object} o
 * @param {string} o.item 項目代號（外框自己的 name）；只用於記錄，網址由呼叫端組好傳入 url
 * @param {string} o.url 完整上傳網址
 * @param {() => Record<string,string>} o.headers 每次送出時呼叫（登入憑證可能已更新）
 * @param {(msg: object, transfer?: Transferable[]) => void} o.post 回給 iframe
 * @param {() => XMLHttpRequest} o.makeXhr
 */
export function createUploader({ url, headers, post, makeXhr }) {
  const active = new Map(); // id → { xhr, timer, done }

  const respond = (id, status, hdrs, body) => {
    post({ aiop: 1, type: 'response', id, status, headers: hdrs, body }, body ? [body] : []);
  };
  const fail = (id, status, code) => respond(id, status, { 'content-type': 'application/json' }, errorBody(code));

  function finish(id) {
    const e = active.get(id);
    if (!e) return null;
    active.delete(id);
    clearTimeout(e.timer);
    return e;
  }

  function start(msg) {
    const { id, file } = msg;
    if (active.has(id)) { fail(id, 400, 'bad_id'); return; }
    if (active.size >= MAX_UPLOADS) { fail(id, 429, 'rate_limited'); return; } // 不排隊；排隊只在 bridge
    const total = file.size;
    const entry = { xhr: null, timer: null };
    active.set(id, entry);
    // 確認：讓 bridge 知道這個外框認得 upload（舊版外框不會回，bridge 10 秒後以 unsupported 失敗）
    post({ aiop: 1, type: 'progress', id, loaded: 0, total });
    try {
      const xhr = makeXhr();
      entry.xhr = xhr;
      xhr.open('POST', url);
      xhr.withCredentials = true;
      for (const [k, v] of Object.entries(headers())) xhr.setRequestHeader(k, v);
      xhr.setRequestHeader('Content-Type', 'application/octet-stream');
      xhr.setRequestHeader('X-Aiop-Filename', encodeURIComponent(sanitizeFilename(msg.name)));
      xhr.upload.onprogress = (ev) => {
        if (active.get(id) !== entry) return;
        const loaded = Math.min(total, Math.max(0, ev.loaded - WAF_PAD_LEN));
        post({ aiop: 1, type: 'progress', id, loaded, total });
      };
      xhr.onload = () => {
        if (!finish(id)) return;
        const h = {};
        for (const name of RESPONSE_HEADERS) {
          const v = xhr.getResponseHeader(name);
          if (v !== null && v !== undefined) h[name] = v;
        }
        respond(id, xhr.status, h, enc.encode(String(xhr.responseText ?? '')).buffer);
      };
      xhr.onerror = () => { if (finish(id)) fail(id, 502, 'network'); };
      xhr.onabort = () => {}; // 主動中止（abort／abortAll／逾時）時已處理，不回應
      entry.timer = setTimeout(() => {
        if (!finish(id)) return;
        try { xhr.abort(); } catch (e) { /* 已結束 */ }
        fail(id, 504, 'timeout');
      }, UPLOAD_TIMEOUT_MS);
      // 墊料先於檔案：ALB 的 WAF 只看 body 前 8KB，墊料讓檔頭不在其中（見 spec §2）
      xhr.send(new Blob(['0'.repeat(WAF_PAD_LEN), file]));
    } catch (e) {
      const cur = finish(id);
      if (cur && cur.xhr) { try { cur.xhr.abort(); } catch (e2) { /* ignore */ } }
      fail(id, 502, 'network');
    }
  }

  function abort(id) {
    const e = finish(id);
    if (e && e.xhr) { try { e.xhr.abort(); } catch (err) { /* ignore */ } }
  }

  // 外框主動中止（頁面重載、卸載、src 變更）：發起上傳的頁面若還在，要立刻知道（499 aborted），
  // 否則它的 Promise 要等 bridge 的 700 秒。舊頁的 id 在新頁不存在，會被忽略；卸載時 contentWindow 已不在，
  // post 可能丟例外或無處可送，吞掉。使用者自己取消（abort(id)）維持不回訊息。舊 XHR 的 progress／結果仍不送。
  function abortAll() {
    for (const id of [...active.keys()]) {
      abort(id);
      try { fail(id, 499, 'aborted'); } catch (e) { /* 頁面已不在 */ }
    }
  }

  return { start, abort, abortAll };
}
