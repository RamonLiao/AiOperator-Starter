// 預覽用假閘道：模擬平台把瀏覽器請求轉給廠商後端並補 X-Aip-* 標頭，以及 KV 回呼。
// 只給本機預覽；僅用 node 內建模組。
import http from 'node:http';
import crypto from 'node:crypto';
import { checkVendorPath, RESPONSE_HEADERS } from '../frame-guard.mjs';
import { KEY_RE, PREFIX_RE, VALUE_MAX } from './kv-store.mjs';

const TOKEN_TTL_MS = 300 * 1000;
// 平台廠商路由的 body 上限（ops DEFAULT_MAX_BODY＝256KiB）；與外框 bridge 的 MAX_BODY 是不同層
const VENDOR_BODY_MAX = 262144;
const METHODS = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'];
const FORWARD_REQ_HEADERS = ['content-type', 'accept'];
// 對齊平台 aip/api/routes/vendor_proxy.py：整趟（送出＋讀完 body）總時限 60 秒、回應上限 10MiB（原始位元組）、
// 回應一律強制這組標頭（廠商內容不得在平台網域執行 script、不得被共用快取）
const UPSTREAM_TOTAL_MS = 60000;
const MAX_RESPONSE_BYTES = 10 * 1024 * 1024;
export const VENDOR_FORCED_HEADERS = {
  'content-security-policy': "sandbox; default-src 'none'",
  'x-content-type-options': 'nosniff',
  'cache-control': 'private, no-store',
};

// Content-Encoding 不是空／identity 即拒絕（平台同：不解碼，防壓縮炸彈）
function isEncoded(h) {
  const v = h['content-encoding'];
  if (v === undefined) return false;
  return String(v).split(',').some((t) => !['', 'identity'].includes(t.trim().toLowerCase()));
}

function json(res, status, obj) {
  const b = Buffer.from(JSON.stringify(obj));
  res.writeHead(status, { 'content-type': 'application/json', 'content-length': b.length });
  res.end(b);
}
const err = (res, status, code) => json(res, status, { error: code });

// 讀 body；超過 limit 回 null（不再累積）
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

const UTF8 = new TextDecoder('utf-8', { fatal: true });

function badString(x) {
  return x.includes('\u0000') || !x.isWellFormed();
}

// 對齊平台 kv.py：UTF-8 嚴格、拒 NaN/Infinity/超大數字、NUL、lone surrogate；迭代走訪不遞迴
function parseJson(raw) {
  const v = JSON.parse(UTF8.decode(raw)); // 非法 UTF-8／非 JSON 都會丟例外
  const stack = [v];
  while (stack.length) {
    const x = stack.pop();
    if (typeof x === 'string') {
      if (badString(x)) throw new Error('bad_string');
    } else if (typeof x === 'number') {
      if (!Number.isFinite(x)) throw new Error('bad_number');
    } else if (Array.isArray(x)) {
      for (const y of x) stack.push(y);
    } else if (x !== null && typeof x === 'object') {
      for (const k of Object.keys(x)) {
        if (badString(k)) throw new Error('bad_key_string');
        stack.push(x[k]);
      }
    }
  }
  return v;
}

export function createGateway({ item, upstream, kv, mid = '1', staffid = '1', now = Date.now,
  totalTimeoutMs = UPSTREAM_TOTAL_MS, maxResponseBytes = MAX_RESPONSE_BYTES }) {
  const tokens = new Map(); // token -> {scope, exp}
  const scope = `${item}|${mid}|${staffid}`;
  const up = new URL(upstream);

  function issueToken() {
    const t = now();
    for (const [k, v] of tokens) if (v.exp <= t) tokens.delete(k);
    const tok = crypto.randomBytes(32).toString('base64url');
    tokens.set(tok, { scope, exp: t + TOKEN_TTL_MS });
    return tok;
  }

  function verify(req) {
    const tok = req.headers['x-aip-callback-token'];
    if (typeof tok !== 'string') return null;
    const e = tokens.get(tok);
    if (!e) return null;
    if (e.exp <= now()) { tokens.delete(tok); return null; }
    return e;
  }

  async function handleVendor(req, res) {
    // 所有 /v1/vendor/* 回應（含錯誤）一律帶強制標頭；writeHead 會合併 setHeader 的值
    for (const [k, v] of Object.entries(VENDOR_FORCED_HEADERS)) res.setHeader(k, v);
    try {
      if (!METHODS.includes(req.method)) return err(res, 405, 'method_not_allowed');
      const chk = checkVendorPath(req.url, item);
      if (!chk.ok) {
        if (chk.reason === 'outside_vendor_prefix') return err(res, 404, 'not_found');
        return err(res, 400, 'bad_path');
      }
      const body = await readBody(req, VENDOR_BODY_MAX);
      if (body === null) return err(res, 413, 'payload_too_large');
      const headers = {};
      for (const h of FORWARD_REQ_HEADERS) if (req.headers[h] !== undefined) headers[h] = req.headers[h];
      headers['x-aip-mid'] = mid;
      headers['x-aip-staffid'] = staffid;
      headers['x-aip-request-id'] = crypto.randomUUID();
      headers['x-aip-callback-token'] = issueToken();
      headers['accept-encoding'] = 'identity'; // 平台同：不收壓縮回應
      if (body.length > 0) headers['content-length'] = String(body.length);

      // 同平台：整個回應讀進記憶體（上限 maxResponseBytes）才回給瀏覽器，這樣超限／逾時能回乾淨的錯誤碼
      let settled = false;
      let timer;
      let ureq;
      const finish = (fn) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        fn();
      };
      const abort = (status, code) => finish(() => {
        ureq.destroy();
        if (!res.headersSent) err(res, status, code); else res.destroy();
      });
      ureq = http.request({
        hostname: up.hostname, port: up.port, method: req.method, path: chk.path, headers,
      }, (ures) => {
        if (isEncoded(ures.headers)) { ures.resume(); return abort(502, 'backend_unavailable'); }
        const chunks = [];
        let n = 0;
        ures.on('data', (c) => {
          if (settled) return;
          n += c.length;
          if (n > maxResponseBytes) { chunks.length = 0; return abort(502, 'backend_response_too_large'); }
          chunks.push(c);
        });
        ures.on('end', () => finish(() => {
          const data = Buffer.concat(chunks);
          const out = {};
          for (const h of RESPONSE_HEADERS) if (ures.headers[h] !== undefined) out[h] = ures.headers[h];
          out['content-length'] = data.length;
          res.writeHead(ures.statusCode, out);
          res.end(data);
        }));
        ures.on('error', () => abort(502, 'backend_unavailable'));
        ures.on('aborted', () => abort(502, 'backend_unavailable'));
      });
      timer = setTimeout(() => abort(504, 'backend_timeout'), totalTimeoutMs);
      ureq.on('error', () => abort(502, 'backend_unavailable'));
      // 瀏覽器端中斷 → 不再替它等後端
      res.on('close', () => { if (!settled) { settled = true; clearTimeout(timer); ureq.destroy(); } });
      ureq.end(body);
    } catch (e) {
      if (!res.headersSent) err(res, 502, 'backend_unavailable');
    }
  }

  async function handleCallback(req, res) {
    try {
      // 檢查順序同平台：token → key → body 大小 → json → store
      const claims = verify(req);
      if (!claims) return err(res, 401, 'invalid_token');
      const u = new URL(req.url, 'http://x');
      const p = u.pathname;
      if (p === '/_aiop/callback/kv') {
        if (req.method !== 'GET') return err(res, 405, 'method_not_allowed');
        const prefix = u.searchParams.get('prefix') || '';
        if (!PREFIX_RE.test(prefix)) return err(res, 400, 'bad_key');
        return json(res, 200, { keys: kv.list(claims.scope, prefix) });
      }
      const m = /^\/_aiop\/callback\/kv\/(.*)$/.exec(p);
      if (!m) return err(res, 404, 'not_found');
      let key;
      try { key = decodeURIComponent(m[1]); } catch (e) { return err(res, 400, 'bad_key'); }
      if (!KEY_RE.test(key)) return err(res, 400, 'bad_key');

      if (req.method === 'GET') {
        const v = kv.get(claims.scope, key);
        if (v === undefined) return err(res, 404, 'not_found');
        const b = Buffer.from(JSON.stringify(v));
        res.writeHead(200, { 'content-type': 'application/json', 'content-length': b.length });
        return res.end(b);
      }
      if (req.method === 'DELETE') {
        kv.del(claims.scope, key);
        res.writeHead(204); return res.end();
      }
      if (req.method === 'PUT') {
        const raw = await readBody(req, VALUE_MAX);
        if (raw === null) return err(res, 413, 'value_too_large');
        let val;
        try { val = parseJson(raw); } catch (e) { return err(res, 400, 'bad_json'); }
        const r = kv.set(claims.scope, key, val);
        if (r.error) return err(res, r.status, r.error);
        res.writeHead(204); return res.end();
      }
      return err(res, 405, 'method_not_allowed');
    } catch (e) {
      if (!res.headersSent) err(res, 500, 'internal');
    }
  }

  return { handleVendor, handleCallback };
}
