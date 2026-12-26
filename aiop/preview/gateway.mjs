// 預覽用假閘道：模擬平台把瀏覽器請求轉給廠商後端並補 X-Aip-* 標頭，以及 KV 回呼。
// 只給本機預覽；僅用 node 內建模組。
import http from 'node:http';
import crypto from 'node:crypto';
import { checkVendorPath } from '../frame-guard.mjs';
import { KEY_RE, PREFIX_RE, VALUE_MAX, companyScope } from './kv-store.mjs';
import { loadCapabilities } from '../capabilities.mjs';
import { createTokens } from './token.mjs';
import { createCapRouter, createRegistry } from './cap-router.mjs';
import { createLedger, fmtUsd, fmtCharge } from './ledger.mjs';
import { createFilesHttp } from './files-http.mjs';
import { userUrlsOf } from './url-ref.mjs';
import { createToolsRouter } from './tools-router.mjs';

const METHODS = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'];
// 請求標頭：除下列之外一律照轉（同平台）：cookie／authorization／host／content-length／accept-encoding、
// hop-by-hop、x-aip-*、平台內部保留的另一個 x- 前綴，以及 Connection 標頭裡點名的欄位。名稱比對時 _ 視同 -。
export const HOP_BY_HOP = ['connection', 'keep-alive', 'proxy-authenticate', 'proxy-authorization', 'te', 'trailer', 'trailers',
  'transfer-encoding', 'upgrade', 'proxy-connection'];
export const REQ_DROP = [...HOP_BY_HOP, 'cookie', 'authorization', 'host', 'content-length', 'accept-encoding'];
export const REQ_DROP_PREFIXES = ['x-aip-', 'x-mt' + 'sv-']; // 第二個是平台內部保留前綴（拆開寫，避免公開檔出現內部名稱）
// 回應標頭白名單（location 另驗，必須落在本項目的 /v1/vendor/<項目>/ 之下）；
// 給 iframe 的仍只有 content-type、content-disposition（見 frame-guard 的 RESPONSE_HEADERS）
// 本機專用：外框自己加的標頭（平台的外框沒有），不轉給後端；不併進要和平台逐字相同的 REQ_DROP
export const LOCAL_ONLY_DROP = ['x-aiop-frame'];
export const RESP_KEEP = ['content-type', 'content-disposition', 'etag', 'last-modified', 'location'];

function forwardHeaders(req) {
  const extra = new Set();
  for (let i = 0; i < req.rawHeaders.length; i += 2) {
    if (req.rawHeaders[i].toLowerCase() !== 'connection') continue;
    for (const t of req.rawHeaders[i + 1].split(',')) if (t.trim()) extra.add(t.trim().toLowerCase().replace(/_/g, '-'));
  }
  const out = Object.create(null); // 標頭名叫 constructor、__proto__ 也只是一般欄位
  for (let i = 0; i < req.rawHeaders.length; i += 2) {
    const k = req.rawHeaders[i];
    const name = k.toLowerCase().replace(/_/g, '-');
    if (REQ_DROP.includes(name) || LOCAL_ONLY_DROP.includes(name) || extra.has(name) || REQ_DROP_PREFIXES.some((p) => name.startsWith(p))) continue;
    const v = req.rawHeaders[i + 1];
    const key = Object.keys(out).find((o) => o.toLowerCase() === k.toLowerCase()) ?? k;
    out[key] = key in out ? [].concat(out[key], v) : v;
  }
  return out;
}

// 同平台的 Location 檢查：只放行本項目前綴下的相對路徑；絕對網址、//host、別的前綴、反斜線、控制字元一律拒絕
function unquote(s) {
  return s.replace(/(%[0-9a-fA-F]{2})+/g, (m) => { try { return decodeURIComponent(m); } catch (e) { return Buffer.from(m.replace(/%/g, ''), 'hex').toString('utf8'); } });
}
export function safeLocation(loc, item) {
  const prefix = '/v1/vendor/' + item + '/';
  if (!(loc.startsWith(prefix) && !loc.includes('\\') && ![...loc].some((c) => c.charCodeAt(0) < 0x20 || c.charCodeAt(0) === 0x7f))) return false;
  const p = unquote(loc.split('#')[0].split('?')[0]);
  if (!p.startsWith(prefix)) return false;
  const rest = p.slice(1);
  return !(rest.includes('//') || rest.split('/').some((x) => x === '.' || x === '..'));
}
// 對齊平台的廠商代理：整趟（送出＋讀完 body）總時限 caps.limits.timeout_sec、回應上限 10MiB（原始位元組）、
// 回應一律強制這組標頭（廠商內容不得在平台網域執行 script、不得被共用快取）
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
// 平台的錯誤訊息（逐字）：沒登記的路由／後端回應被攔下
export const NOT_FOUND_MESSAGE = '找不到這個項目';
export const UPSTREAM_MESSAGE = '服務暫時無法使用';
export const TIMEOUT_MESSAGE = '服務回應逾時';
// 平台 _conn_headers 的 Google 類 409（逐字，全形逗號）：ops.yaml 沒宣告 google_scopes／宣告的範圍平台不開放／使用者沒連結 Google
export const STILL_RUNNING_MESSAGE = '上一個動作還在處理中，請稍候再送';
export const GOOGLE_NO_SCOPE_MESSAGE = '此項目未宣告 Google 權限';
export const GOOGLE_SCOPE_NOT_ALLOWED_MESSAGE = '此項目要求的 Google 權限不開放';
export const GOOGLE_NOT_LINKED_MESSAGE = '請先連結 Google';
// 平台上會遇到、本機不會：本機預覽只有 aiop.local.json 的一個 conn.google，不可能有多個 Google 帳號，所以不接進流程
export const GOOGLE_AMBIGUOUS_MESSAGE = 'Google 帳號連線有多個，請先在設定選擇要使用的帳號';
export const GOOGLE_CONN_HEADER = 'x-aip-conn-google';

// paid 請求的使用者層錯誤：格式與訊息逐字照平台 gate（{"detail":{"reason","message"}}）
export const GATE_MSG = {
  paid_in_flight: [429, '同一帳號已有計費工作進行中，請稍候'],
  insufficient_points: [402, '點數不足，請先儲值'],
  not_found: [404, NOT_FOUND_MESSAGE],
  payload_too_large: [413, '上傳的資料太大'],
  forbidden_request: [403, '請從工具頁操作'],
  pricing_missing: [503, '暫時無法計算這次的用量，這次的結果未提供、未扣點'],
  charge_unavailable: [503, '暫時無法完成扣點，這次的結果未提供'],
  charge_confirm_required: [428, '這個動作需要先確認扣點'],
};
export const gateErr = (res, reason) => {
  const [status, message] = GATE_MSG[reason];
  json(res, status, { detail: { reason, message } });
};

// 扣點確認（同平台）：外框帶 ASK 表示會詢問使用者，OK 是使用者同意的金額（只收純十進位）。
// 兩個都是 x-aip- 開頭，轉給後端前就丟掉；QUOTE 不在 RESP_KEEP，項目後端偽造不了
const ASK_HEADER = 'x-aip-charge-ask';
const OK_HEADER = 'x-aip-charge-ok';
const ID_HEADER = 'x-aip-charge-id'; // 同意的是哪個動作（報價的 id，encodeURIComponent）
const QUOTE_HEADER = 'x-aip-charge-quote';
const OK_POINTS_HEADER = 'x-aip-charge-ok-points'; // 本機專用：同意的固定點數（OK 是美元，兩種單位分開比）
const CHARGED_HEADER = 'x-aip-charged';
const CHARGED_POINTS_HEADER = 'x-aip-charged-points'; // 本機專用：這次收的固定點數
const OUTCOME_HEADER = 'x-aiop-outcome'; // 本機專用：這次請求的「本次扣點」明細
const OK_RE = /^[0-9]+(?:\.[0-9]+)?$/;
const OK_MAX_LEN = 32;

// 免費端點：明確寫 points: 0。est_usd: 0 不算（可能用到收費能力，照跳框）
const isFree = (ep) => ep.kind === 'paid' && ep.points === 0;
const isCharging = (ep) => ep.kind === 'paid' && !isFree(ep);
// 會扣點的端點（轉址規則用，同平台）：收費的 paid，或可用平台能力的 write（對話）
const isBillable = (ep) => isCharging(ep) || (ep.kind === 'write' && ep.capabilities?.length > 0);

// 付費與對話端點不可回轉址：瀏覽器跟著 307／308 走會帶著同意標頭把動作再送一次
const REDIRECT_STATUS = [301, 302, 303, 307, 308];

// 同意值帶的 id 要是這支端點的；缺、解不開、不符都算沒同意
function sameAction(header, id) {
  try { return header !== undefined && decodeURIComponent(header) === id; } catch (e) { return false; }
}

// 使用者同意的上限：缺、格式不對都回 null
const agreedNumber = (v) => (v !== undefined && v.length <= OK_MAX_LEN && OK_RE.test(v) ? Number(v) : null);

// 這支付費端點要預扣的金額（USD）：詢問時的報價與執行時的預扣是同一個數。固定點數不在裡面（本機沒有點數餘額）
const holdUsd = (ep) => Number(ep.est_usd ?? 0) + Number(ep.cap_est_usd ?? 0);

// manifest 的 endpoint path 的 {name}、{name:型別} 區段，語意同平台的路徑轉換器：
// {x}／{x:str}＝單段（不含 /）、{x:path}＝可跨段、{x:int}＝數字、{x:float}＝數字或小數、{x:uuid}＝UUID。
// 不認得的型別或重複的參數名稱 → 平台會略過整條端點（請求一律 404）；這裡回傳 null 表示同樣不匹配。
const PARAM_RE = /\{([a-zA-Z_][a-zA-Z0-9_]*)(:[a-zA-Z_][a-zA-Z0-9_]*)?\}/g;
export const PATH_CONVERTORS = {
  str: '[^/]+', path: '.*', int: '[0-9]+', float: '[0-9]+(\\.[0-9]+)?',
  uuid: '[0-9a-fA-F]{8}-?[0-9a-fA-F]{4}-?[0-9a-fA-F]{4}-?[0-9a-fA-F]{4}-?[0-9a-fA-F]{12}',
};
const escRe = (t) => t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// 回傳 null＝這條路徑平台不會登記（未知型別、重複參數名稱）
export function pathRegex(tpl) {
  let out = '^';
  let idx = 0;
  const seen = new Set();
  for (const m of tpl.matchAll(PARAM_RE)) {
    const type = (m[2] ?? ':str').slice(1);
    if (!Object.hasOwn(PATH_CONVERTORS, type) || seen.has(m[1])) return null;
    seen.add(m[1]);
    out += escRe(tpl.slice(idx, m.index)) + '(?:' + PATH_CONVERTORS[type] + ')';
    idx = m.index + m[0].length;
  }
  return new RegExp(out + escRe(tpl.slice(idx)) + '$');
}

function pathMatcher(tpl) {
  const re = pathRegex(tpl);
  return (p) => re !== null && re.test(p);
}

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

const hasHeader = (req, name) => req.rawHeaders.some((h, i) => i % 2 === 0 && h.toLowerCase() === name);
const countHeader = (req, name) => req.rawHeaders.filter((h, i) => i % 2 === 0 && h.toLowerCase() === name).length;

// ?scope= 省略或 staff＝個人；company＝公司；其餘（空值、大小寫不同、重複參數）一律 null → 400 bad_scope
function parseScope(u) {
  const all = u.searchParams.getAll('scope');
  if (all.length === 0) return 'staff';
  if (all.length === 1 && (all[0] === 'staff' || all[0] === 'company')) return all[0];
  return null;
}

// 條件標頭（對齊平台）：If-Match 接受 *、"N"、N（N＝1–18 位數字）；If-None-Match 只接受 *；
// 兩者並存、同一標頭重複、DELETE 帶 If-None-Match 都是 bad_if_match。回 null＝格式錯。GET 不呼叫。
function parseConditions(req) {
  const out = {};
  const hasM = hasHeader(req, 'if-match');
  const hasN = hasHeader(req, 'if-none-match');
  if (countHeader(req, 'if-match') > 1 || countHeader(req, 'if-none-match') > 1) return null;
  if (hasM && hasN) return null;
  if (hasN) {
    if (req.method === 'DELETE' || req.headers['if-none-match'] !== '*') return null;
    out.ifNoneMatch = '*';
  }
  if (hasM) {
    const v = req.headers['if-match'];
    if (v === '*') out.ifMatch = '*';
    else {
      const m = /^"(\d{1,18})"$/.exec(v) || /^(\d{1,18})$/.exec(v);
      if (!m) return null;
      out.ifMatch = m[1];
    }
  }
  return out;
}

export function createGateway({ item, upstream, kv, mid = '1', staffid = '1', companyAdmin = false, testMid = false, now = Date.now,
  caps = loadCapabilities(), totalTimeoutMs = caps.limits.timeout_sec * 1000, maxResponseBytes = MAX_RESPONSE_BYTES,
  // 平台廠商路由的 body 上限（caps.limits.vendor_body_max）；與外框 bridge 的 MAX_BODY 是不同層
  vendorBodyMax = caps.limits.vendor_body_max, providers = {}, registry = createRegistry(),
  ledger = createLedger({ caps, now }),
  // manifest 宣告的端點（原樣）：[{ method, path, kind, est_usd, cap_est_usd, capabilities }]；不在清單內的請求回 404（同平台）
  endpoints = [],
  // 有 cap_est_usd 的 paid 端點、宣告 capabilities 的 write 端點總時限放寬到 timeout_sec_with_cap_est；drain 等 drain_sec 秒；計時器可注入（測試用假時鐘）
  capTotalTimeoutMs = caps.limits.timeout_sec_with_cap_est * 1000, drainMs = caps.limits.drain_sec * 1000,
  timers = { setTimeout, clearTimeout },
  // 終端機診斷輸出（每個 paid 請求一行）；預設不輸出
  log = () => {},
  // Google 類 conn：token 來自 aiop.local.json 的 conn.google；googleScopes＝ops.yaml 的 google_scopes（空＝沒宣告）；
  // notice 只收操作提示（不含 token），沒填 token、scope 不開放各自同一個閘道只提示一次；
  // 白名單／簡寫補全規則同平台廠商代理（caps.manifest.google_scopes_allowed／google_scope_base／google_scope_short_re）
  googleToken = undefined, googleScopes = [], googleKinds = caps.manifest.google_conn_kinds, notice = () => {},
  googleAllowed = caps.manifest.google_scopes_allowed, googleScopeBase = caps.manifest.google_scope_base,
  googleShortRe = caps.manifest.google_scope_short_re,
  // 檔案存放（FileStore）：給了才開檔案介面（上傳與回呼 /files…）；沒給＝同平台開關關閉，全部 404
  files = null,
  // 平台工具（本機是假的）：manifest.yaml 的 platform_tools 項目代號與版本（確認單綁版本）
  platformTools = [], version = '0.0.0' }) {
  const say = (m) => { try { log(m); } catch (e) { /* 診斷輸出不得影響請求 */ } };
  const tokens = createTokens({ now, ttlSec: caps.callback.token_ttl_sec });
  const capRouter = createCapRouter({ caps, tokens, registry, providers, ledger, now });
  const tools = createToolsRouter({ item, version, mid, staffid, companyAdmin, platformTools, now, available: () => ledger.available(), log: say });
  const matchers = endpoints.map((ep) => ({ ep, match: pathMatcher(ep.path) }));
  // 同平台：查無、或同時命中多條 → null（404）
  const endpointFor = (method, p) => {
    const hits = matchers.filter((m) => m.ep.method === method && m.match(p));
    return hits.length === 1 ? hits[0].ep : null;
  };
  // 轉址目的地是不是本項目會扣點的端點（不分 method：307／308 保留 method，其餘瀏覽器改用 GET）；編碼前後都比
  const leadsToCharge = (loc) => {
    const raw = loc.split('#')[0].split('?')[0];
    return matchers.some((m) => isBillable(m.ep) && (m.match(raw) || m.match(unquote(raw))));
  };
  // 本頁面「最近一次計費請求」（paid，或有花平台能力費的對話類 write）的結果（外框顯示「本次扣點」用）：結算後記 settled，被擋下（未轉送／未結算）記 blocked；seq 每次 +1
  let outcomeSeq = 0;
  let lastOutcome = null;
  const setOutcome = (o) => { outcomeSeq += 1; lastOutcome = { seq: outcomeSeq, ...o }; };
  // 外框的顯示一律看「這一次的回應」：共用的 lastOutcome 會混到別的分頁與重新整理前的請求。
  // 後端的同名標頭不在 RESP_KEEP，偽造不了
  function tagOutcome(res, o) {
    setOutcome(o);
    if (!res.headersSent && !res.destroyed) res.setHeader(OUTCOME_HEADER, JSON.stringify(lastOutcome));
  }
  // 這次請求裡平台工具扣的示範點數併進「本次扣點」（同平台）
  function tagTool(req, res, points) {
    if (!(points > 0)) return;
    const prev = JSON.parse(res.getHeader(OUTCOME_HEADER) ?? 'null')?.last;
    const last = { estUsd: 0, capUsd: 0, chargedUsd: 0, ...prev };
    last.points = (last.points ?? 0) + points;
    tagCharged(req, res, last);
    tagOutcome(res, { type: 'settled', last });
  }
  // 實扣金額（USD）與固定點數，條件同平台：外框帶了詢問標記、大於 0 才給
  function tagCharged(req, res, last) {
    if (req.headers[ASK_HEADER] !== '1' || res.headersSent || res.destroyed) return;
    if (last.chargedUsd > 0) res.setHeader(CHARGED_HEADER, String(last.chargedUsd));
    if (last.points > 0) res.setHeader(CHARGED_POINTS_HEADER, String(last.points));
  }
  let noticed = false;
  let scopeNoticed = false;
  // 同平台 _full_scope／_conn_headers：簡寫（drive.file）補 base、其餘原樣；去重排序後以空白相接再切開逐一比白名單
  // （所以含空白的字串也照平台拆開比）；相接後是空字串＝沒宣告
  const shortRe = new RegExp('^(?:' + googleShortRe + ')$');
  const scopeParts = (Array.isArray(googleScopes) ? googleScopes : []).filter((x) => typeof x === 'string')
    .map((x) => (shortRe.test(x) ? googleScopeBase + x : x));
  const scopeJoined = [...new Set(scopeParts)].sort().join(' ');
  const notAllowed = scopeJoined === '' ? [] : [...new Set(scopeJoined.split(' '))].filter((x) => !googleAllowed.includes(x));
  // 端點 conn 含 Google 類 → 仿平台 _conn_headers 的判定（順序同平台：沒宣告 → scope 不開放 → 沒連結）；
  // 回 { detail }（409）、{ token } 或 null（不需要）。
  // 與平台仍有差異：本機不會把 token 縮到宣告的範圍（token 的實際範圍由開發者自己取得時決定）；
  // 多個 Google 帳號的 409（GOOGLE_AMBIGUOUS_MESSAGE）只有平台會遇到。可用的 google_scopes 以文件站〈目前開放狀態〉為準。
  function googleConn(ep) {
    const conn = [].concat(ep.conn ?? []);
    if (!conn.some((k) => googleKinds.includes(k))) return null;
    if (scopeJoined === '') return { detail: GOOGLE_NO_SCOPE_MESSAGE };
    if (notAllowed.length) {
      if (!scopeNoticed) {
        scopeNoticed = true;
        try { notice('ops.yaml 的 google_scopes 有平台不開放的範圍：' + notAllowed.slice(0, 5).map((x) => JSON.stringify(x.slice(0, 80))).join('、') + (notAllowed.length > 5 ? '…等 ' + notAllowed.length + ' 個' : '') + '；上平台會回 409，請改用開放的範圍，可用範圍見文件站〈目前開放狀態〉'); } catch (e) { /* 提示不得影響請求 */ }
      }
      return { detail: GOOGLE_SCOPE_NOT_ALLOWED_MESSAGE };
    }
    if (!googleToken) {
      if (!noticed) {
        noticed = true;
        try { notice('這個項目的端點用了 Google 連線，但 aiop.local.json 沒有 conn.google；請把 Google access token 填進去：{"conn": {"google": "<token>"}}（約一小時過期），改完重啟預覽'); } catch (e) { /* 提示不得影響請求 */ }
      }
      return { detail: GOOGLE_NOT_LINKED_MESSAGE };
    }
    return { token: googleToken };
  }
  const paidLocks = new Set(); // 進行中的 paid：鍵＝mid|staffid（同平台：以使用者為單位）
  const capUsers = new Map(); // mid|staffid → 進行中的「write＋平台能力或平台工具」請求數（不是計費鎖）
  const scope = `${item}|${mid}|${staffid}`;
  const cScope = companyScope(item, mid);
  const up = new URL(upstream);
  // 檔案介面：回呼的身分取自 token（簽發時綁的 scope），瀏覽器上傳的身分是這個預覽唯一的登入者
  const filesHttp = createFilesHttp({ files, verify: (req) => tokens.verify(req.headers['x-aip-callback-token']), who: () => ({ mid, staffid }) });

  function issueToken(requestId, kind = 'read') {
    return tokens.issue({ requestId, kind, scope });
  }

  function verify(req) {
    return tokens.verify(req.headers['x-aip-callback-token']);
  }

  // 結算後一行：本次扣點與分項、項目費收不收、結算後餘額；gate＝結算後仍不出貨的原因（回給使用者的 402／503）
  function sayCharge(where, last, gate) {
    if (!last) return;
    const gateNote = gate ? '；結果未提供（' + GATE_MSG[gate][0] + ' ' + GATE_MSG[gate][1] + '）' : '';
    const own = last.points > 0 ? last.points + ' 點' : fmtUsd(last.estUsd);
    say(where + '：本次扣點 ' + fmtCharge(last.points ?? 0, last.chargedUsd) + '（項目 ' + own + '＋平台能力 ' + fmtUsd(last.capUsd)
      + (last.capEstimated ? '，能力費為上限估價' : '') + '），' + (last.estCharged ? '項目費已收' : '項目費未收') + '；餘額 ' + fmtUsd(last.balanceUsd) + gateNote);
  }

  // 對話類 write 的結算：已花的能力成本扣一次（沒花就不記）。押額放在扣完之後；失敗只記訊息，不扣住結果。
  async function settleWrite(where, rid, req, res) {
    try {
      const entry = await registry.drain(rid, { drainMs, timers });
      const capUsd = entry?.spentUsd ?? 0;
      if (capUsd <= 0) return;
      ledger.settle({ capUsd, capEstimated: entry.capEstimated });
      const last = ledger.last(); // 與 settle 之間沒有 await：一定是這一筆
      sayCharge(where, last);
      tagCharged(req, res, last);
      tagOutcome(res, { type: 'settled', last });
    } catch (e) {
      say(where + '：結算失敗（帳本讀寫失敗），回應照常送出');
    } finally {
      ledger.releaseCapHold(rid);
    }
  }

  // 付費端點執行前：回 null＝照常往下走；回 { reason, message?, quote? }＝不執行。不拿鎖、不登記預扣、不讀 body。
  async function chargeQuestion(req, ep) {
    if (req.headers[ASK_HEADER] !== '1') {
      // 直接開網址的付費 GET 繞過確認框；沒標記的 POST 等照舊
      return req.method === 'GET' ? { reason: 'charge_confirm_required', message: '請重新整理頁面後再試' } : null;
    }
    if (paidLocks.has(mid + '|' + staffid)) return { reason: 'paid_in_flight' };
    const capEst = Number(ep.cap_est_usd ?? 0);
    const usd = Number(holdUsd(ep).toFixed(6)); // 6 位內不會寫成指數記號，外框原樣帶回來才比得過
    const points = ep.points ?? 0;
    const ok = agreedNumber(req.headers[OK_HEADER]);
    const okPoints = agreedNumber(req.headers[OK_POINTS_HEADER] ?? '0');
    const id = ep.method + ' ' + ep.path;
    if (ok !== null && okPoints !== null && usd <= ok && points <= okPoints && sameAction(req.headers[ID_HEADER], id)) return null;
    try { // 付不起預扣就別跳框
      if ((await ledger.available()) < holdUsd(ep) - 1e-12) return { reason: 'insufficient_points' };
    } catch (e) { return { reason: 'charge_unavailable' }; }
    return { reason: 'charge_confirm_required', quote: { id, usd, approx: capEst > 0, extra: capEst <= 0, ...(points > 0 ? { points } : {}) } };
  }

  async function handleVendor(req, res) {
    // 所有 /v1/vendor/* 回應（含錯誤）一律帶強制標頭；writeHead 會合併 setHeader 的值
    for (const [k, v] of Object.entries(VENDOR_FORCED_HEADERS)) res.setHeader(k, v);
    let paid = null; // paid 請求的生命週期狀態：{ key, hold, rid, settled }
    let chat = null; // 宣告 capabilities 的 write：{ rid }
    let slot = null; // 占著同時請求名額的使用者（capUsers 的鍵）
    let toolRid = null; // 平台工具只在這次請求進行中叫得動
    const closeTools = () => (toolRid === null ? 0 : tools.close(toolRid));
    const releaseSlot = () => { // 放掉這個使用者的名額（冪等）
      if (slot === null) return;
      const n = capUsers.get(slot) - 1;
      if (n > 0) capUsers.set(slot, n); else capUsers.delete(slot);
      slot = null;
    };
    // 放掉鎖、預扣與登記（冪等）；已結算的不再放預扣
    const releasePaid = async () => {
      if (!paid) return;
      const p = paid;
      paid = null;
      paidLocks.delete(p.key);
      if (p.rid) registry.close(p.rid);
      if (p.hold !== undefined && !p.settled) { try { await ledger.release(p.hold); } catch (e) { /* 帳本壞了：預扣只在記憶體，重啟即清 */ } }
    };
    try {
      // 平台的 gate：HEAD／OPTIONS 等不在表裡的方法、別的項目前綴、少斜線、含 .. 或空段的路徑，一律 404（同沒登記的路由）
      if (!METHODS.includes(req.method)) return gateErr(res, 'not_found');
      const chk = checkVendorPath(req.url, item);
      // 路徑不合規（含反斜線、控制字元、fragment、不是絕對路徑）：平台 gate 一律當沒登記的路由，回 404 找不到。
      // frame-guard 的 bad_path 等原因只用在 iframe 橋接端（那邊維持嚴格），不外露給對外回應
      if (!chk.ok) return gateErr(res, 'not_found');
      const ep = endpointFor(req.method, chk.path.split('?')[0]);
      const where = req.method + ' ' + chk.path.split('?')[0];
      if (!ep) { // 沒在 ops.yaml 登記的路由：平台一律 404，不轉送
        return gateErr(res, 'not_found');
      }
      const bal = () => { try { return fmtUsd(ledger.available()); } catch (e) { return '未知'; } };
      // 平台 gate 的順序：宣告的 Content-Length 超過上限 → 413 先於 paid 鎖（429）與預扣；沒宣告長度的（chunked）超量仍在讀 body 時才判
      const declared = req.headers['content-length'];
      if (declared !== undefined && /^\d+$/.test(declared) && Number(declared) > vendorBodyMax) {
        req.resume();
        if (isCharging(ep)) tagOutcome(res, { type: 'blocked', reason: 'payload_too_large' });
        return gateErr(res, 'payload_too_large');
      }
      if (isCharging(ep)) {
        const q = await chargeQuestion(req, ep);
        if (q) {
          req.resume();
          if (q.quote) res.setHeader(QUOTE_HEADER, JSON.stringify(q.quote));
          else if (q.reason !== 'charge_confirm_required') {
            say(where + '：被擋下（' + GATE_MSG[q.reason][0] + ' ' + GATE_MSG[q.reason][1] + '），未扣點');
            tagOutcome(res, { type: 'blocked', reason: q.reason });
          }
          if (q.message) return json(res, GATE_MSG[q.reason][0], { detail: { reason: q.reason, message: q.message } });
          return gateErr(res, q.reason);
        }
        const key = mid + '|' + staffid;
        if (paidLocks.has(key)) {
          say(where + '：被擋下（429 同一帳號已有計費工作進行中），未扣點；可用餘額 ' + bal());
          tagOutcome(res, { type: 'blocked', reason: 'paid_in_flight' });
          return gateErr(res, 'paid_in_flight');
        }
        paidLocks.add(key);
        paid = { key };
      }
      const body = await readBody(req, vendorBodyMax);
      if (body === null) {
        if (paid) tagOutcome(res, { type: 'blocked', reason: 'payload_too_large' });
        await releasePaid();
        return gateErr(res, 'payload_too_large');
      }
      const headers = forwardHeaders(req);
      headers['x-aip-mid'] = mid;
      headers['x-aip-staffid'] = staffid;
      headers['x-aip-company-admin'] = companyAdmin ? '1' : '0'; // 瀏覽器帶來的同名標頭不在白名單內，不會轉送
      const requestId = crypto.randomUUID();
      headers['x-aip-request-id'] = requestId;
      toolRid = requestId;
      tools.open(requestId, { canConfirm: ep.kind === 'write' && ep.method === 'POST' });
      let totalMs = totalTimeoutMs;
      const usesCaps = ep.kind === 'write' && ep.capabilities?.length > 0;
      if (usesCaps || (ep.kind === 'write' && platformTools.length > 0)) { // 同平台：叫得動平台工具的 write 用同一個名額
        const key = mid + '|' + staffid;
        const running = capUsers.get(key) ?? 0; // 檢查與累計之間沒有 await
        if (running >= caps.limits.write_max_per_user) {
          closeTools(); // 不會轉送：剛登記的工具呼叫要收掉
          return json(res, 429, { detail: STILL_RUNNING_MESSAGE });
        }
        capUsers.set(key, running + 1);
        slot = key;
      }
      if (usesCaps) {
        chat = { rid: requestId };
        totalMs = Math.max(totalMs, capTotalTimeoutMs);
        // 使用者這次打的網址：轉送前取出、只在這次請求有效；body 原樣轉送
        const userUrls = ep.capabilities.includes('fetch') ? userUrlsOf(body) : new Set();
        registry.open(requestId, { deadline: now() + totalMs, test_mid: testMid, allowed: ep.capabilities, who: { mid, staffid, item }, userUrls });
        headers['x-aip-callback-token'] = issueToken(requestId, 'write');
      } else if (paid) {
        // 預檢：預扣 est_usd＋cap_est_usd；不足 402、帳本讀寫失敗 503（fail closed），都不轉送
        const hold = holdUsd(ep);
        let avail;
        let ok;
        try { avail = await ledger.available(); ok = await ledger.prehold(hold); } catch (e) {
          await releasePaid();
          say(where + '：被擋下（503 帳本讀寫失敗），未扣點');
          tagOutcome(res, { type: 'blocked', reason: 'charge_unavailable' });
          return gateErr(res, 'charge_unavailable');
        }
        if (!ok) {
          await releasePaid();
          say(where + '：被擋下（402 點數不足），需預扣 ' + fmtUsd(hold) + '、未轉送、未扣點；可用餘額 ' + bal());
          tagOutcome(res, { type: 'blocked', reason: 'insufficient_points' });
          return gateErr(res, 'insufficient_points');
        }
        paid.hold = hold;
        if (Number(ep.cap_est_usd ?? 0) > 0) totalMs = Math.max(totalMs, capTotalTimeoutMs);
        paid.rid = requestId;
        registry.open(requestId, { deadline: now() + totalMs, avail_usd: avail, test_mid: testMid });
        headers['x-aip-callback-token'] = issueToken(requestId, 'paid');
      } else if (isFree(ep)) {
        // 沒有鎖、預扣與結算；登記只為了讓收費能力回 403
        registry.open(requestId, { deadline: now() + totalMs, free: true });
        res.once('close', () => registry.close(requestId));
        headers['x-aip-callback-token'] = issueToken(requestId, 'paid');
      } else {
        headers['x-aip-callback-token'] = issueToken(requestId);
      }
      headers['accept-encoding'] = 'identity'; // 平台同：不收壓縮回應
      if (body.length > 0) headers['content-length'] = String(body.length);

      // 同平台：整個回應讀進記憶體（上限 maxResponseBytes）才回給瀏覽器，這樣超限／逾時能回乾淨的錯誤碼
      // outcome：{ status, headers, data }（廠商回應）或 { status, code }（閘道自己的錯誤）或 { aborted }（瀏覽器已斷線）
      const send = (o) => {
        if (o.aborted || res.destroyed || res.writableEnded) return;
        if (o.detail !== undefined) return json(res, o.status, { detail: o.detail }); // 平台廠商代理的錯誤格式
        res.writeHead(o.status, o.headers);
        res.end(o.data);
      };
      // paid：先 drain 進行中的能力呼叫並結算（同平台的廠商代理），結算完才回給瀏覽器
      const settleAndSend = async (o) => {
        const p = paid;
        try {
          const entry = await registry.drain(p.rid, { drainMs, timers });
          const capUsd = entry?.spentUsd ?? 0;
          const capEstimated = entry?.capEstimated ?? false;
          const problems = entry?.problems.size ?? 0;
          const drainTimedOut = entry?.drainTimedOut ?? false;
          const failed = o.aborted === true || o.detail !== undefined || o.status >= 400;
          const vendorOk = !o.aborted && o.detail === undefined && o.status >= 200 && o.status < 300;
          let mine; // 這一筆的結算明細：settle 之後立刻讀，之後別的請求會蓋掉 ledger.last()
          const charge = (c, ok) => { ledger.settle({ holdUsd: p.hold, estUsd: Number(ep.est_usd ?? 0), points: ep.points ?? 0, capUsd: c, vendorOk: ok, capEstimated }); mine = ledger.last(); };
          let out = o;
          if (failed && capUsd <= 0 && !drainTimedOut) {
            // 廠商失敗且沒花能力成本：原樣回廠商的回應、不扣（優先於計量問題，順序同平台 gate._paid）
            await charge(0, false);
          } else if (drainTimedOut || problems > 0) {
            // drain 逾時且只有這個問題：不出貨，但已完成的能力呼叫照扣（不含廠商 est）；其餘計量問題不扣
            await charge(drainTimedOut && problems === 0 ? capUsd : 0, false);
            out = { gate: 'pricing_missing' };
          } else {
            // 預扣為 0（est、cap_est 都沒宣告）：門檻改成實際成本，餘額不夠 → 402、不出貨、不扣（同平台 charge_usage）
            const want = (vendorOk ? Number(ep.est_usd ?? 0) : 0) + capUsd;
            if (p.hold <= 0 && (await ledger.available()) < want) {
              await charge(0, false);
              out = { gate: 'insufficient_points' };
            } else {
              await charge(capUsd, vendorOk);
            }
          }
          p.settled = true;
          sayCharge(where, mine, out.gate);
          tagCharged(req, res, mine);
          tagOutcome(res, { type: 'settled', last: mine, ...(out.gate ? { gate: out.gate } : {}) });
          if (out.gate) { if (!res.destroyed && !res.writableEnded) gateErr(res, out.gate); } else send(out);
        } catch (e) {
          await releasePaid();
          say(where + '：結算失敗（503 帳本讀寫失敗），這次結果未提供');
          tagOutcome(res, { type: 'blocked', reason: 'charge_unavailable' });
          if (!res.headersSent && !res.destroyed) gateErr(res, 'charge_unavailable');
          else res.destroy();
        } finally {
          await releasePaid();
        }
      };
      // 對話類 write：結帳後才送回應（外框收到回應就刷新餘額）；容器回錯、逾時、斷線，已花的能力費照扣
      const settleChatAndSend = async (o, points) => {
        await settleWrite(where, chat.rid, req, res);
        tagTool(req, res, points);
        send(o);
      };
      // 後端回應到手（或放棄）＝這次請求結束：先關掉工具呼叫再結算
      const deliver = (o) => {
        const points = closeTools();
        releaseSlot();
        if (paid) return settleAndSend(o);
        if (chat) return settleChatAndSend(o, points);
        if (!o.aborted && !res.destroyed) tagTool(req, res, points);
        return send(o);
      };
      // 同平台順序：paid 預扣與登記之後、送給後端之前；409 走閘道自己的錯誤路徑（paid 照失敗結算：不收項目費、放預扣與鎖）
      const g = googleConn(ep);
      if (g?.detail !== undefined) return deliver({ status: 409, detail: g.detail });
      if (g) headers[GOOGLE_CONN_HEADER] = g.token; // 瀏覽器帶的 x-aip-* 早已丟棄；這裡才補

      let settled = false;
      let timer;
      let ureq;
      const finish = (fn) => {
        if (settled) return;
        settled = true;
        timers.clearTimeout(timer);
        fn();
      };
      // 閘道自己產生的 502／504：格式與訊息照平台（{"detail":"<文字>"}）
      const abort = (status, detail) => finish(() => {
        ureq.destroy();
        if (!res.headersSent) deliver({ status, detail }); else res.destroy();
      });
      ureq = http.request({
        hostname: up.hostname, port: up.port, method: req.method, path: chk.path, headers,
      }, (ures) => {
        if (isEncoded(ures.headers)) { ures.resume(); return abort(502, UPSTREAM_MESSAGE); }
        const chunks = [];
        let n = 0;
        ures.on('data', (c) => {
          if (settled) return;
          n += c.length;
          if (n > maxResponseBytes) { chunks.length = 0; return abort(502, UPSTREAM_MESSAGE); }
          chunks.push(c);
        });
        ures.on('end', () => finish(() => {
          const data = Buffer.concat(chunks);
          // Location：不能重複、必須在本項目前綴下，否則整個回應換成 502（同平台；paid 照失敗結算，不收項目費）
          const locs = ures.rawHeaders.filter((h, i) => i % 2 === 0 && h.toLowerCase() === 'location').length;
          if (locs > 0 && (locs !== 1 || !safeLocation(String(ures.headers.location), item))) return deliver({ status: 502, detail: UPSTREAM_MESSAGE });
          if (REDIRECT_STATUS.includes(ures.statusCode) && (paid || chat || (locs === 1 && leadsToCharge(String(ures.headers.location))))) {
            return deliver({ status: 502, detail: UPSTREAM_MESSAGE });
          }
          const out = {};
          for (const h of RESP_KEEP) if (ures.headers[h] !== undefined) out[h] = ures.headers[h];
          out['content-length'] = data.length;
          deliver({ status: ures.statusCode, headers: out, data });
        }));
        ures.on('error', () => abort(502, UPSTREAM_MESSAGE));
        ures.on('aborted', () => abort(502, UPSTREAM_MESSAGE));
      });
      timer = timers.setTimeout(() => abort(504, TIMEOUT_MESSAGE), totalMs);
      ureq.on('error', () => abort(502, UPSTREAM_MESSAGE));
      // 瀏覽器端中斷 → 不再替它等後端（paid 照樣 drain 與結算：已花的能力成本照扣）
      res.on('close', () => {
        if (settled) return;
        settled = true;
        timers.clearTimeout(timer);
        ureq.destroy();
        if (paid || chat) deliver({ aborted: true }); else { closeTools(); releaseSlot(); }
      });
      ureq.end(body);
    } catch (e) {
      closeTools();
      releaseSlot();
      await releasePaid();
      if (chat) await settleWrite(req.method + ' ' + req.url, chat.rid, req, res);
      if (!res.headersSent) json(res, 502, { detail: UPSTREAM_MESSAGE });
    }
  }

  async function handleCallback(req, res) {
    if (/^\/_aiop\/callback\/files(?:[/?]|$)/.test(req.url)) return filesHttp.callback(req, res);
    try {
      const u = new URL(req.url, 'http://x');
      const p = u.pathname;
      // cap 路由自己驗 token（read／write token 要回 410，不是 401）
      if (p === '/_aiop/callback/v1/capabilities/llm/models') return capRouter.listModels(req, res); // 只有新路徑
      const cm = /^\/_aiop\/callback\/(?:cap|v1\/capabilities)\/([^/]*)$/.exec(p);
      if (cm) return await capRouter.handle(req, res, cm[1]);
      // 檢查順序同平台：token → key → body 大小 → json → store
      const claims = verify(req);
      if (!claims) return err(res, 401, 'invalid_token');
      const tm = /^\/_aiop\/callback\/v1\/tools(\/call)?$/.exec(p);
      if (tm) {
        if (req.method !== (tm[1] ? 'POST' : 'GET')) return err(res, 405, 'method_not_allowed');
        return await tools.handle(req, res, claims, Boolean(tm[1]));
      }
      if (p === '/_aiop/callback/kv') {
        if (req.method !== 'GET') return err(res, 405, 'method_not_allowed');
        const prefix = u.searchParams.get('prefix') || '';
        if (!PREFIX_RE.test(prefix)) return err(res, 400, 'bad_key');
        const sc = parseScope(u);
        if (sc === null) return err(res, 400, 'bad_scope');
        return json(res, 200, { keys: kv.list(sc === 'company' ? cScope : claims.scope, prefix) });
      }
      const m = /^\/_aiop\/callback\/kv\/(.*)$/.exec(p);
      if (!m) return err(res, 404, 'not_found');
      let key;
      try { key = decodeURIComponent(m[1]); } catch (e) { return err(res, 400, 'bad_key'); }
      if (!KEY_RE.test(key)) return err(res, 400, 'bad_key');
      const sc = parseScope(u);
      if (sc === null) return err(res, 400, 'bad_scope');
      const useScope = sc === 'company' ? cScope : claims.scope;
      let cond = {};
      if (req.method === 'PUT' || req.method === 'DELETE') {
        cond = parseConditions(req);
        if (cond === null) return err(res, 400, 'bad_if_match');
      }

      if (req.method === 'GET') {
        const e = kv.getEntry(useScope, key);
        if (e === undefined) return err(res, 404, 'not_found');
        const b = Buffer.from(JSON.stringify(e.value));
        res.writeHead(200, { 'content-type': 'application/json', 'content-length': b.length, etag: `"${e.ver}"` });
        return res.end(b);
      }
      if (req.method === 'DELETE') {
        const r = kv.del(useScope, key, cond);
        if (r && r.error) return err(res, r.status, r.error);
        res.writeHead(204); return res.end();
      }
      if (req.method === 'PUT') {
        const raw = await readBody(req, VALUE_MAX);
        if (raw === null) return err(res, 413, 'value_too_large');
        let val;
        try { val = parseJson(raw); } catch (e) { return err(res, 400, 'bad_json'); }
        const r = kv.set(useScope, key, val, cond);
        if (r.error) return err(res, r.status, r.error);
        res.writeHead(204, { etag: `"${r.ver}"` }); return res.end();
      }
      return err(res, 405, 'method_not_allowed');
    } catch (e) {
      if (!res.headersSent) err(res, 500, 'internal');
    }
  }

  // 同平台的對話扣點說明條件：有端點宣告 capabilities（只有 write 能宣告；paid 用能力不算）
  const hasChat = endpoints.some((e) => e.kind === 'write' && e.capabilities?.length > 0);

  return {
    hasChat, handleVendor, handleCallback, handleUpload: filesHttp.upload, fileSlotsInUse: filesHttp.slotsInUse, tools,
    registry, tokens, ledger, outcome: () => lastOutcome,
  };
}
