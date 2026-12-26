// 對話端點抓網頁的網址准許檢查（規則同平台）：預覽簽過的（ref）或使用者這次打的網址。
// 正規化照平台的切法自己做，不用 WHATWG URL（它會改寫路徑、反斜線與數字主機，兩邊就不一致）。
// 與平台的差異：中文網域用 url.domainToASCII 轉換，少數字元結果不同（例如 faß.de）。
import crypto from 'node:crypto';
import fs from 'node:fs';
import { domainToASCII } from 'node:url';

export const TTL_SEC = 24 * 3600;
export const MAX_USER_URLS = 10;
const DOMAIN = 'aip-url-ref.v1\n';
const REF_MAX = 128;
const URL_MAX = 2048; // 抓網頁的 url 上限；更長的寫法用不到
const HOST_MAX = 253;
const LABEL_MAX = 63;
const DOT_RE = /[.\u3002\uff0e\uff61]/;
const PORTS = { http: '80', https: '443' };
const HOST_RE = /^[a-z0-9.-]+$/;
const CONTROL_RE = /[\x00-\x1f\x7f-\x9f]/;
const SCHEME_RE = /^([A-Za-z][A-Za-z0-9+.-]*):/;
const NON_ASCII_RE = /[^\x00-\x7f]+/g;
// 到空白、引號、<> 或全形標點為止
const URL_RE = /https?:\/\/[^\t-\r\x1c-\x20\x85\xa0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f"'<>\u3000-\u3003\u3008-\u3011\u3014-\u301f\u2018-\u201d\u2026\uff01-\uff0f\uff1a-\uff20\uff3b-\uff40\uff5b-\uff65]+/gi;
const CJK_RE = /[\u3040-\u30ff\u3400-\u4dbf\u4e00-\u9fff\uac00-\ud7af\uf900-\ufaff]/;
const TRAILING = '.,;:!?)]}';
const NUMERIC_LABEL_RE = /^(?:[0-9]+|0x[0-9a-f]*)$/; // 主機最後一段長這樣＝數字 IP 的寫法（同平台一律不收）

// 國碼 → 開放註冊的第二層（與平台的 site_suffixes.json 同一份內容）；讀不到或壞掉在載入時就丟錯
const SECOND_LEVEL = (() => {
  const data = JSON.parse(fs.readFileSync(new URL('../site-suffixes.json', import.meta.url), 'utf8'));
  const rows = Object.entries(data).filter(([k]) => k !== '_source');
  if (!data._source || !rows.length || !rows.every(([, v]) => typeof v === 'string' && v.trim())) throw new Error('site-suffixes.json 格式不符');
  return new Map(rows.map(([cc, names]) => [cc, new Set(names.split(' '))]));
})();

const len = (s) => [...s].length;

// 尾端修剪用迴圈：regex 的 /x+$/ 遇到很長的重複字元會平方時間
function trimEnd(s, chars) {
  let n = s.length;
  while (n > 0 && chars.includes(s[n - 1])) n -= 1;
  return s.slice(0, n);
}

/** 主機逐段轉成 ASCII；不合回 null。ASCII 段原樣（不套 WHATWG 的百分號解碼與數字主機改寫）。 */
function asciiHost(host) {
  const labels = host.split(DOT_RE);
  if (labels.length > 1 && labels.at(-1) === '') labels.pop();
  const out = labels.map((label) => {
    if (!/[^\x00-\x7f]/.test(label)) return label.length <= LABEL_MAX ? label : '';
    if (label.normalize('NFKC').includes('%')) return '';
    // 接一段假尾碼再轉：全形數字單獨成段時才不會被當成 IP
    const a = domainToASCII(label + '.a');
    if (!a.endsWith('.a')) return '';
    const enc = a.slice(0, -2);
    return enc.split('.').every((x) => x.length <= LABEL_MAX) ? enc : '';
  });
  return out.includes('') ? null : out.join('.').toLowerCase();
}

/** 回傳值就是拿去抓的網址（再正規化一次結果相同）；不合格 → null。 */
export function normalizeUrl(url) {
  if (typeof url !== 'string' || CONTROL_RE.test(url)) return null;
  try {
    let rest = url.replace(/^ +/, '');
    rest = trimEnd(rest, ' ');
    const sm = SCHEME_RE.exec(rest);
    const scheme = sm ? sm[1].toLowerCase() : '';
    if (!Object.hasOwn(PORTS, scheme)) return null;
    rest = rest.slice(sm[0].length);
    if (!rest.startsWith('//')) return null;
    const end = rest.slice(2).search(/[/?#]/);
    const netloc = end < 0 ? rest.slice(2) : rest.slice(2, end + 2);
    rest = end < 0 ? '' : rest.slice(end + 2);
    if (/[@[\]]/.test(netloc)) return null;
    // 全形字元展開後變出分隔符的主機（平台的網址解析會拒絕）
    const bare = netloc.replace(/[:#?]/g, '');
    const folded = bare.normalize('NFKC');
    if (folded !== bare && /[/?#@:]/.test(folded)) return null;
    const hash = rest.indexOf('#');
    if (hash >= 0) rest = rest.slice(0, hash);
    const q = rest.indexOf('?');
    let path = q < 0 ? rest : rest.slice(0, q);
    const query = q < 0 ? '' : trimEnd(rest.slice(q + 1), ' ');
    if (!query) path = trimEnd(path, ' ');
    const colon = netloc.indexOf(':');
    let port = colon < 0 ? '' : netloc.slice(colon + 1);
    if (port !== '') {
      if (!/^[0-9]+$/.test(port) || Number(port) > 65535) return null;
      port = String(Number(port));
    }
    let host = trimEnd((colon < 0 ? netloc : netloc.slice(0, colon)).toLowerCase(), '.');
    if (!host || len(host) > HOST_MAX || host.split(DOT_RE).some((x) => len(x) > LABEL_MAX)) return null;
    if (len(host.normalize('NFKC')) > HOST_MAX) return null;
    host = asciiHost(host);
    if (host === null) return null;
    host = trimEnd(host, '.');
    if (!HOST_RE.test(host) || host.split('.').includes('') || host.length > HOST_MAX) return null;
    if (NUMERIC_LABEL_RE.test(host.split('.').at(-1))) return null;
    const authority = port === '' || port === PORTS[scheme] ? host : `${host}:${port}`;
    const encode = (s) => s.replace(NON_ASCII_RE, (m) => encodeURIComponent(m)); // 落單的代理字元會丟例外 → null
    return `${scheme}://${authority}${encode(path) || '/'}${query ? '?' + encode(query) : ''}`;
  } catch {
    return null;
  }
}

/** 可註冊網域的近似：主機最後兩段；SECOND_LEVEL 列的國碼第二層取三段。url 是 normalizeUrl 的結果。 */
export function site(url) {
  const labels = url.split('/')[2].split(':')[0].split('.'); // 不用 new URL（會改寫數字主機）
  const n = SECOND_LEVEL.get(labels.at(-1))?.has(labels.at(-2)) ? 3 : 2;
  return labels.slice(-n).join('.');
}

/** 使用者原文裡的網址（前 10 個）。每個最多 4 種寫法，都是原文的開頭片段。 */
export function userUrls(text) {
  const variants = new Set();
  let n = 0;
  for (const m of text.matchAll(URL_RE)) {
    if (n++ >= MAX_USER_URLS) break;
    const raw = m[0];
    const cjk = CJK_RE.exec(raw);
    for (const s of [raw, cjk ? raw.slice(0, cjk.index) : raw]) {
      for (const v of [s, trimEnd(s, TRAILING)]) if (v.length <= 2 * URL_MAX && len(v) <= URL_MAX) variants.add(v);
    }
  }
  return new Set([...variants].map(normalizeUrl).filter((u) => u !== null));
}

const UTF8 = new TextDecoder('utf-8', { fatal: true });

/** 請求 body 最上層 user_message 裡的網址；讀不懂一律當作沒有。只讀不改。 */
export function userUrlsOf(body) {
  try {
    const msg = JSON.parse(UTF8.decode(body))?.user_message;
    return typeof msg === 'string' ? userUrls(msg) : new Set();
  } catch {
    return new Set();
  }
}

/** ref 簽章：`r1.<到期秒數>.<hmac>`，綁網址、公司、員工、項目、到期。金鑰每次啟動隨機產生，重啟失效。 */
export function createRefSigner(key = crypto.randomBytes(32)) {
  const sign = (url, { mid, staffid, item }, exp) =>
    `r1.${exp}.` + crypto.createHmac('sha256', key).update(DOMAIN + JSON.stringify([url, mid, staffid, item, exp])).digest('base64url');
  return {
    issue(url, who, now) {
      const n = normalizeUrl(url);
      return n === null ? null : sign(n, who, now + TTL_SEC);
    },
    verify(ref, url, who, now) {
      if (typeof ref !== 'string' || ref.length > REF_MAX) return false;
      const exp = Number(ref.split('.')[1]);
      const n = normalizeUrl(url);
      if (n === null || !Number.isInteger(exp) || !(now < exp && exp <= now + TTL_SEC)) return false;
      // 整串比對：exp 的其他寫法（前置 0、正號）也算改過
      const want = Buffer.from(sign(n, who, exp));
      const got = Buffer.from(ref);
      return want.length === got.length && crypto.timingSafeEqual(want, got);
    },
  };
}
