// 本機預覽／打包共用的平台規則值（env.local、requirements.txt、工具頁靜態檔）。
// 數字與正規式照平台部署與上架的實際檢查；tests/contract/parity/ 的漂移守衛會比對原始檔。
import fs from 'node:fs';
import path from 'node:path';

// ---- env.local ----
export const ENV_NAME_RE = /^[A-Z][A-Z0-9_]{0,63}$/;
export const RESERVED_EXACT = ['HTTP_PROXY', 'HTTPS_PROXY', 'NO_PROXY', 'PATH', 'HOME', 'TMPDIR', 'GODEBUG', 'GOGC', 'GOMAXPROCS', 'GOMEMLIMIT'];
export const RESERVED_PREFIX = ['AIP_', 'MTSV_', 'PYTHON', 'DOCKER_', 'LD_', 'XDG_', 'SSL_'];
export const ENV_VALUE_MAX = 4096; // 單一值（字元數）
export const ENV_TOTAL_MAX = 64 * 1024; // 全部變數序列化成 JSON 後的位元組數（見 pyJsonBytes）

// 平台送給部署程序的是 json.dumps(env, separators=(",", ":"))（ensure_ascii 預設開）的位元組數：
// 緊湊分隔符；只有 " \ 與控制字元、DEL、非 ASCII 會被跳脫（非 ASCII 每個 UTF-16 單位 \uXXXX＝6 位元組）；鍵照插入順序
export function pyJsonBytes(env) {
  const str = (t) => {
    let n = 2;
    for (let i = 0; i < t.length; i++) {
      const c = t.charCodeAt(i);
      if (c === 0x22 || c === 0x5c || c === 0x0a || c === 0x0d || c === 0x09 || c === 0x08 || c === 0x0c) n += 2;
      else if (c < 0x20 || c > 0x7e) n += 6;
      else n += 1;
    }
    return n;
  };
  const e = Object.entries(env);
  let n = 2;
  for (const [k, v] of e) n += str(k) + 1 + str(v);
  return n + Math.max(0, e.length - 1);
}

// 回傳中文錯誤訊息或 null；訊息只含變數名稱，不含值
export function checkEnvRules(env) {
  const entries = Object.entries(env ?? {});
  for (const [k, v] of entries) {
    if (!ENV_NAME_RE.test(k)) return '環境變數 ' + JSON.stringify(k) + ' 名稱不合法:要大寫英數底線、開頭是大寫字母、最長 64 字元';
    if (typeof v !== 'string') return '環境變數 ' + k + ' 的值要是字串';
    if (RESERVED_EXACT.includes(k) || RESERVED_PREFIX.some((p) => k.startsWith(p))) {
      return '環境變數 ' + k + ' 是平台保留名稱,不能自訂(保留:' + RESERVED_EXACT.join('、') + ';開頭 ' + RESERVED_PREFIX.join('、') + ')';
    }
    if (v.includes('\0')) return '環境變數 ' + k + ' 的值含有 NUL 字元,平台不收';
    if (v.length > ENV_VALUE_MAX) return '環境變數 ' + k + ' 的值太長(' + v.length + ' 字元),平台單一值上限 ' + ENV_VALUE_MAX + ' 字元';
  }
  const size = pyJsonBytes(Object.fromEntries(entries));
  if (size > ENV_TOTAL_MAX) return '環境變數總量太大(序列化後 ' + size + ' 位元組),平台上限 ' + ENV_TOTAL_MAX + ' 位元組(64KB);非 ASCII 字元(例如中文)每個字元佔 6 位元組';
  return null;
}

// ---- backend/requirements.txt ----
export const REQ_MAX_BYTES = 1024 * 1024;
export const REQ_NAME_SRC = '[A-Za-z0-9](?:[A-Za-z0-9._-]*[A-Za-z0-9])?';
export const REQ_SPEC_SRC = '(?:===|==|>=|<=|~=|!=|<|>)\\s*[A-Za-z0-9.*+!_-]+';
export const REQ_LINE_RE = new RegExp('^(?:' + REQ_NAME_SRC + '(?:\\[[A-Za-z0-9._-]+(?:,[A-Za-z0-9._-]+)*\\])?'
  + '(?:\\s*' + REQ_SPEC_SRC + '(?:\\s*,\\s*' + REQ_SPEC_SRC + ')*)?)(?:\\s+#.*)?$');
const REQ_ASCII_RE = /^[\t\x20-\x7e\r\n]*$/;

// 回傳 null 或中文錯誤（含行號）。buf 為 Buffer 或字串
export function checkRequirements(buf) {
  const b = Buffer.isBuffer(buf) ? buf : Buffer.from(String(buf), 'utf8');
  if (b.length > REQ_MAX_BYTES) return 'backend/requirements.txt 超過 1MiB,平台不收';
  const s = b.toString('latin1');
  if (!REQ_ASCII_RE.test(s)) {
    const lines = s.replace(/\r\n/g, '\n').replace(/\r/g, '\n').split('\n');
    const i = lines.findIndex((l) => !REQ_ASCII_RE.test(l));
    return 'backend/requirements.txt 第 ' + (i + 1) + ' 行含非 ASCII 或控制字元,平台不收(連註解也不行)';
  }
  const lines = s.replace(/\r\n/g, '\n').replace(/\r/g, '\n').split('\n');
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    // 平台連註解行也不收行尾反斜線（續行）
    if (line.trimEnd().endsWith('\\')) return 'backend/requirements.txt 第 ' + (i + 1) + ' 行以反斜線結尾(續行),平台不收';
    const t = line.trim();
    if (!t || t.startsWith('#')) continue;
    if (!REQ_LINE_RE.test(t)) {
      return 'backend/requirements.txt 第 ' + (i + 1) + ' 行平台不收:每行只能是「套件名」或「套件名[extras]加版本條件」(例 requests>=2.31),'
        + '不能有選項(-r、--index-url…)、網址、環境標記(;)、行尾反斜線續行';
    }
  }
  return null;
}

// 項目資料夾的 backend/requirements.txt；沒有檔案視為通過（平台不要求）
export function checkItemRequirements(itemDir) {
  let raw;
  try { raw = fs.readFileSync(path.join(itemDir, 'backend', 'requirements.txt')); } catch (e) { return null; }
  return checkRequirements(raw);
}

// ---- 工具頁靜態檔 ----
export const PAGE_EXTS = ['.html', '.js', '.mjs', '.css', '.json', '.svg', '.png', '.jpg', '.webp', '.woff2', '.ico'];
export const PAGE_FILE_MAX = 50 * 1024 * 1024;
export const PAGES_TOTAL_MAX = 20 * 1024 * 1024;

// 只算一般檔（略過 symlink），與平台同口徑
export function treeFileBytes(dir) {
  let total = 0;
  if (!fs.existsSync(dir)) return 0;
  (function walk(d) {
    for (const ent of fs.readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, ent.name);
      if (ent.isSymbolicLink()) continue;
      if (ent.isDirectory()) walk(p);
      else if (ent.isFile()) total += fs.lstatSync(p).size;
    }
  })(dir);
  return total;
}

// ---- 上傳 zip ----
export const ZIP_LIMITS = {
  zipBytes: 50 * 1024 * 1024, // zip 本身：上傳端與部署端建置各 64MB，部署時從上架平台下載的上限 50MiB，取最嚴
  entries: 4096, // 項目數（含目錄）
  entryBytes: 64 * 1024 * 1024, // 單一檔案
  unpacked: 256 * 1024 * 1024, // 解壓後總計
  ratio: 100,
};

// ---- 檔案級規則（上架掃描）：禁放檔案、無法掃描的檔案 ----
export const BIN_EXT = /\.(exe|dll|so|dylib|pyc|pyo|class|o|a|bin|jar|wasm|whl|egg|node)$/i;
export const MAGICS = [
  ['ELF', [0x7f, 0x45, 0x4c, 0x46]],
  ['PE／DOS', [0x4d, 0x5a]],
  ['Mach-O', [0xfe, 0xed, 0xfa, 0xce]],
  ['Mach-O', [0xfe, 0xed, 0xfa, 0xcf]],
  ['Mach-O', [0xce, 0xfa, 0xed, 0xfe]],
  ['Mach-O', [0xcf, 0xfa, 0xed, 0xfe]],
  ['Java class／Mach-O fat', [0xca, 0xfe, 0xba, 0xbe]],
  ['WebAssembly', [0x00, 0x61, 0x73, 0x6d]],
];
// 這些副檔名不當文字掃（圖檔、Office 文件、音訊等允許）；其餘檔案要 ≤1MB 且不含 NUL 才掃得了
export const SKIP_TEXT_EXT = /\.(png|jpe?g|gif|webp|ico|pdf|zip|gz|woff2?|ttf|otf|exe|dll|so|dylib|pyc|pyo|class|o|a|bin|jar|wasm|whl|egg|node|docx|xlsx|pptx|mp3|wav|m4a|ogg|avif)$/i;
export const MAX_TEXT_BYTES = 1024 * 1024;

// 回傳中文問題清單（每項含檔名）。files：[{ rel, abs, size }]
export function fileRuleProblems(files) {
  const out = [];
  for (const f of files) {
    const parts = f.rel.split('/');
    const base = parts[parts.length - 1];
    if (parts[0] === 'data') { out.push(f.rel + ':封包內不可放 data/ 資料夾'); continue; }
    if (parts.slice(0, -1).includes('node_modules')) { out.push(f.rel + ':封包內不可放 node_modules/'); continue; }
    if (parts.slice(0, -1).includes('.venv')) { out.push(f.rel + ':封包內不可放 .venv/'); continue; }
    if (BIN_EXT.test(base)) { out.push(f.rel + ':封包內不可放編譯過的二進位檔'); continue; }
    if (f.size >= 2) {
      const fd = fs.openSync(f.abs, 'r');
      const head = Buffer.alloc(4);
      let n = 0;
      try { n = fs.readSync(fd, head, 0, 4, 0); } finally { fs.closeSync(fd); }
      const hit = MAGICS.find(([, m]) => m.every((b, i) => i < n && head[i] === b));
      if (hit) { out.push(f.rel + ':封包內不可放編譯過的二進位檔(' + hit[0] + ')'); continue; }
    }
    if (SKIP_TEXT_EXT.test(f.rel)) continue;
    if (f.size > MAX_TEXT_BYTES) { out.push(f.rel + ':檔案超過 1MB,平台無法掃描(圖檔等請用 png／jpg 等副檔名,資料檔請縮小或移出)'); continue; }
    if (fs.readFileSync(f.abs).includes(0)) out.push(f.rel + ':檔案含二進位內容(NUL 字元),平台無法掃描(例如 .coverage、資料庫檔),請移除');
  }
  return out;
}

// ---- 相依來源（install-guard）：package.json 規格、package-lock.json 的 resolved ----
export const NPM_REGISTRY = 'https://registry.npmjs.org/';
export const BAD_NPM_SPEC = /^(git|github|gitlab|bitbucket|file|link|http|https|ssh|workspace)[:+]|:\/\/|^[\w.-]+\/[\w.-]+(#.*)?$|^\.{0,2}\//;
const DEP_KEYS = ['dependencies', 'devDependencies', 'peerDependencies', 'optionalDependencies', 'overrides', 'resolutions'];
const SEMVER_STRICT = /^\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?(\+[0-9A-Za-z.-]+)?$/;

function walkSpecs(v, cb, name = '') {
  if (typeof v === 'string') return cb(name, v);
  if (v && typeof v === 'object') for (const [k, x] of Object.entries(v)) walkSpecs(x, cb, k);
}

// 回傳問題清單（含套件名稱）
export function checkPackageJsonDeps(text, file = 'frontend/package.json') {
  let j;
  try { j = JSON.parse(text); } catch (e) { return [file + ' 不是合法的 JSON']; }
  const out = [];
  if (!j || typeof j !== 'object') return out;
  for (const k of DEP_KEYS) {
    walkSpecs(j[k], (name, spec) => {
      if (BAD_NPM_SPEC.test(spec.trim())) out.push(file + ' 的相依 ' + name + ' 用了平台不允許的來源寫法(git、file、http、user/repo 簡寫等);套件來源只能走官方 registry');
    });
  }
  return out;
}

export function checkLockfile(text, file = 'frontend/package-lock.json') {
  let j;
  try { j = JSON.parse(text); } catch (e) { return [file + ' 不是合法的 JSON']; }
  const out = [];
  const badPkg = (name) => out.push(file + ' 的套件 ' + name + ' 的來源不是官方 registry(resolved 必須以 ' + NPM_REGISTRY + ' 開頭)');
  const okResolved = (r) => typeof r === 'string' && r.startsWith(NPM_REGISTRY);
  const pk = (j && typeof j === 'object' && j.packages) || {};
  for (const [k, p] of Object.entries(pk)) {
    if (k === '') continue;
    if (!p || typeof p !== 'object') { badPkg(k); continue; }
    if (p.inBundle === true && p.link === undefined && p.resolved === undefined) {
      let anc = k;
      let ok = typeof p.version === 'string' && SEMVER_STRICT.test(p.version) && k.startsWith('node_modules/') && !k.split('/').includes('..');
      if (!ok) { badPkg(k); continue; }
      ok = false;
      for (;;) {
        const i = anc.lastIndexOf('/node_modules/');
        if (i < 0) break;
        anc = anc.slice(0, i);
        const a = pk[anc];
        if (!a || typeof a !== 'object') break;
        if (a.inBundle === true && a.resolved === undefined) continue;
        ok = okResolved(a.resolved) && a.link === undefined;
        break;
      }
      if (!ok) badPkg(k);
      continue;
    }
    if (p.link !== undefined || !okResolved(p.resolved)) badPkg(k);
  }
  const rec = (deps) => {
    for (const [k, d] of Object.entries(deps ?? {})) {
      const vBad = typeof d?.version === 'string' && BAD_NPM_SPEC.test(d.version);
      if (vBad || (d?.resolved !== undefined && !okResolved(d.resolved))) badPkg(k);
      rec(d?.dependencies);
    }
  };
  rec(j && typeof j === 'object' ? j.dependencies : undefined);
  return out;
}
