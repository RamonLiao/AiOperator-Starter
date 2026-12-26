// 讀項目的 manifest.yaml:只解析頂層 name:、version: 兩行(不引入 YAML 套件)。
import fs from 'node:fs';
import path from 'node:path';

export const MAX_YAML_BYTES = 64 * 1024; // 平台對 manifest.yaml、ops.yaml 的容量上限
export const NAME_RE = /^[a-z][a-z0-9_]{2,63}$/;
// 同平台上架檢查的 semver 規則（fullmatch）：只收 x.y.z，數字不得有前導 0
export const VERSION_RE = /^(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)$/;

// 檔首 BOM（Windows 記事本存檔常見）；平台的 YAML 解析接受，這裡一律先去掉
const stripBom = (t) => (t.charCodeAt(0) === 0xFEFF ? t.slice(1) : t);

// 平台可接受、本機手寫解析器不支援的 YAML 寫法：一律用這句話明講，並指向可行的改法
const UNSUPPORTED = '這種 YAML 寫法平台可接受，但本機預覽不支援;請改寫成區塊寫法'
  + '(例:`pain: "一句話寫完"`,或把 `{ a: 1, b: 2 }` 改成縮排的兩行 `a: 1`、`b: 2`)';

// 頂層 `key: 值` 的值（去註解、去引號、去頭尾空白）；沒有這個 key → null
function topLevel(rows, key) {
  for (const r of rows) {
    if (r.indent !== 0 || r.text.startsWith('- ')) continue;
    const kv = parseKey(r.text);
    if (!kv || kv[0] !== key) continue;
    const v = kv[1].trim();
    return (v[0] === '"' || v[0] === "'" ? String(scalar(v, r.ln)) : v).trim(); // 平台比對前會去頭尾空白（引號內的也是）
  }
  return null;
}

// 資料夾名與 name 不同 → 直接丟錯（preview／dev／test／pack 共用）
export function readManifest(dir) {
  const file = path.join(dir, 'manifest.yaml');
  let text;
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch (e) {
    throw new Error('找不到 manifest.yaml:' + file);
  }
  text = stripBom(text);
  if (Buffer.byteLength(text, 'utf8') > MAX_YAML_BYTES) throw new Error('manifest.yaml 超過 64KB 上限(平台只收 64KB 以內)');
  let rows;
  try { rows = docRows(text); } catch (e) { throw new Error(e.message.replace(/^ops\.yaml /, 'manifest.yaml ')); }
  if (rows.length && /^[{[]/.test(rows[0].text)) throw new Error('manifest.yaml 第 1 層是 flow 寫法:' + UNSUPPORTED);
  let name; let version;
  try { name = topLevel(rows, 'name'); version = topLevel(rows, 'version'); } catch (e) { throw new Error(e.message.replace(/^ops\.yaml /, 'manifest.yaml ')); }
  if (!name || !NAME_RE.test(name)) {
    throw new Error('manifest.yaml 的 name 不合規則(須為小寫英文開頭、只含小寫英數與底線、3 到 64 字),目前值:' + JSON.stringify(name));
  }
  if (!version || !VERSION_RE.test(version)) {
    throw new Error('manifest.yaml 的 version 缺漏或格式不符(平台只收 x.y.z 三段數字,例:1.0.0;不可有前導 0 或 -beta 之類後綴),目前值:' + JSON.stringify(version));
  }
  const folder = path.basename(path.resolve(dir));
  if (folder !== name) {
    throw new Error('資料夾名稱「' + folder + '」與 manifest.yaml 的 name「' + name + '」不同。把資料夾改名或改 manifest.yaml 的 name,兩者要相同。');
  }
  return { name, version };
}

// ---------- validateManifest：與平台上架解析同規則（逐欄、同順序、同 field 路徑字串）----------
// 輸入形狀＝平台解析的 package 物件的子集：{ name, version, ops: { prefix, endpoints, google_scopes? } }。
// 回傳 { ok: true, endpoints } 或 { ok: false, field, message }；endpoints[].path 是相對 prefix 的原樣路徑。
const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const has = (o, k) => Object.prototype.hasOwnProperty.call(o, k);

class Bad extends Error {
  constructor(field, what) {
    super('部署資料格式不正確:' + (what.startsWith('缺少') ? '缺少 ' + field : field + ' ' + what));
    this.field = field;
  }
}

const reqObj = (v, field) => { if (!isObj(v)) throw new Bad(field, '必須是物件'); return v; };
const reqKey = (o, key, field) => { if (!has(o, key)) throw new Bad(field, '缺少'); return o[key]; };
const reqStr = (o, key, field) => {
  const v = reqKey(o, key, field);
  if (typeof v !== 'string' || v === '') throw new Bad(field, '必須是非空字串');
  return v;
};
// 不小於 0 的有限數字（含 JSON 1e400 讀成 Infinity、NaN）；布林不算數字
function optNum(e, key, field) {
  const v = e[key];
  if (v === undefined || v === null) return null;
  if (typeof v !== 'number') throw new Bad(field, '必須是數字');
  if (!Number.isFinite(v) || v < 0) throw new Bad(field, '必須是不小於 0 的有限數字');
  return v;
}

function connKinds(e, field, allowed) {
  const v = e.conn;
  if (v === undefined || v === null) return [];
  const items = typeof v === 'string' ? [v] : v;
  if (!Array.isArray(items) || !items.every((x) => typeof x === 'string')) throw new Bad(field, '必須是字串、字串陣列或 null');
  if (!items.every((x) => allowed.has(x))) throw new Bad(field, '含不支援的連線類型');
  return [...new Set(items)];
}

// 固定扣點數：0 到 1000、最多 3 位小數；布林、字串不收
export const MAX_POINTS = 1000;
function optPoints(e, kind, field) {
  const v = e.points;
  if (v === undefined || v === null) return null; // null＝沒寫（同平台）
  if (typeof v === 'number' && kind !== 'paid') throw new Bad(field, '只有 paid 端點可以帶');
  if (typeof v !== 'number' || !(v >= 0 && v <= MAX_POINTS) || Number(v.toFixed(3)) !== v) {
    throw new Bad(field, '必須是 0 到 ' + MAX_POINTS + ' 的數字，最多 3 位小數(不加引號)');
  }
  return v;
}

// endpoints[].capabilities：缺／null → []；否則須為平台開放清單內的非空清單，且只有 POST＋write 可帶（規則與訊息同平台）
function endpointCaps(v, kind, method, field, m) {
  if (v === undefined || v === null) return [];
  if (!Array.isArray(v) || v.length === 0 || !v.every((c) => typeof c === 'string' && m.write_capabilities.includes(c))) {
    throw new Bad(field, '必須是清單,值只能是 ' + [...m.write_capabilities].sort().join('、'));
  }
  if (kind !== 'write') throw new Bad(field, '只有 write 端點可以帶(read 不得扣點;paid 不必寫就能使用平台能力)');
  if (method !== 'POST') throw new Bad(field, '只有 POST 端點可以帶');
  return [...new Set(v)];
}

function parseEndpoint(raw, i, rx, m) {
  const f = 'package.ops.endpoints[' + i + ']';
  const e = reqObj(raw, f);
  const est = optNum(e, 'est_usd', f + '.est_usd');
  const cap = optNum(e, 'cap_est_usd', f + '.cap_est_usd');
  const method = reqStr(e, 'method', f + '.method');
  if (!m.methods.includes(method)) throw new Bad(f + '.method', '不在允許清單');
  const p = reqStr(e, 'path', f + '.path');
  if (!rx.path.test(p) || p.includes('//') || p.split('/').includes('..')) throw new Bad(f + '.path', '格式不符');
  const kind = reqStr(e, 'kind', f + '.kind');
  if (!m.kinds.includes(kind)) throw new Bad(f + '.kind', '必須是 read、write 或 paid');
  const points = optPoints(e, kind, f + '.points');
  if (points !== null && est !== null) throw new Bad(f + '.points', '與 est_usd 只能填一個(points 是固定扣點數；est_usd 是美元金額)');
  if (kind === 'paid' && points === null && est === null) throw new Bad(f + '.est_usd', '在 paid 端點必填(或改填固定點數 points，兩個擇一)');
  if (cap !== null && kind !== 'paid') throw new Bad(f + '.cap_est_usd', '只有 paid 端點可以帶');
  if (points === 0 && cap !== null) throw new Bad(f + '.cap_est_usd', '不能和 points: 0 一起填(points: 0 是免費端點，不能用收費能力)');
  const caps = endpointCaps(e.capabilities, kind, method, f + '.capabilities', m);
  return {
    method, path: p, kind, conn: connKinds(e, f + '.conn', rx.conn), est_usd: est, cap_est_usd: cap === null ? 0 : cap,
    ...(points === null ? {} : { points }),
    ...(caps.length ? { capabilities: caps } : {}),
  };
}

// network.allow：規則照 Hub 的 manifest 檢查（去頭尾空白＋小寫後驗；去重保序）；規則值在 capabilities.json
function parseNetworkAllow(net, rule) {
  if (net === undefined || net === null) return [];
  if (!isObj(net)) throw new Bad('network', '須為欄位對照表（例：network: { allow: [api.example.com] }）');
  const allow = net.allow;
  if (allow === undefined || allow === null) return [];
  if (!Array.isArray(allow)) throw new Bad('network.allow', '須為網域清單');
  if (allow.length > rule.max) throw new Bad('network.allow', '最多 ' + rule.max + ' 筆（目前 ' + allow.length + ' 筆）');
  const label = new RegExp('^' + rule.label_re + '$');
  const out = [];
  allow.forEach((h, i) => {
    const v = typeof h === 'string' ? h.trim().toLowerCase() : '';
    const labels = v.split('.');
    const okHost = v.length > 0 && v.length <= rule.max_len && labels.length >= rule.min_labels
      && labels.every((l) => label.test(l)) && !/^\d+$/.test(labels[labels.length - 1]);
    if (!okHost) throw new Bad('network.allow[' + (i + 1) + ']', '(第 ' + (i + 1) + ' 筆)須為完整網域名稱（例：api.openai.com），不能用萬用字元、IP、port、https:// 或路徑');
    if (!out.includes(v)) out.push(v);
  });
  return out;
}

export function validateManifest(obj, caps) {
  const m = caps.manifest;
  const anchored = (s) => new RegExp('^(?:' + s + ')$');
  const rx = { name: anchored(m.name_re), semver: anchored(m.semver_re), path: anchored(m.path_re), conn: new Set(m.conn_kinds) };
  try {
    const p = reqObj(obj, 'package');
    const ops = reqObj(reqKey(p, 'ops', 'package.ops'), 'package.ops');
    const eps = reqKey(ops, 'endpoints', 'package.ops.endpoints');
    if (!Array.isArray(eps)) throw new Bad('package.ops.endpoints', '必須是陣列');
    const scopes = has(ops, 'google_scopes') ? ops.google_scopes : [];
    if (!Array.isArray(scopes) || !scopes.every((s) => typeof s === 'string')) throw new Bad('package.ops.google_scopes', '必須是字串陣列');
    const name = reqStr(p, 'name', 'package.name');
    if (!rx.name.test(name)) throw new Bad('package.name', '格式不符(小寫英文開頭,小寫英數與底線,3 到 64 字)');
    const version = reqStr(p, 'version', 'package.version');
    if (!rx.semver.test(version)) throw new Bad('package.version', '必須是 x.y.z 版號');
    const prefix = reqStr(ops, 'prefix', 'package.ops.prefix');
    if (prefix !== '/v1/vendor/' + name) throw new Bad('package.ops.prefix', '必須是 /v1/vendor/<項目代號>');
    const endpoints = eps.map((e, i) => parseEndpoint(e, i, rx, m));
    return { ok: true, endpoints, allow: parseNetworkAllow(p.network, m.network_allow) };
  } catch (e) {
    if (e instanceof Bad) return { ok: false, field: e.field, message: e.message };
    throw e;
  }
}

// 平台 deploy 的 _build_allow：任一端點宣告 Google 類 conn，就在 manifest network.allow 後面併入固定的 Google 主機（去重）。
// 只給本機 docker 模式的出站限制用；LINE 本機不做。回傳新陣列。
export function effectiveAllow(allow, endpoints, caps) {
  const out = [...allow];
  const kinds = new Set(caps.manifest.google_conn_kinds);
  if (endpoints.some((e) => (e.conn ?? []).some((k) => kinds.has(k)))) {
    for (const h of caps.manifest.google_hosts) if (!out.includes(h)) out.push(h);
  }
  return out;
}

// ---------- readOps：把 ops.yaml 讀成平台收到的同形狀（只支援本檔需要的 YAML 子集，不引入 YAML 套件）----------
// 支援：頂層 key: 值；endpoints: 底下 `- key: 值` 清單（也可寫 `- {a: 1, b: [x, y]}`）；值可為
// 字串（可加引號）、數字、true／false、null／~、`[a, b]`、或 key 後換行的 `- x` 清單（conn、google_scopes）。
// 其餘語法（anchor、多行字串、巢狀）直接報中文錯誤，不猜。
function yamlErr(ln, what) { return new Error('ops.yaml 第 ' + ln + ' 行' + what); }

// 引號只在「值（或 key）一開頭」才算引號：`Tom's tool` 裡的 ' 只是普通字元，不會讓後面的 # 註解失效
function quoteOpens(s, i) {
  let j = i - 1;
  while (j >= 0 && s[j] === ' ') j--;
  if (j < 0) return true;
  const c = s[j];
  return c === ':' || c === ',' || c === '[' || c === '{' || c === '?' || (c === '-' && (j === 0 || s[j - 1] === ' '));
}

// 走過一行，略過引號內的字元：fn(c, i) 回傳 true 就停；雙引號內的 \\ 逸出照 YAML 處理
function scanOutsideQuotes(s, fn) {
  let q = null;
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (q) {
      if (q === '"' && c === '\\') i++;
      else if (c === q) q = null;
    } else if ((c === '"' || c === "'") && quoteOpens(s, i)) q = c;
    else if (fn(c, i)) return i;
  }
  return -1;
}

// 未加引號的值裡，前面有空白的 ` #` 就是註解（YAML 規則）
function stripComment(s) {
  const i = scanOutsideQuotes(s, (c, k) => c === '#' && (k === 0 || /\s/.test(s[k - 1])));
  return i < 0 ? s : s.slice(0, i);
}

function splitTop(s, ln) { // 依最外層逗號切（略過引號與括號內）
  const out = []; let depth = 0; let cur = '';
  const cuts = [];
  scanOutsideQuotes(s, (c, i) => {
    if (c === '[' || c === '{') depth++;
    else if (c === ']' || c === '}') depth--;
    else if (c === ',' && depth === 0) cuts.push(i);
    return false;
  });
  if (depth !== 0 || quotesOpen(s)) throw yamlErr(ln, '的引號或括號沒有成對');
  let from = 0;
  for (const i of cuts) { out.push(s.slice(from, i)); from = i + 1; }
  cur = s.slice(from);
  if (cur.trim() !== '') out.push(cur); // 結尾多一個逗號（`[a, b,]`）YAML 允許，不當成空元素
  return out;
}

// 走完整行引號還沒關 → true
function quotesOpen(s) {
  let q = null;
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (q) { if (q === '"' && c === '\\') i++; else if (c === q) q = null; } else if ((c === '"' || c === "'") && quoteOpens(s, i)) q = c;
  }
  return q !== null;
}

const NUM_RE = /^[-+]?(\d+\.?\d*|\.\d+)([eE][-+]?\d+)?$/;

// YAML 雙引號字串的逸出（\x41、\u0041、\n、\t …）；看不懂的逸出直接報錯
const ESC = { 0: '\0', a: '\x07', b: '\b', t: '\t', '\t': '\t', n: '\n', v: '\v', f: '\f', r: '\r', e: '\x1b', ' ': ' ', '"': '"', '/': '/', '\\': '\\', N: '\x85', _: '\xa0', L: '\u2028', P: '\u2029' };
function unescapeDouble(body, ln, whole) {
  let out = '';
  for (let i = 0; i < body.length; i++) {
    const c = body[i];
    if (c !== '\\') { out += c; continue; }
    const e = body[++i];
    if (e === undefined) throw yamlErr(ln, '的字串寫法看不懂:' + whole);
    if (Object.hasOwn(ESC, e)) { out += ESC[e]; continue; }
    const len = { x: 2, u: 4, U: 8 }[e];
    const hex = len ? body.slice(i + 1, i + 1 + len) : '';
    if (!len || hex.length !== len || !/^[0-9a-fA-F]+$/.test(hex)) throw yamlErr(ln, '的字串逸出看不懂:' + whole);
    try { out += String.fromCodePoint(parseInt(hex, 16)); } catch (err) { throw yamlErr(ln, '的字串逸出看不懂:' + whole); }
    i += len;
  }
  return out;
}

// inFlow：在 [ ] 或 { } 裡面的值；平台的 YAML 解析不收含 { } [ ] 的未加引號字串
function scalar(raw, ln, inFlow = false) {
  const s = raw.trim();
  if (s === '' || s === '~' || s === 'null' || s === 'Null' || s === 'NULL') return null;
  if (s === 'true' || s === 'True' || s === 'TRUE') return true;
  if (s === 'false' || s === 'False' || s === 'FALSE') return false;
  if (s[0] === '"') {
    if (s.length < 2 || s.at(-1) !== '"' || quotesOpen(s)) throw yamlErr(ln, '的引號沒有成對');
    return unescapeDouble(s.slice(1, -1), ln, s);
  }
  if (s[0] === "'") {
    if (s.length < 2 || s.at(-1) !== "'") throw yamlErr(ln, '的引號沒有成對');
    return s.slice(1, -1).replace(/''/g, "'");
  }
  if (s[0] === '[') {
    if (s.at(-1) !== ']') throw yamlErr(ln, '的 [ 沒有對應的 ]');
    return splitTop(s.slice(1, -1), ln).map((x) => scalar(x, ln, true));
  }
  if (NUM_RE.test(s)) return Number(s);
  if (/^[-+]?\.(inf|Inf|INF)$/.test(s)) return s[0] === '-' ? -Infinity : Infinity;
  if (/^\.(nan|NaN|NAN)$/.test(s)) return NaN;
  if (/^0x[0-9a-fA-F]+$/.test(s)) return parseInt(s.slice(2), 16);
  if (/^0o[0-7]+$/.test(s)) return parseInt(s.slice(2), 8);
  if (/^[|>{!]/.test(s)) throw yamlErr(ln, ':' + UNSUPPORTED + '。目前這行:' + s);
  if (/^[&*}@`%]/.test(s) || /: /.test(s)) throw yamlErr(ln, '的寫法本機不支援:' + s);
  if (inFlow && /[{}[\]]/.test(s)) throw yamlErr(ln, '的值含 { } [ ] 卻沒加引號(在 [ ] 或 { } 裡面要加引號,平台的 YAML 解析也不收這種寫法):' + s);
  return s;
}

// key 可加引號；key 的結尾是「冒號後面接空白或行尾」的那個冒號。看不懂回 null
const KEY_RE = /^[A-Za-z_][A-Za-z0-9_.-]*$/;
function parseKey(s) {
  const t = s.trimStart();
  if (t[0] === '"' || t[0] === "'") {
    let i = 1;
    for (; i < t.length; i++) {
      if (t[0] === '"' && t[i] === '\\') i++;
      else if (t[i] === t[0]) { if (t[0] === "'" && t[i + 1] === "'") i++; else break; }
    }
    const after = t.slice(i + 1).match(/^\s*:(\s|$)/);
    if (i >= t.length || !after) return null;
    const lit = t.slice(0, i + 1);
    let key;
    try { key = scalar(lit, 0); } catch (e) { return null; }
    return typeof key === 'string' ? [key, t.slice(i + 1).replace(/^\s*:/, '')] : null;
  }
  const m = /:(\s|$)/.exec(t);
  if (!m) return null;
  const key = t.slice(0, m.index).trim();
  return KEY_RE.test(key) ? [key, t.slice(m.index + 1)] : null;
}

function splitKV(s, ln) {
  const kv = parseKey(s);
  if (!kv) {
    if (!/:(\s|$)/.test(s)) throw yamlErr(ln, '看不懂(需要 key: 值):' + s);
    throw yamlErr(ln, '的 key 看不懂:' + s.slice(0, s.search(/:(\s|$)/)));
  }
  return kv;
}

// 括號深度（略過引號內）；> 0 表示這行的 [ 或 { 還沒關
function flowDepth(s) {
  let d = 0;
  scanOutsideQuotes(s, (c) => { if (c === '[' || c === '{') d++; else if (c === ']' || c === '}') d--; return false; });
  return d;
}

// 把檔案切成有意義的列：去註解與空行、記縮排；值是 [ 或 { 開頭卻沒關的（多行 flow 清單）併成一列。
// 區塊字串（| 或 >）底下的內容照原樣列出、不做併行，由讀它的人略過。
function loadRows(text, { tabCheck = false } = {}) {
  const lines = stripBom(text).split(/\r?\n/);
  const rows = [];
  let blockBase = -1; // 在 | 或 > 區塊字串內：> blockBase 的縮排都是字串內容
  for (let n = 0; n < lines.length; n++) {
    const t = stripComment(lines[n]).replace(/\s+$/, '');
    if (t.trim() === '') continue;
    const indent = t.length - t.trimStart().length;
    if (blockBase >= 0 && indent > blockBase) { rows.push({ ln: n + 1, indent, text: t.trimStart() }); continue; }
    blockBase = -1;
    if (tabCheck && /^\s*\t/.test(t)) throw yamlErr(n + 1, '用了 Tab 縮排,請改用空白');
    let body = t.trimStart();
    if (/(^|:\s+|^-\s+)[|>][-+0-9]*$/.test(body)) blockBase = indent;
    if (/^(?:-\s+)?(?:(?:"[^"]*"|'[^']*'|[A-Za-z_][A-Za-z0-9_.-]*):\s*)?[[{]/.test(body) && flowDepth(body) > 0) {
      let j = n + 1;
      let joined = body;
      while (j < lines.length && flowDepth(joined) > 0) {
        const c = stripComment(lines[j]).trim();
        if (c !== '') joined += ' ' + c;
        j++;
      }
      if (flowDepth(joined) <= 0) { body = joined; n = j - 1; }
    }
    rows.push({ ln: n + 1, indent, text: body });
  }
  return rows;
}

// loadRows 之後再處理「文件」層級的事：--- 起始線、... 結尾線、第二份文件（平台不收）、
// 整份多縮排一格（YAML 允許）、頂層 key 重複（平台不收）。
function docRows(text, opts) {
  const all = loadRows(text, opts);
  const rows = [];
  let seen = false;
  all.forEach((r, k) => {
    if (r.indent === 0 && (r.text === '---' || r.text === '...')) {
      const hasMore = all.slice(k + 1).some((x) => !(x.indent === 0 && x.text === '...'));
      if (r.text === '---' && !seen) return;                   // 文件起始線
      if (r.text === '...' && !hasMore && seen) return;       // 文件結尾線
      throw yamlErr(r.ln, '的 ' + r.text + ' 把檔案切成多份文件,平台不收;一個檔案只能有一份文件');
    }
    seen = true;
    rows.push(r);
  });
  if (rows.length && rows[0].indent > 0) {
    const base = rows[0].indent;
    const bad = rows.find((r) => r.indent < base);
    if (bad) throw yamlErr(bad.ln, '的縮排不對(比第一行還淺):' + bad.text);
    for (const r of rows) r.indent -= base;
  }
  const keys = new Set();
  for (const r of rows) {
    if (r.indent !== 0 || r.text.startsWith('- ')) continue;
    const kv = parseKey(r.text);
    if (!kv) continue;
    if (keys.has(kv[0])) throw yamlErr(r.ln, '的 key 重複:' + kv[0]);
    keys.add(kv[0]);
  }
  return rows;
}

export function readOps(dir) {
  const file = path.join(dir, 'ops.yaml');
  if (!fs.existsSync(file)) return null;
  const raw = fs.readFileSync(file, 'utf8');
  if (Buffer.byteLength(raw, 'utf8') > MAX_YAML_BYTES) throw new Error('ops.yaml 超過 64KB 上限(平台只收 64KB 以內)');
  const rows = docRows(raw, { tabCheck: true });
  if (rows.length && /^[[{]/.test(rows[0].text)) throw yamlErr(rows[0].ln, ':' + UNSUPPORTED);
  const out = {};
  let i = 0;
  // 讀一段縮排比 base 深的 `- x` 純量清單
  const blockList = (base) => {
    const list = [];
    while (i < rows.length && (rows[i].indent > base || (rows[i].indent === base && rows[i].text.startsWith('- ')))) {
      const r = rows[i];
      if (!r.text.startsWith('- ')) throw yamlErr(r.ln, '看不懂(這裡只能是 `- 值` 清單):' + r.text);
      list.push(scalar(r.text.slice(2), r.ln));
      i++;
    }
    return list;
  };
  const setKey = (obj, key, rest, r, keyIndent) => {
    if (has(obj, key)) throw yamlErr(r.ln, '的 key 重複:' + key);
    i++;
    // 值在下一行：縮排比 key 深的清單，或與 key 同縮排的 `- x` 清單（YAML 允許，平台接受）
    const nested = i < rows.length && (rows[i].indent > keyIndent || (rows[i].indent === keyIndent && rows[i].text.startsWith('- ')));
    obj[key] = rest.trim() === '' ? (nested ? blockList(keyIndent) : null) : scalar(rest, r.ln);
  };
  const flowMap = (s, ln) => {
    if (s.at(-1) !== '}') throw yamlErr(ln, '的 { 沒有對應的 }');
    const o = {};
    for (const part of splitTop(s.slice(1, -1), ln)) {
      const [k, v] = splitKV(part, ln);
      if (has(o, k)) throw yamlErr(ln, '的 key 重複:' + k);
      o[k] = scalar(v, ln, true);
    }
    return o;
  };
  while (i < rows.length) {
    const r = rows[i];
    if (r.indent !== 0) throw yamlErr(r.ln, '的縮排不對:' + r.text);
    const [key, rest] = splitKV(r.text, r.ln);
    if (key !== 'endpoints') {
      if (key === 'google_scopes' || key === 'prefix') setKey(out, key, rest, r, 0);
      else { i++; while (i < rows.length && (rows[i].indent > 0 || rows[i].text.startsWith('- '))) i++; } // 其他頂層 key：本機不用，略過其區塊
      continue;
    }
    if (has(out, key)) throw yamlErr(r.ln, '的 key 重複:' + key);
    i++;
    if (rest.trim() !== '') { out.endpoints = scalar(rest, r.ln); continue; } // 例：endpoints: []
    const eps = [];
    // 清單項可與 `endpoints:` 同縮排（YAML 允許，平台接受）
    while (i < rows.length && (rows[i].indent > 0 || rows[i].text.startsWith('- '))) {
      const it = rows[i];
      if (!it.text.startsWith('- ')) throw yamlErr(it.ln, '看不懂(endpoints 底下每筆要以 `- ` 開頭):' + it.text);
      const body = it.text.slice(2);
      if (body.trimStart()[0] === '{') { eps.push(flowMap(body.trim(), it.ln)); i++; continue; }
      const ep = {};
      const keyIndent = it.indent + 2 + (body.length - body.trimStart().length);
      const first = { ...it, text: body.trimStart() };
      const [k1, v1] = splitKV(first.text, it.ln);
      setKey(ep, k1, v1, first, keyIndent);
      while (i < rows.length && rows[i].indent === keyIndent && !rows[i].text.startsWith('- ')) {
        const [k, v] = splitKV(rows[i].text, rows[i].ln);
        setKey(ep, k, v, rows[i], keyIndent);
      }
      eps.push(ep);
    }
    out.endpoints = eps.length ? eps : null; // `endpoints:` 底下什麼都沒有＝YAML 的 null（平台不收）
  }
  return out;
}

// ---------- readNetwork：讀 manifest.yaml 的 network 區塊（只支援 allow 的 flow／block 清單）----------
// 回傳 undefined（沒有 network）、null（network: 空）或 { allow?: [...] }；其他欄位本機不用，略過。
export function readNetwork(dir) {
  try { return readNetworkRaw(dir); } catch (e) { throw new Error(e.message.replace(/^ops\.yaml /, 'manifest.yaml ')); }
}

function readNetworkRaw(dir) {
  const file = path.join(dir, 'manifest.yaml');
  let text;
  try { text = fs.readFileSync(file, 'utf8'); } catch (e) { return undefined; }
  const rows = docRows(text);
  const mErr = (ln, what) => new Error('manifest.yaml 第 ' + ln + ' 行' + what);
  let i = rows.findIndex((r) => r.indent === 0 && /^network:(\s|$)/.test(r.text));
  if (i < 0) return undefined;
  const head = rows[i];
  const rest = head.text.slice('network:'.length).trim();
  const flow = (s, ln) => {
    if (s[0] !== '{' || s.at(-1) !== '}') throw mErr(ln, '的 network 看不懂:' + s);
    const o = {};
    const seen = new Set();
    for (const part of splitTop(s.slice(1, -1), ln)) {
      const kv = parseKey(part);
      if (!kv) throw mErr(ln, '看不懂(需要 key: 值):' + part.trim());
      if (seen.has(kv[0])) throw mErr(ln, '的 key 重複:' + kv[0]);
      seen.add(kv[0]);
      if (kv[0] === 'allow') o.allow = scalar(kv[1], ln, true);
    }
    return o;
  };
  if (rest !== '') return rest === '~' || rest === 'null' ? null : flow(rest, head.ln);
  i++;
  if (!(i < rows.length && rows[i].indent > 0)) return null;
  const out = {};
  const seenKeys = new Set();
  const base = rows[i].indent;
  while (i < rows.length && rows[i].indent > 0) {
    const r = rows[i];
    if (r.indent !== base) throw mErr(r.ln, '的縮排不對:' + r.text);
    const kv = parseKey(r.text);
    if (!kv) throw mErr(r.ln, '看不懂(需要 key: 值):' + r.text);
    const [key, v] = kv;
    if (seenKeys.has(key)) throw mErr(r.ln, '的 key 重複:' + key);
    seenKeys.add(key);
    i++;
    if (key !== 'allow') { while (i < rows.length && rows[i].indent > base) i++; continue; }
    if (v.trim() !== '') { out.allow = scalar(v, r.ln); continue; }
    const list = [];
    while (i < rows.length && (rows[i].indent > base || (rows[i].indent === base && rows[i].text.startsWith('- ')))) {
      if (!rows[i].text.startsWith('- ')) throw mErr(rows[i].ln, '看不懂(這裡只能是 `- 值` 清單):' + rows[i].text);
      list.push(scalar(rows[i].text.slice(2), rows[i].ln));
      i++;
    }
    out.allow = list.length ? list : null;
  }
  return out;
}

// ---------- manifest.yaml 其他欄位（上架時平台逐欄檢查；規則值在 capabilities.json 的 manifest 段）----------
const FIELD_KEYS = ['display_name', 'domain', 'subdomain', 'short_desc', 'pain', 'vendor', 'contact', 'shell'];

// 讀頂層的這些欄位成平台收到的型別（字串／數字／布林／null；有縮排的區塊值標成物件，一定不是合法字串）
export function readManifestFields(dir) {
  let text;
  try { text = fs.readFileSync(path.join(dir, 'manifest.yaml'), 'utf8'); } catch (e) { return {}; }
  try {
    const rows = docRows(text);
    const out = {};
    for (let i = 0; i < rows.length; i++) {
      const r = rows[i];
      if (r.indent !== 0 || r.text.startsWith('- ')) continue;
      const kv = parseKey(r.text);
      if (!kv || !FIELD_KEYS.includes(kv[0])) continue;
      const [key, rest] = kv;
      if (rest.trim() !== '') { out[key] = scalar(rest, r.ln); continue; }
      const nx = rows[i + 1];
      out[key] = nx && (nx.indent > 0 || nx.text.startsWith('- ')) ? {} : null;
    }
    return out;
  } catch (e) { throw new Error(e.message.replace(/^ops\.yaml /, 'manifest.yaml ')); }
}

// ---------- manifest.yaml 的 platform_tools（要用哪些項目的平台工具；規則同平台上架檢查）----------
const MAX_PLATFORM_ITEMS = 10;

// 回傳 { ok: true, items } 或 { ok: false, field, message }。catalog＝platform-tools.json
export function readPlatformTools(dir, catalog) {
  const bad = (field, message) => ({ ok: false, field, message });
  let text;
  try { text = fs.readFileSync(path.join(dir, 'manifest.yaml'), 'utf8'); } catch (e) { return { ok: true, items: [] }; }
  let value;
  try {
    const rows = docRows(text);
    for (let i = 0; i < rows.length; i++) {
      const r = rows[i];
      if (r.indent !== 0 || r.text.startsWith('- ')) continue;
      const kv = parseKey(r.text);
      if (!kv) continue;
      const nested = [];
      for (let j = i + 1; j < rows.length && (rows[j].indent > 0 || rows[j].text.startsWith('- ')); j++) nested.push(rows[j]);
      if (kv[0] === 'agent' && (/\buses\b/.test(kv[1]) || nested.some((x) => parseKey(x.text)?.[0] === 'uses'))) {
        return bad('agent.uses', 'agent.uses 已改名，請改用頂層的 platform_tools: [項目代號]');
      }
      if (kv[0] !== 'platform_tools') continue;
      if (kv[1].trim() !== '') value = scalar(kv[1], r.ln);
      else value = nested.length ? nested.map((x) => (x.text.startsWith('- ') ? scalar(x.text.slice(2), x.ln) : {})) : null;
    }
  } catch (e) { throw new Error(e.message.replace(/^ops\.yaml /, 'manifest.yaml ')); }
  if (value === undefined || value === null) return { ok: true, items: [] };
  const open = Object.keys(catalog.items).filter((k) => catalog.items[k].tools.length).join('、');
  if (!Array.isArray(value) || value.length < 1 || value.length > MAX_PLATFORM_ITEMS || !value.every((x) => typeof x === 'string')) {
    return bad('platform_tools', '必須是 1 到 ' + MAX_PLATFORM_ITEMS + ' 個項目代號的清單,可用:' + open);
  }
  if (new Set(value).size !== value.length) return bad('platform_tools', '項目代號不可重複');
  const unknown = value.filter((x) => !Object.hasOwn(catalog.items, x) || !catalog.items[x].tools.length);
  if (unknown.length) return bad('platform_tools', '沒有開放工具的代號:' + unknown.slice(0, 5).join('、') + ';可用:' + open);
  return { ok: true, items: value };
}

const cpLen = (s) => Array.from(s).length;

// 回傳 { ok: true } 或 { ok: false, field, message }；順序與訊息同平台的 manifest 檢查
export function checkManifestFields(f, caps) {
  const m = caps.manifest;
  const bad = (field, message) => ({ ok: false, field, message });
  const str = (key, label) => {
    const v = f[key];
    return typeof v === 'string' && v.trim() !== '' ? v.trim() : null;
  };
  const missing = (key, label) => bad(key, '缺少必填欄位「' + label + '」(' + key + ')或內容不是文字');
  if (str('display_name') === null) return missing('display_name', '項目名稱');
  const domain = str('domain');
  if (domain === null) return missing('domain', '場域');
  let sub;
  if (f.subdomain !== undefined && f.subdomain !== null && f.subdomain !== '') {
    if (typeof f.subdomain !== 'string') return bad('subdomain', '子別必須是文字');
    sub = f.subdomain.trim();
  }
  const subs = Object.hasOwn(m.domains, domain) ? m.domains[domain] : undefined;
  if (!subs) return bad('domain', '場域「' + domain + '」不在允許清單內');
  if (sub !== undefined && !subs.includes(sub)) return bad('subdomain', '子別「' + sub + '」不屬於場域「' + domain + '」');
  const sd = str('short_desc');
  if (sd === null) return missing('short_desc', '簡述');
  if (cpLen(sd) > m.short_desc_max) return bad('short_desc', '簡述不得超過 ' + m.short_desc_max + ' 字(目前 ' + cpLen(sd) + ' 字)');
  const pain = str('pain');
  if (pain === null) return missing('pain', '痛點');
  if (cpLen(pain) > m.pain_max) return bad('pain', '痛點不得超過 ' + m.pain_max + ' 字(目前 ' + cpLen(pain) + ' 字)');
  if (str('vendor') === null) return missing('vendor', '廠商');
  if (str('contact') === null) return missing('contact', '聯絡方式');
  if (f.shell !== undefined && f.shell !== null
    && !(typeof f.shell === 'string' && new RegExp('^' + m.shell_re + '$').test(f.shell.trim()))) {
    return bad('shell', '殼版本(shell)須為加引號的主版號文字,例如 shell: "1"');
  }
  return { ok: true };
}

// ---------- ops.yaml：平台上架解析（先於部署）比部署層更嚴的幾處 ----------
// 規則：conn 寫空清單要拒絕；google_scopes 不得含空字串，寫 null 視同沒寫。
// 其餘（endpoints 空清單可以；points、est_usd、cap_est_usd 寫 null 視同沒寫）兩層一致，交給 validateManifest。
// 回傳 { ok: true, ops }（google_scopes 已正規化）或 { ok: false, field, message }。
export function checkOpsLikeUpload(ops) {
  const bad = (field, message) => ({ ok: false, field, message });
  if (!isObj(ops)) return { ok: true, ops };
  if (Array.isArray(ops.endpoints)) {
    for (let i = 0; i < ops.endpoints.length; i++) {
      const e = ops.endpoints[i];
      if (!isObj(e)) continue;
      const f = 'package.ops.endpoints[' + i + ']';
      if (Array.isArray(e.conn) && e.conn.length === 0) return bad(f + '.conn', 'endpoints 第 ' + (i + 1) + ' 筆:conn 不能是空清單(不需要連線就整行刪掉)');
    }
  }
  let scopes = ops.google_scopes;
  if (scopes === null) scopes = undefined;
  if (Array.isArray(scopes) && scopes.some((s) => s === '')) return bad('package.ops.google_scopes', 'google_scopes 須為文字清單(不能有空字串)');
  const next = { ...ops };
  if (scopes === undefined) delete next.google_scopes; else next.google_scopes = scopes;
  return { ok: true, ops: next };
}
