// 本機預覽伺服器：外框頁、閘道（廠商 API／KV 回呼）、preview 模式的 vendor-pages 靜態檔；
// 另含前端準備（複製 inject、npm ci、vite build／dev）。只給本機預覽。
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { VENDOR_PAGE_HEADERS } from '../frame-guard.mjs';
import { VENDOR_FORCED_HEADERS, gateErr } from './gateway.mjs';
import { PAGE_EXTS, PAGE_FILE_MAX } from './platform-rules.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const INJECT_DIR = path.join(HERE, '..', 'inject');

// preview 模式只服務平台會服務的副檔名（其餘 404）；dev 模式走 vite dev server，不經這裡
const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png',
  '.jpg': 'image/jpeg', '.webp': 'image/webp', '.woff2': 'font/woff2', '.ico': 'image/x-icon',
};

function send(res, status, headers, body) {
  res.writeHead(status, { ...headers, 'content-length': Buffer.byteLength(body) });
  res.end(body);
}

// 平台的頁面服務（vendor-pages）：404 一律 {"detail":"找不到頁面"}＋no-store；HEAD 等非 GET 回 405 {"detail":"不支援的方法"}＋allow: GET
const JSON_CT = { 'content-type': 'application/json' };
const pageNotFound = (res) => send(res, 404, { ...VENDOR_PAGE_HEADERS, ...JSON_CT, 'cache-control': 'no-store' }, '{"detail":"找不到頁面"}');

function serveDist(req, res, rel, distDir) {
  if (req.method !== 'GET') return send(res, 405, { ...VENDOR_PAGE_HEADERS, ...JSON_CT, allow: 'GET' }, '{"detail":"不支援的方法"}');
  const notFound = () => pageNotFound(res);
  let p;
  try { p = decodeURIComponent(rel); } catch (e) { return notFound(); }
  // 同平台 _bad_path：空路徑、開頭 /、反斜線、NUL、空段／.／..（含結尾 /）一律 404。
  // 縱深防禦：下面 realpath＋startsWith 才是主防線（path.join 會把 foo/..%2fa.js 正規化成 a.js）
  if (p === '' || p.startsWith('/') || p.includes('\0') || p.includes('\\') || p.split('/').some((seg) => seg === '' || seg === '.' || seg === '..')) return notFound();
  // content-type 看請求路徑的副檔名（同平台），不是解析後的實際檔名
  const ctype = MIME[path.extname(p).toLowerCase()];
  if (!PAGE_EXTS.includes(path.extname(p).toLowerCase()) || ctype === undefined) return notFound();
  let real;
  try {
    const root = fs.realpathSync(distDir);
    // 平台部署只複製一般檔與資料夾、略過 symlink：路徑上任何一段是 symlink 都當不存在
    let cur = root;
    for (const seg of p.split('/')) {
      cur = path.join(cur, seg);
      if (fs.lstatSync(cur).isSymbolicLink()) return notFound();
    }
    real = fs.realpathSync(cur);
    if (!real.startsWith(root + path.sep)) return notFound();
    const st = fs.statSync(real);
    if (!st.isFile() || st.size > PAGE_FILE_MAX) return notFound();
  } catch (e) { return notFound(); }
  let data;
  try { data = fs.readFileSync(real); } catch (e) { return notFound(); }
  res.writeHead(200, { ...VENDOR_PAGE_HEADERS, 'content-type': ctype, 'content-length': data.length });
  res.end(data);
}

// dev 的頁面路徑每次啟動隨機（別的網站猜不到就讀不到 vite 的原始碼）
export function makeDevBase(item) {
  return `/vendor-pages/${item}/dev-${crypto.randomBytes(8).toString('hex')}/`;
}

const HOSTS = (port) => [`localhost:${port}`, `127.0.0.1:${port}`, `[::1]:${port}`];

// 回傳尚未 listen 的 http.Server
export function createPreviewServer({ item, version, mode, devPort = 5171, devBase = `/vendor-pages/${item}/dev/`, distDir, gateway, displayName }) {
  const cfg = {
    item, mode, title: item, displayName: displayName || item, chat: gateway?.hasChat === true,
    iframeSrc: mode === 'dev'
      ? `http://localhost:${devPort}${devBase}`
      : `/vendor-pages/${item}/${version}/index.html`, // 平台的 iframe src 帶 index.html；根路徑與結尾斜線平台回 404
  };
  const frameHtml = fs.readFileSync(path.join(HERE, 'frame.html'), 'utf8')
    .replace('__AIOP_CHAT__', gateway?.hasChat ? '<p id="chatnote">這個項目的對話會依用量扣點</p>' : '')
    .replace('__AIOP_CFG__', () => JSON.stringify(cfg).replace(/</g, '\\u003c')); // 用函式：名稱裡的 $ 不當成取代樣式
  const frameJs = fs.readFileSync(path.join(HERE, 'frame.js'));
  const guardJs = fs.readFileSync(path.join(HERE, '..', 'frame-guard.mjs'));
  const uploadJs = fs.readFileSync(path.join(HERE, '..', 'upload-core.mjs'));
  const toolViewJs = fs.readFileSync(path.join(HERE, '..', 'tool-view.mjs'));
  const toolFrameJs = fs.readFileSync(path.join(HERE, 'tool-frame.mjs'));
  const JS = { 'content-type': 'text/javascript; charset=utf-8', 'cache-control': 'no-store' };

  const handle = (req, res) => {
    // 擋 DNS rebinding：Host 只收本機名稱＋實際監聽埠（其餘不轉送、不帶 CORS）
    const port = req.socket.localPort;
    if (!HOSTS(port).includes(req.headers.host)) {
      return send(res, 403, { 'content-type': 'text/plain; charset=utf-8' }, 'Forbidden');
    }
    const url = req.url ?? '/';
    const pathname = url.split('?')[0];
    if (pathname === '/' && req.method === 'GET') {
      return send(res, 200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', 'x-frame-options': 'DENY' }, frameHtml);
    }
    // frame 顯示用：最近一次 paid 結算明細（只在本機 127.0.0.1 服務；Origin 非外框自己 → 拒絕）
    if (pathname === '/_aiop/ledger/last' && req.method === 'GET') {
      const o = req.headers.origin;
      if (o !== undefined && !HOSTS(port).some((h) => o === 'http://' + h)) {
        return send(res, 403, { 'content-type': 'application/json' }, '{"error":"forbidden_origin"}');
      }
      return send(res, 200, { 'content-type': 'application/json', 'cache-control': 'no-store' }, JSON.stringify(gateway.ledger.last()));
    }
    // 外框標題列用：目前餘額（美元；不給點數，換算屬平台內部計價）、閘道最近一次計費請求的結果（seq 遞增）。外框只用這裡的餘額；「本次」看它自己那次回應的標頭，不受別的分頁影響
    if (pathname === '/_aiop/ledger/status' && req.method === 'GET') {
      const o = req.headers.origin;
      if (o !== undefined && !HOSTS(port).some((h) => o === 'http://' + h)) {
        return send(res, 403, { 'content-type': 'application/json' }, '{"error":"forbidden_origin"}');
      }
      let balanceUsd = null;
      try { balanceUsd = gateway.ledger.balanceUsd(); } catch (e) { /* 帳本讀不到：外框不顯示餘額 */ }
      const oc = gateway.outcome ? gateway.outcome() : null;
      return send(res, 200, { 'content-type': 'application/json', 'cache-control': 'no-store' }, JSON.stringify({ balanceUsd, seq: oc ? oc.seq : 0, outcome: oc }));
    }
    if (pathname === '/_aiop/frame.js' && req.method === 'GET') return send(res, 200, JS, frameJs);
    if (pathname === '/_aiop/frame-guard.mjs' && req.method === 'GET') return send(res, 200, JS, guardJs);
    if (pathname === '/_aiop/upload-core.mjs' && req.method === 'GET') return send(res, 200, JS, uploadJs);
    if (pathname === '/_aiop/tool-view.mjs' && req.method === 'GET') return send(res, 200, JS, toolViewJs);
    if (pathname === '/_aiop/tool-frame.mjs' && req.method === 'GET') return send(res, 200, JS, toolFrameJs);
    // 平台工具的確認 API：只給外框。項目頁在沙箱裡（Origin 是 null）、也帶不了自訂標頭
    if (pathname.startsWith('/_aiop/tool-confirmations/')) {
      const o = req.headers.origin;
      const ours = o !== undefined && HOSTS(port).some((h) => o === 'http://' + h);
      if (req.headers['x-aip-confirm'] !== '1' || (o !== undefined && !ours) || (req.method !== 'GET' && !ours)) {
        return send(res, 403, { ...JSON_CT, 'cache-control': 'no-store' }, '{"detail":{"reason":"forbidden_request","message":"請從工具頁操作"}}');
      }
      return gateway.tools.confirm(req, res, pathname.slice('/_aiop/tool-confirmations/'.length));
    }
    // 平台對 /v1/vendor/* 的所有回應（含錯誤）一律強制這組標頭；send() 的 writeHead 會合併 setHeader 的值
    if (pathname.startsWith('/v1/vendor/')) for (const [k, v] of Object.entries(VENDOR_FORCED_HEADERS)) res.setHeader(k, v);
    if (pathname.startsWith('/v1/vendor/' + item + '/')) {
      // 只收外框自己的同源 fetch：Origin 不存在或＝外框 origin，且帶自訂標頭 X-Aiop-Frame
      // （自訂標頭使跨站請求必走 preflight，而本伺服器不回應 CORS）
      const o = req.headers.origin;
      const originOk = o === undefined || HOSTS(port).some((h) => o === 'http://' + h);
      if (!originOk || req.headers['x-aiop-frame'] !== '1') {
        return gateErr(res, 'forbidden_request'); // 平台 gate：403 請從工具頁操作
      }
      return gateway.handleVendor(req, res);
    }
    // 外框上傳：與 /v1/vendor/ 同一道檢查（Origin 不存在或＝外框 origin，且帶 X-Aiop-Frame），其餘一律 404
    if (pathname.startsWith('/v1/vendor-files/')) {
      if (pathname !== `/v1/vendor-files/${item}/upload`) return send(res, 404, JSON_CT, '{"error":"not_found"}');
      const o = req.headers.origin;
      const originOk = o === undefined || HOSTS(port).some((h) => o === 'http://' + h);
      if (!originOk || req.headers['x-aiop-frame'] !== '1') return send(res, 403, JSON_CT, '{"error":"forbidden"}');
      return gateway.handleUpload(req, res);
    }
    // 別的項目前綴、少斜線的 /v1/vendor/<項目>：平台 gate 一律回 JSON 404（同沒登記的路由），不是純文字
    if (pathname.startsWith('/v1/vendor/')) return gateErr(res, 'not_found');
    if (pathname.startsWith('/_aiop/callback/')) {
      // 回呼是後端子進程打的，不會帶 Origin；瀏覽器發的一律拒絕
      if (req.headers.origin !== undefined) {
        return send(res, 403, { 'content-type': 'application/json' }, '{"error":"forbidden_origin"}');
      }
      return gateway.handleCallback(req, res);
    }
    const pre = `/vendor-pages/${item}/${version}/`;
    if (mode === 'preview' && pathname.startsWith(pre)) return serveDist(req, res, pathname.slice(pre.length), distDir);
    if (mode === 'preview' && pathname.startsWith('/vendor-pages/')) return pageNotFound(res); // 版本不符等：平台同樣回頁面 404
    return send(res, 404, { 'content-type': 'text/plain; charset=utf-8' }, 'Not Found');
  };
  // 任何同步例外都只回 500，不得讓預覽進程崩潰（會孤立後端與 vite）
  // requestTimeout: 0：Node 預設 5 分鐘收不完整個請求就回 408，比平台的上傳時限（收 body 600 秒）短；
  // 檔案上傳與回呼寫入各有自己的收 body 時限（file-store 的 timeoutMs），不靠它
  return http.createServer({ requestTimeout: 0 }, (req, res) => {
    try {
      const r = handle(req, res);
      if (r && typeof r.catch === 'function') r.catch(() => fail(res));
    } catch (e) { fail(res); }
  });
}

function fail(res) {
  try {
    if (!res.headersSent) send(res, 500, { 'content-type': 'text/plain; charset=utf-8' }, 'Internal Server Error');
    else res.destroy();
  } catch (e) { /* 連線已斷 */ }
}

// ---- 前端準備 ----

export function copyInject(frontendDir, injectDir = INJECT_DIR) {
  const dest = path.join(frontendDir, '.aiop');
  fs.rmSync(dest, { recursive: true, force: true });
  fs.mkdirSync(dest, { recursive: true });
  // 與平台建置同（install-host.sh：只取 inject/ 頂層一般檔、略過 *.test.mjs；子目錄一律略過）
  for (const f of fs.readdirSync(injectDir)) {
    if (/\.test\.mjs$/.test(f)) continue;
    const src = path.join(injectDir, f);
    let st;
    try { st = fs.statSync(src); } catch (e) { continue; }
    if (!st.isFile()) continue;
    fs.copyFileSync(src, path.join(dest, f));
  }
  return dest;
}

// package-lock.json 的內容雜湊；沒有 lock 回 null（平台建置要求有 lock，本機也不放寬）
export function lockHash(frontendDir) {
  try {
    return crypto.createHash('sha256').update(fs.readFileSync(path.join(frontendDir, 'package-lock.json'))).digest('hex');
  } catch (e) { return null; }
}

// 與平台建置同：npm ci --ignore-scripts（不跑相依套件的 install 腳本）。
// node_modules 不存在、或 lock 雜湊與上次安裝時不同才重裝；run 可注入以便測試。
export function ensureNodeModules(frontendDir, run = spawnSync) {
  const nm = path.join(frontendDir, 'node_modules');
  const stampFile = path.join(nm, '.aiop-lock-hash');
  const want = lockHash(frontendDir);
  if (want !== null && fs.existsSync(path.join(nm, '.bin', 'vite'))) {
    let have = null;
    try { have = fs.readFileSync(stampFile, 'utf8').trim(); } catch (e) { /* 沒有戳記＝重裝 */ }
    if (have === want) return;
  }
  console.log('安裝前端套件(npm ci)…');
  const r = run('npm', ['ci', '--ignore-scripts', '--no-audit', '--no-fund'], { cwd: frontendDir, stdio: ['ignore', 'inherit', 'inherit'] });
  if (r.status !== 0 || want === null) throw new Error('npm ci 失敗,請確認 frontend/package-lock.json 存在且網路可用');
  fs.mkdirSync(nm, { recursive: true });
  fs.writeFileSync(stampFile, want + '\n');
}

export function buildFrontend(frontendDir, name, version) {
  copyInject(frontendDir);
  const r = spawnSync(path.join(frontendDir, 'node_modules', '.bin', 'vite'), ['build', '--config', '.aiop/vite.config.mjs'], {
    cwd: frontendDir, stdio: ['ignore', 'inherit', 'inherit'],
    env: { ...process.env, MTSV_BASE: `/vendor-pages/${name}/${version}/` },
  });
  if (r.status !== 0) throw new Error('前端建置失敗(vite build),請看上方訊息');
  return path.join(frontendDir, 'dist');
}

export function startVite(frontendDir, base, port = 5171, frameOrigin) {
  copyInject(frontendDir);
  const env = { ...process.env, MTSV_BASE: base };
  if (frameOrigin) env.MTSV_FRAME_ORIGIN = frameOrigin;
  return spawn(path.join(frontendDir, 'node_modules', '.bin', 'vite'),
    ['--config', '.aiop/vite.config.mjs', '--port', String(port), '--strictPort'],
    { cwd: frontendDir, env, stdio: ['ignore', 'inherit', 'inherit'] });
}
