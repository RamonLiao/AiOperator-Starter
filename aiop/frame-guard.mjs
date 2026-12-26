// 外框訊息驗證：沙箱 iframe（廠商頁）與平台之間的安全邊界。
// 瀏覽器與 Node 共用；只用 ES2020 語法，不依賴 Node 專屬模組。

export const MAX_BODY = 10 * 1024 * 1024;
export const MAX_INFLIGHT = 16;
export const MAX_UPLOAD = 52428800; // 50 MiB，只算檔案本身；與平台後端的單檔上限相同
export const WAF_PAD_LEN = 9000; // 上傳 body 前的墊料長度；與平台後端相同
export const MAX_UPLOADS = 2; // 同時上傳數（與 fetch 的 MAX_INFLIGHT 分開計）
// hello：bridge 載入時送一次，外框據此中止上一個頁面留下的上傳（同 window 的 postMessage 保序，必先於該頁任何 upload）
export const MSG_TYPES = ['fetch', 'resize', 'upload', 'upload_abort', 'hello', 'fetch_abort', 'tool_confirm', 'tool_confirm_abort'];
export const RESPONSE_HEADERS = ['content-type', 'content-disposition'];

export const VENDOR_PAGE_HEADERS = {
  'Content-Security-Policy':
    "sandbox allow-scripts allow-forms allow-downloads allow-popups; default-src 'self'; connect-src 'none'; frame-ancestors 'self'",
  'Access-Control-Allow-Origin': '*',
  'X-Content-Type-Options': 'nosniff',
};

const ITEM_RE = /^[a-z][a-z0-9_]{2,63}$/;
// 確認單編號：外框會拼進帶登入憑證的網址，只收 URL 安全字元
const CONFIRM_ID_RE = /^[A-Za-z0-9_-]{22,64}$/;
const METHODS = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'];
const ALLOWED_REQ_HEADERS = ['content-type', 'accept'];

export function itemFromPath(pathname) {
  if (typeof pathname !== 'string') return null;
  const m = /^\/vendor-pages\/([^/]+)\/[^/]+(?:\/|$)/.exec(pathname);
  if (!m) return null;
  return ITEM_RE.test(m[1]) ? m[1] : null;
}

export function checkVendorPath(path, item) {
  if (typeof path !== 'string' || typeof item !== 'string' || !ITEM_RE.test(item)) {
    return { ok: false, reason: 'bad_path' };
  }
  if (path[0] !== '/') return { ok: false, reason: 'not_absolute' };
  if (path.includes('#')) return { ok: false, reason: 'fragment' };
  if (path.includes('\\')) return { ok: false, reason: 'backslash' };
  if (/[\u0000- \u007f]/.test(path)) return { ok: false, reason: 'control_char' };
  const q = path.indexOf('?');
  const pathOnly = q === -1 ? path : path.slice(0, q);
  // 編碼檢查只限 path；query 內的 %2F 等屬正常用法
  if (/%2e|%2f|%5c/i.test(pathOnly)) return { ok: false, reason: 'encoded_path_char' };
  const prefix = '/v1/vendor/' + item + '/';
  if (!pathOnly.startsWith(prefix)) return { ok: false, reason: 'outside_vendor_prefix' };
  const segs = pathOnly.slice(prefix.length).split('/');
  for (let i = 0; i < segs.length; i++) {
    const s = segs[i];
    if (s === '.' || s === '..') return { ok: false, reason: 'dot_segment' };
    if (s === '' && i !== segs.length - 1) return { ok: false, reason: 'empty_segment' };
  }
  return { ok: true, path };
}

function validId(id) {
  return typeof id === 'string' && id.length > 0 && id.length <= 64;
}

function validateUpload(data) {
  if (!validId(data.id)) return { ok: false, reason: 'bad_id' };
  // id 合法的失敗一定要回 response（replyId／status），否則頁面會一直佔上傳名額
  const fail = (reason, status) => ({ ok: false, reason, status, replyId: data.id });
  if (typeof Blob !== 'function' || !(data.file instanceof Blob)) return fail('bad_file', 400);
  if (typeof data.name !== 'string' || data.name.length > 1024) return fail('bad_name', 400);
  if (data.file.size > MAX_UPLOAD) return fail('too_large', 413);
  if (data.file.size === 0) return fail('empty_file', 400);
  return { ok: true, msg: { aiop: 1, type: 'upload', id: data.id, name: data.name, file: data.file } };
}

function bodyBytes(body) {
  if (body === null || body === undefined) return 0;
  if (typeof body === 'string') return new TextEncoder().encode(body).length;
  if (body instanceof ArrayBuffer) return body.byteLength;
  return -1;
}

export function validateMessage(data, item) {
  if (data === null || typeof data !== 'object' || Array.isArray(data)) {
    return { ok: false, reason: 'not_object' };
  }
  if (data.aiop !== 1) return { ok: false, reason: 'bad_version' };
  if (!MSG_TYPES.includes(data.type)) return { ok: false, reason: 'bad_type' };

  if (data.type === 'resize') {
    const h = data.height;
    if (typeof h !== 'number' || !Number.isFinite(h) || h < 0 || h > 100000) {
      return { ok: false, reason: 'bad_height' };
    }
    return { ok: true, msg: { aiop: 1, type: 'resize', height: h } };
  }

  if (data.type === 'hello') return { ok: true, msg: { aiop: 1, type: 'hello' } };
  if (data.type === 'upload') return validateUpload(data);
  // tool_confirm：請外框開平台工具的確認框。只帶編號；框裡的內容由外框自己向平台讀
  if (data.type === 'tool_confirm') {
    if (!validId(data.id)) return { ok: false, reason: 'bad_id' };
    if (typeof data.confirmId !== 'string' || !CONFIRM_ID_RE.test(data.confirmId)) return { ok: false, reason: 'bad_confirm_id' };
    return { ok: true, msg: { aiop: 1, type: 'tool_confirm', id: data.id, confirmId: data.confirmId } };
  }
  // fetch_abort：bridge 不再等某個 fetch 了（頁面中止或逾時），外框據此關掉確認扣點框
  if (data.type === 'upload_abort' || data.type === 'fetch_abort' || data.type === 'tool_confirm_abort') {
    if (!validId(data.id)) return { ok: false, reason: 'bad_id' };
    return { ok: true, msg: { aiop: 1, type: data.type, id: data.id } };
  }

  // fetch
  if (typeof data.id !== 'string' || data.id.length === 0 || data.id.length > 64) {
    return { ok: false, reason: 'bad_id' };
  }
  if (!METHODS.includes(data.method)) return { ok: false, reason: 'bad_method' };
  const p = checkVendorPath(data.path, item);
  if (!p.ok) return { ok: false, reason: p.reason };

  const headers = {};
  if (data.headers !== null && typeof data.headers === 'object' && !Array.isArray(data.headers)) {
    for (const k of Object.keys(data.headers)) {
      const lk = k.toLowerCase();
      if (ALLOWED_REQ_HEADERS.includes(lk) && typeof data.headers[k] === 'string') {
        headers[lk] = data.headers[k];
      }
    }
  }

  const body = data.body === undefined ? null : data.body;
  const n = bodyBytes(body);
  if (n < 0) return { ok: false, reason: 'bad_body' };
  if (n > MAX_BODY) return { ok: false, reason: 'body_too_large' };

  return { ok: true, msg: { aiop: 1, type: 'fetch', id: data.id, method: data.method, path: p.path, headers, body } };
}
