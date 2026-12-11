// fetch provider：本機真抓網頁，守衛同平台（SSRF 防禦全部在送出前）：
//   只收 http／https、不收帳密、只收預設埠、主機不得是 IP 字面值（含數字形式 2130706433／0x7f.1，WHATWG URL 先正規化）；
//   名稱解析出的「所有」位址都必須是公網才連；連線目標釘死在檢查過的那個 IP（Host／SNI 用原網域；不再解析 → 防 DNS rebinding）；
//   redirect 不自動跟隨、最多 3 跳，每一跳都重新檢查；回應限 2 MiB、只收 html／純文字、文字截到 20000 字。
// allowPrivateFetch（aiop.local.json）：放行 loopback／RFC1918／ULA（本機開發打自己的服務）；雲端 metadata／link-local 等仍一律擋；
//   放行時才允許非預設埠；每次放行都 log「平台上會被擋」。
import dns from 'node:dns';
import http from 'node:http';
import https from 'node:https';
import zlib from 'node:zlib';
import { CapError } from '../cap-router.mjs';
import { classifyIp, parseIp } from './ip.mjs';
import { classifyNetError, withTimeout } from './net.mjs';

export const FETCH_LIMITS = Object.freeze({ maxBytes: 2 * 1024 * 1024, maxChars: 20000, maxRedirects: 3, timeoutMs: 15000 });
const ALLOWED_TYPES = ['text/html', 'text/plain', 'application/xhtml+xml'];
const DEFAULT_PORT = { 'http:': '80', 'https:': '443' };
const HOST_RE = /^[a-z0-9.-]+$/;
const REDIRECTS = new Set([301, 302, 303, 307, 308]);
const CONNECT_FAIL = new Set(['ECONNREFUSED', 'ENETUNREACH', 'EHOSTUNREACH', 'ETIMEDOUT', 'EADDRNOTAVAIL']);
const UA = 'AiopPreview-Fetch/1.0';

class Blocked extends Error {}
class Upstream extends Error {}

export async function defaultResolver(host) {
  const rs = await dns.promises.lookup(host, { all: true, verbatim: true });
  return rs.map((r) => r.address);
}

/** 預設 transport：連到指定 IP（不再解析），Host 與 TLS SNI／憑證驗證用原網域。 */
export function defaultTransport({ scheme, ip, port, host, path, signal }) {
  return new Promise((resolve, reject) => {
    const mod = scheme === 'https' ? https : http;
    const req = mod.request({
      host: ip, port, method: 'GET', path, signal, agent: false, servername: scheme === 'https' ? host : undefined,
      headers: { host: (scheme === 'https' ? 443 : 80) === Number(port) ? host : `${host}:${port}`, 'user-agent': UA, accept: ALLOWED_TYPES.join(', '), 'accept-encoding': 'identity' },
    }, (res) => {
      resolve({
        status: res.statusCode, headers: res.headers,
        read: (maxBytes) => new Promise((ok, fail) => {
          const chunks = [];
          let n = 0;
          res.on('data', (c) => {
            n += c.length;
            if (n > maxBytes) { res.destroy(); fail(new Upstream('too_large')); return; }
            chunks.push(c);
          });
          res.on('end', () => ok(Buffer.concat(chunks)));
          res.on('error', fail);
          res.on('close', () => { if (!res.complete) fail(new Error('closed')); });
        }),
        close: () => res.destroy(),
      });
    });
    req.on('error', reject);
    req.end();
  });
}

function decodeEntities(s) {
  return s.replace(/&(#x[0-9a-f]+|#\d+|amp|lt|gt|quot|apos|nbsp);/gi, (m, e) => {
    const k = e.toLowerCase();
    if (k[0] === '#') {
      const n = k[1] === 'x' ? parseInt(k.slice(2), 16) : parseInt(k.slice(1), 10);
      return n > 0 && n <= 0x10ffff ? String.fromCodePoint(n) : '';
    }
    return { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' }[k];
  });
}

// 單次線性掃描（不用會在惡意頁面上平方時間的 regex；2 MiB 的無結尾 <script>／<!-- 也在毫秒內完成）：
// 註解與 script／style／noscript 整段略過；找不到結尾就把剩下的全部略過；其餘標籤去掉，文字片段各自 trim 後用換行接起。
const RAW_TAG = /^<(script|style|noscript)(?![A-Za-z0-9])/i;
function htmlToText(html) {
  const out = [];
  const push = (t) => { const x = decodeEntities(t).trim(); if (x) out.push(x); };
  const n = html.length;
  let i = 0;
  let textFrom = 0;
  while (i < n) {
    const lt = html.indexOf('<', i);
    if (lt === -1) break;
    if (!/[A-Za-z/!?]/.test(html[lt + 1] ?? '')) { i = lt + 1; continue; } // 後面不像標籤的 "<"：當文字
    if (html.startsWith('<!--', lt)) {
      push(html.slice(textFrom, lt));
      const end = html.indexOf('-->', lt + 4);
      if (end === -1) return out.join('\n');
      i = textFrom = end + 3;
      continue;
    }
    const m = RAW_TAG.exec(html.slice(lt, lt + 12));
    const gt = html.indexOf('>', lt);
    if (gt === -1) break; // 沒結尾的 "<"：當一般文字
    if (m) {
      push(html.slice(textFrom, lt));
      const close = new RegExp('</' + m[1] + '(?![A-Za-z0-9])', 'ig');
      close.lastIndex = gt + 1;
      const c = close.exec(html);
      if (!c) return out.join('\n');
      const cgt = html.indexOf('>', c.index);
      if (cgt === -1) return out.join('\n');
      i = textFrom = cgt + 1;
      continue;
    }
    push(html.slice(textFrom, lt));
    i = textFrom = gt + 1;
  }
  push(html.slice(textFrom));
  return out.join('\n');
}

function decodeBody(buf, ctypeHeader) {
  const m = /charset\s*=\s*"?([^";\s]+)/i.exec(ctypeHeader ?? '');
  let dec;
  try { dec = new TextDecoder(m ? m[1] : 'utf-8'); } catch { dec = new TextDecoder('utf-8'); }
  return dec.decode(buf);
}

/** 檢查一個網址：回 { scheme, host, port, ips, path, privateHit }；不合丟 Blocked／Upstream。 */
export async function checkTarget(url, { resolver, allowPrivate }) {
  let u;
  try { u = new URL(url); } catch { throw new Blocked('bad_url'); }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') throw new Blocked('bad_scheme');
  if (u.username || u.password) throw new Blocked('bad_url');
  const isDefaultPort = u.port === '';
  const port = isDefaultPort ? DEFAULT_PORT[u.protocol] : u.port;
  let host = u.hostname.toLowerCase().replace(/\.$/, '');
  const path = (u.pathname || '/') + u.search;
  const scheme = u.protocol.slice(0, -1);
  let ips;
  if (host.startsWith('[') || /^\d+\.\d+\.\d+\.\d+$/.test(host)) { // IP 字面值（數字形式已被 URL 正規化成點分）
    const lit = host.replace(/^\[|\]$/g, '');
    if (!parseIp(lit) || classifyIp(lit) !== 'private' || !allowPrivate) throw new Blocked('blocked_address');
    ips = [lit];
  } else {
    if (!host || !HOST_RE.test(host)) throw new Blocked('bad_url');
    let found;
    try { found = await resolver(host); } catch { throw new Upstream('dns'); }
    if (!Array.isArray(found) || found.length === 0) throw new Upstream('dns');
    if (found.some((a) => parseIp(a) === null)) throw new Upstream('dns');
    const classes = found.map(classifyIp);
    // 任何一個位址不能連就整個拒絕（避免「一個公網＋一個內網」的混合解析）
    if (classes.some((c) => c === 'blocked' || (c === 'private' && !allowPrivate))) throw new Blocked('blocked_address');
    ips = [...found].sort((a, b) => parseIp(a).v - parseIp(b).v); // IPv4 優先，同族保留解析順序
  }
  const privateHit = ips.some((a) => classifyIp(a) === 'private');
  if (!isDefaultPort && !(allowPrivate && privateHit)) throw new Blocked('bad_port');
  return { scheme, host, port: Number(port), ips, path, privateHit };
}

export function createFetchProvider({ caps, config, log, resolver = defaultResolver, transport = defaultTransport, limits = FETCH_LIMITS }) {
  const allowPrivate = config?.allowPrivateFetch === true;

  async function once(url, signal) {
    let current = url;
    for (let hop = 0; hop <= limits.maxRedirects; hop++) {
      const t = await checkTarget(current, { resolver, allowPrivate });
      if (t.privateHit) log('fetch 連到私網位址（allowPrivateFetch 已開）；這在平台上會被擋（blocked_target）');
      let resp = null;
      let lastErr = null;
      for (const ip of t.ips) { // 依序連每個已檢查過的 IP，連不上才換下一個；不會再解析網域
        try {
          resp = await transport({ scheme: t.scheme, ip, port: t.port, host: t.host, path: t.path, signal });
          break;
        } catch (e) {
          if (CONNECT_FAIL.has(e?.code ?? e?.cause?.code) && !signal.aborted) { lastErr = e; continue; }
          throw e;
        }
      }
      if (!resp) throw lastErr ?? new Upstream('connect');
      try {
        if (REDIRECTS.has(resp.status)) {
          const loc = resp.headers.location;
          if (!loc) throw new Upstream('bad_redirect');
          try { current = new URL(loc, current).href; } catch { throw new Blocked('bad_url'); }
          continue;
        }
        if (resp.status >= 400 || resp.status < 200) throw new Upstream('http_error');
        const ctypeHeader = String(resp.headers['content-type'] ?? '');
        const ctype = ctypeHeader.split(';')[0].trim().toLowerCase();
        if (!ALLOWED_TYPES.includes(ctype)) throw new Upstream('unsupported_type');
        let buf = await resp.read(limits.maxBytes);
        const enc = String(resp.headers['content-encoding'] ?? '').split(',').map((s) => s.trim().toLowerCase()).filter((s) => s && s !== 'identity');
        if (enc.length > 1 || (enc.length === 1 && !['gzip', 'x-gzip', 'deflate'].includes(enc[0]))) throw new Upstream('unsupported_type');
        if (enc.length === 1) {
          try { buf = (enc[0] === 'deflate' ? zlib.inflateSync : zlib.gunzipSync)(buf, { maxOutputLength: limits.maxBytes }); } catch { throw new Upstream('bad_encoding'); }
        }
        const body = decodeBody(buf, ctypeHeader);
        let text = ctype === 'text/plain' ? body : htmlToText(body);
        const chars = [...text];
        if (chars.length > limits.maxChars) text = chars.slice(0, limits.maxChars).join('') + '（已截斷）';
        const portPart = t.port === Number(DEFAULT_PORT[t.scheme + ':']) ? '' : ':' + t.port;
        return { final_url: `${t.scheme}://${t.host}${portPart}${t.path}`, status: resp.status, content_type: ctype, text };
      } finally {
        try { resp.close?.(); } catch { /* 已結束 */ }
      }
    }
    throw new Upstream('too_many_redirects');
  }

  return async (body, { signal }) => {
    const t = withTimeout(signal, limits.timeoutMs);
    try {
      const r = await once(body.url, t.signal);
      return { result: { url: body.url, final_url: r.final_url, status: r.status, content_type: r.content_type, text: r.text } };
    } catch (e) {
      if (e instanceof CapError) throw e;
      if (e instanceof Blocked) throw new CapError(400, 'blocked_target');
      const k = classifyNetError(e, signal, t.timeoutSignal);
      if (k === 'timeout' || k === 'aborted') throw new CapError(504, 'timeout');
      throw new CapError(502, 'upstream');
    }
  };
}
