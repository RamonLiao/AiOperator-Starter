// 打包上傳用 zip:node aiop/pack.mjs <項目資料夾> [輸出資料夾]
// zip 自寫(zlib.deflateRawSync + zlib.crc32,需 Node >= 22),UTF-8 檔名旗標(bit 11)。
// DOS 時間固定為 1980-01-01 00:00,同樣內容永遠產出同樣位元組。
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';
import { readManifest, readOps, readNetwork, validateManifest, readManifestFields, checkManifestFields, checkOpsLikeUpload } from './preview/manifest.mjs';
import { loadCapabilities } from './capabilities.mjs';
import { capHintWarnings } from './cap-hint.mjs';
import { sampleResidueWarnings } from './sample-residue.mjs';
import { ZIP_LIMITS, checkRequirements, fileRuleProblems, checkPackageJsonDeps, checkLockfile } from './preview/platform-rules.mjs';

// 與上架掃描 S1 的必填檔同（requirements.txt 不在 S1 清單，但 S7 缺它會失敗，見下方 missing 的額外檢查）
export const REQUIRED = [
  'manifest.yaml', 'SKILL.md', 'ops.yaml', 'schemas/request.json', 'schemas/response.json',
  'backend/router.py', 'frontend/Page.tsx', 'frontend/api.ts', 'frontend/package.json',
  'frontend/package-lock.json', 'docs/使用者說明.md',
];
// 目錄必須存在且至少有一個檔案
export const REQUIRED_DIRS = ['tests', 'docs/screenshots'];
// 平台建置一定會用到的前端套件：只檢查有列（dependencies 或 devDependencies 任一處）
export const REQUIRED_FRONTEND_DEPS = [
  ['react', 'dependencies'], ['react-dom', 'dependencies'],
  ['vite', 'devDependencies'], ['@vitejs/plugin-react', 'devDependencies'], ['typescript', 'devDependencies'],
  ['tailwindcss', 'devDependencies'], ['@tailwindcss/vite', 'devDependencies'],
];
const TEXT_MAX_BYTES = 1024 * 1024;
const TREE_MAX = 5000;
const EXCLUDED_DIRS = new Set(['node_modules', 'dist', '__pycache__']);
// 本機產物與工具快取：不進 zip（其餘 . 開頭的檔案照打包，平台會拒的另外報錯）
const EXCLUDED_DOT = new Set(['.git', '.DS_Store', '.venv', '.aiop', '.aiop-data', '.pytest_cache', '.mypy_cache', '.ruff_cache']);
// 平台安裝段不允許的設定檔（相依來源只能走官方 registry）
export const FORBIDDEN_INSTALL_FILES = ['.npmrc', 'frontend/.npmrc', 'backend/.npmrc', 'frontend/etc/npmrc', 'etc/npmrc',
  'frontend/npm-shrinkwrap.json', 'npm-shrinkwrap.json', 'frontend/yarn.lock', 'yarn.lock'];
// 與平台建置同值（平台建置的 ZIP_MAX_RATIO；檢查式 file_size / compress_size > 100 → bad_zip）
const ZIP_MAX_RATIO = ZIP_LIMITS.ratio;
const DOS_TIME = 0;
const DOS_DATE = (0 << 9) | (1 << 5) | 1; // 1980-01-01

// 回傳 true 表示不進 zip(node_modules／dist／__pycache__、EXCLUDED_DOT 列的本機產物;env.local;cap.local.env;aiop.local.json;*.zip)
function excluded(name, isDir) {
  if (EXCLUDED_DOT.has(name)) return true;
  const lower = name.toLowerCase();
  if (lower === 'env.local' || lower === 'cap.local.env' || lower === 'aiop.local.json') return true;
  if (isDir) return EXCLUDED_DIRS.has(name);
  return lower.endsWith('.zip');
}

function collect(root) {
  const files = [];
  const links = [];
  const envFiles = []; // .env*:平台上架掃描會拒收（env.example 才是正確寫法）
  (function walk(rel) {
    const abs = path.join(root, rel);
    for (const ent of fs.readdirSync(abs, { withFileTypes: true })) {
      const isDir = ent.isDirectory();
      const r = rel ? rel + '/' + ent.name : ent.name;
      if (!isDir && /^\.env/i.test(ent.name)) { envFiles.push(r); continue; }
      if (excluded(ent.name, isDir)) continue;
      if (ent.isSymbolicLink()) links.push(r);
      else if (isDir) walk(r);
      else if (ent.isFile()) files.push(r);
    }
  })('');
  files.sort();
  return { files, links, envFiles };
}

function frontendDepProblems(text) {
  let j;
  try { j = JSON.parse(text); } catch (e) { return ['frontend/package.json 不是合法的 JSON']; }
  const listed = new Set();
  if (j && typeof j === 'object' && !Array.isArray(j)) {
    for (const k of ['dependencies', 'devDependencies']) {
      const sec = j[k];
      if (sec && typeof sec === 'object' && !Array.isArray(sec)) for (const n of Object.keys(sec)) listed.add(n);
    }
  }
  return REQUIRED_FRONTEND_DEPS.filter(([n]) => !listed.has(n))
    .map(([n, sec]) => 'frontend/package.json 缺少必要套件 ' + n + '(請列在 ' + sec + ')');
}

function u16(n) { const b = Buffer.alloc(2); b.writeUInt16LE(n); return b; }
function u32(n) { const b = Buffer.alloc(4); b.writeUInt32LE(n >>> 0); return b; }

export function buildZip(entries) {
  const parts = [];
  const central = [];
  let offset = 0;
  for (const { name, data } of entries) {
    const nameBuf = Buffer.from(name, 'utf8');
    const crc = zlib.crc32(data);
    let body = data;
    let method = 0;
    if (data.length > 0) {
      const d = zlib.deflateRawSync(data, { level: 9 });
      if (d.length < data.length) { body = d; method = 8; }
      if (data.length / body.length > ZIP_MAX_RATIO) {
        throw new Error('壓縮比過高,平台會判定 zip 無效(bad_zip),未產出 zip:' + name +
          '(原始 ' + data.length + ' 位元組 → 壓縮後 ' + body.length + ',壓縮比 ' + (data.length / body.length).toFixed(1) + ' > 上限 ' + ZIP_MAX_RATIO + ')。請縮小或移除這個檔案(例如大量重複內容的資料檔)。');
      }
    }
    if (data.length > 0xfffffffe || offset > 0xfffffffe) throw new Error('檔案過大,不支援超過 4GB 的 zip:' + name);
    const common = Buffer.concat([
      u16(20), u16(0x0800), u16(method), u16(DOS_TIME), u16(DOS_DATE),
      u32(crc), u32(body.length), u32(data.length), u16(nameBuf.length), u16(0),
    ]);
    const local = Buffer.concat([u32(0x04034b50), common, nameBuf]);
    parts.push(local, body);
    central.push(Buffer.concat([
      u32(0x02014b50), u16(20), common, u16(0), u16(0), u16(0), u32(0), u32(offset), nameBuf,
    ]));
    offset += local.length + body.length;
  }
  const cd = Buffer.concat(central);
  if (entries.length > 0xffff) throw new Error('檔案數過多');
  const eocd = Buffer.concat([
    u32(0x06054b50), u16(0), u16(0), u16(entries.length), u16(entries.length),
    u32(cd.length), u32(offset), u16(0),
  ]);
  return Buffer.concat([...parts, cd, eocd]);
}

export function pack(itemDir, outDir = '.', { log = console.log } = {}) {
  const root = path.resolve(itemDir);
  if (!fs.existsSync(root) || !fs.statSync(root).isDirectory()) throw new Error('找不到項目資料夾:' + root);
  const { name, version } = readManifest(root);
  const { files, links, envFiles } = collect(root);
  if (links.length) {
    throw new Error('項目內含符號連結(symlink),不能打包,請改成實際檔案:\n  ' + links.join('\n  '));
  }
  if (envFiles.length) {
    throw new Error('項目內含環境變數檔(.env*),平台上架會拒收,未產出 zip。請移除,要列變數名稱請改寫在 env.example:\n  ' + envFiles.map((f) => path.basename(root) + '/' + f).join('\n  '));
  }
  const pems = files.filter((f) => /\.pem$/i.test(f));
  if (pems.length) {
    throw new Error('項目內含金鑰類檔案(.pem),不能打包,請移除後再試:\n  ' + pems.join('\n  '));
  }
  const keys = files.filter((f) => /\.key$/i.test(f));
  if (keys.length) {
    log('警告:項目內含 .key 檔。平台不會因為副檔名擋下它,但內容若含「-----BEGIN … PRIVATE KEY-----」,平台的金鑰掃描仍會判失敗,請確認裡面沒有私鑰:\n  ' + keys.join('\n  '));
  }
  const badNames = files.filter((f) => f.includes('\\') || /^[A-Za-z]:/.test(f));
  if (badNames.length) {
    throw new Error('檔名含反斜線或以磁碟代號(例如 C:)開頭,平台會拒收(解壓時視為路徑越界),未產出 zip:\n  ' + badNames.join('\n  '));
  }
  const set = new Set(files);
  const installFiles = FORBIDDEN_INSTALL_FILES.filter((f) => set.has(f));
  if (installFiles.length) {
    throw new Error('項目內含平台不允許的安裝設定檔,未產出 zip(套件來源只能走官方 registry):\n  ' + installFiles.join('\n  '));
  }
  const missing = REQUIRED.filter((f) => !set.has(f));
  // 上架掃描 S7 要用它安裝並執行後端測試；缺檔回「缺少 backend/requirements.txt，無法執行測試」→ 掃描不過
  if (!set.has('backend/requirements.txt')) missing.push('backend/requirements.txt(平台上傳後會用它安裝套件並跑測試;沒有第三方套件也要放一個空檔或只有英文註解的檔)');
  for (const d of REQUIRED_DIRS) if (!files.some((f) => f.startsWith(d + '/'))) missing.push(d + '/(至少一個檔案)');
  if (version !== '1.0.0' && !set.has('CHANGELOG.md')) missing.push('CHANGELOG.md(第二版起必附)');
  if (missing.length) throw new Error('缺少必填檔案,未產出 zip:\n  ' + missing.join('\n  '));

  const problems = [];
  const fileProblems = fileRuleProblems(files.map((f) => ({ rel: f, abs: path.join(root, f), size: fs.statSync(path.join(root, f)).size })));
  problems.push(...fileProblems);
  // manifest.yaml／ops.yaml：與 preview 同一組上架規則
  const caps = loadCapabilities();
  const fieldsOk = checkManifestFields(readManifestFields(root), caps);
  if (!fieldsOk.ok) problems.push('manifest.yaml 不符平台上架規則(' + fieldsOk.field + '):' + fieldsOk.message);
  const upload = checkOpsLikeUpload(readOps(root));
  if (!upload.ok) problems.push('ops.yaml 不符平台上架規則(' + upload.field + '):' + upload.message);
  else {
    const network = readNetwork(root);
    const checked = validateManifest({ name, version, ...(network === undefined ? {} : { network }), ops: upload.ops }, caps);
    if (!checked.ok) problems.push((checked.field.startsWith('network') ? 'manifest.yaml' : 'ops.yaml') + ' 不符平台上架規則(' + checked.field + '):' + checked.message);
  }
  const pj = path.join(root, 'frontend/package.json');
  if (fs.statSync(pj).size > TEXT_MAX_BYTES) problems.push('frontend/package.json 檔案過大(上限 1MB)');
  else {
    const txt = fs.readFileSync(pj, 'utf8');
    problems.push(...frontendDepProblems(txt));
    problems.push(...checkPackageJsonDeps(txt).filter((m) => !/不是合法的 JSON/.test(m)));
  }
  const lk = path.join(root, 'frontend/package-lock.json');
  if (fs.statSync(lk).size <= 20 * 1024 * 1024) problems.push(...checkLockfile(fs.readFileSync(lk, 'utf8')));
  if (set.has('backend/requirements.txt')) {
    const rq = checkRequirements(fs.readFileSync(path.join(root, 'backend/requirements.txt')));
    if (rq) problems.push(rq);
  }
  // 與上架掃描同一組提醒（只警告不擋）：直連平台能力已涵蓋的服務、env.example 要使用者填平台金鑰
  let network;
  try { network = readNetwork(root); } catch (e) {
    network = undefined;
    if (!upload.ok) problems.push(e.message); // ops.yaml 不過時上面沒讀 network，格式錯誤在這裡補報
  }
  for (const w of capHintWarnings(root, network, caps)) log('警告:' + w);
  // 還帶著示範項目的名稱、聯絡方式、截圖 → 提醒改掉（只警告不擋）
  for (const w of sampleResidueWarnings(root)) log('警告:' + w);
  if (problems.length) throw new Error('項目內容不符平台上架規則,未產出 zip:\n  ' + problems.join('\n  '));

  // 上傳與部署兩關都要過,取較嚴的值
  const dirs = new Set();
  let unpacked = 0;
  for (const f of files) {
    const size = fs.statSync(path.join(root, f)).size;
    if (size > ZIP_LIMITS.entryBytes) throw new Error('單一檔案超過 ' + (ZIP_LIMITS.entryBytes >> 20) + 'MB,平台不收,未產出 zip:' + f);
    unpacked += size;
    for (let i = f.indexOf('/'); i >= 0; i = f.indexOf('/', i + 1)) dirs.add(f.slice(0, i));
  }
  if (files.length > ZIP_LIMITS.entries) {
    throw new Error('檔案數 ' + files.length + ' 超過平台上限 ' + ZIP_LIMITS.entries + ',未產出 zip。請移除不必要的檔案');
  }
  if (files.length + dirs.size > TREE_MAX) { // 平台掃描解壓後的目錄樹上限(檔案＋資料夾)
    throw new Error('檔案與資料夾共 ' + (files.length + dirs.size) + ' 個,超過平台掃描上限 ' + TREE_MAX + ',未產出 zip');
  }
  if (unpacked > ZIP_LIMITS.unpacked) {
    throw new Error('解壓後總大小 ' + unpacked + ' 位元組,超過平台上限 ' + (ZIP_LIMITS.unpacked >> 20) + 'MB,未產出 zip');
  }

  const zip = buildZip(files.map((f) => ({ name: f, data: fs.readFileSync(path.join(root, f)) })));
  if (zip.length > ZIP_LIMITS.zipBytes) {
    throw new Error('zip 大小 ' + zip.length + ' 位元組,超過平台部署時的下載上限 ' + (ZIP_LIMITS.zipBytes >> 20) + 'MB,未產出 zip');
  }
  const out = path.resolve(outDir);
  fs.mkdirSync(out, { recursive: true });
  const target = path.join(out, name + '-' + version + '.zip');
  if (fs.existsSync(target)) log('注意:覆寫既有檔案 ' + target);
  const tmp = target + '.tmp-' + process.pid;
  try {
    fs.writeFileSync(tmp, zip);
    fs.renameSync(tmp, target);
  } catch (e) {
    fs.rmSync(tmp, { force: true });
    throw e;
  }
  return target;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  const [dir, out] = process.argv.slice(2);
  if (!dir) {
    console.error('用法:node aiop/pack.mjs <項目資料夾> [輸出資料夾]');
    process.exit(2);
  }
  try {
    const z = pack(dir, out || '.');
    console.log('已產出:' + z);
  } catch (e) {
    console.error(e.message);
    process.exit(1);
  }
}
