// 本機預覽伺服器：外框頁、閘道（廠商 API／KV 回呼）、preview 模式的 vendor-pages 靜態檔；
// 另含前端準備（複製 inject、npm ci、vite build／dev）。只給本機預覽。
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { VENDOR_PAGE_HEADERS } from '../frame-guard.mjs';
import { VENDOR_FORCED_HEADERS } from './gateway.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const INJECT_DIR = path.join(HERE, '..', 'inject');

const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png',
  '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp', '.ico': 'image/x-icon',
  '.woff': 'font/woff', '.woff2': 'font/woff2', '.txt': 'text/plain; charset=utf-8', '.map': 'application/json',
};

function send(res, status, headers, body) {
  res.writeHead(status, { ...headers, 'content-length': Buffer.byteLength(body) });
  res.end(body);
}

function serveDist(req, res, rel, distDir) {
  const h = { ...VENDOR_PAGE_HEADERS };
  if (req.method !== 'GET' && req.method !== 'HEAD') return send(res, 405, { ...h, 'content-type': 'text/plain; charset=utf-8' }, 'Method Not Allowed');
  const notFound = () => send(res, 404, { ...h, 'content-type': 'text/plain; charset=utf-8' }, 'Not Found');
  let p;
  try { p = decodeURIComponent(rel); } catch (e) { return notFound(); }
  // 縱深防禦：下面 realpath＋startsWith 才是主防線，這裡先擋掉含 .. 的路徑（path.join 會把 foo/..%2fa.js 正規化成 a.js）
  if (p.includes('\0') || p.includes('\\') || p.split('/').includes('..')) return notFound();
  if (p === '' || p.endsWith('/')) p += 'index.html';
  let real;
  try {
    const root = fs.realpathSync(distDir);
    real = fs.realpathSync(path.join(root, p));
    if (!real.startsWith(root + path.sep)) return notFound();
    if (!fs.statSync(real).isFile()) return notFound();
  } catch (e) { return notFound(); }
  let data;
  try { data = fs.readFileSync(real); } catch (e) { return notFound(); }
  res.writeHead(200, { ...h, 'content-type': MIME[path.extname(real).toLowerCase()] ?? 'application/octet-stream', 'content-length': data.length });
  res.end(req.method === 'HEAD' ? undefined : data);
}

// dev 的頁面路徑每次啟動隨機（別的網站猜不到就讀不到 vite 的原始碼）
export function makeDevBase(item) {
  return `/vendor-pages/${item}/dev-${crypto.randomBytes(8).toString('hex')}/`;
}

const HOSTS = (port) => [`localhost:${port}`, `127.0.0.1:${port}`, `[::1]:${port}`];

// 回傳尚未 listen 的 http.Server
export function createPreviewServer({ item, version, mode, devPort = 5171, devBase = `/vendor-pages/${item}/dev/`, distDir, gateway }) {
  const cfg = {
    item, mode, title: item, points: '1,000 點',
    iframeSrc: mode === 'dev'
      ? `http://localhost:${devPort}${devBase}`
      : `/vendor-pages/${item}/${version}/`,
  };
  const frameHtml = fs.readFileSync(path.join(HERE, 'frame.html'), 'utf8')
    .replace('__AIOP_CFG__', JSON.stringify(cfg).replace(/</g, '\\u003c'));
  const frameJs = fs.readFileSync(path.join(HERE, 'frame.js'));
  const guardJs = fs.readFileSync(path.join(HERE, '..', 'frame-guard.mjs'));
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
    if (pathname === '/_aiop/frame.js' && req.method === 'GET') return send(res, 200, JS, frameJs);
    if (pathname === '/_aiop/frame-guard.mjs' && req.method === 'GET') return send(res, 200, JS, guardJs);
    // 平台對 /v1/vendor/* 的所有回應（含錯誤）一律強制這組標頭；send() 的 writeHead 會合併 setHeader 的值
    if (pathname.startsWith('/v1/vendor/')) for (const [k, v] of Object.entries(VENDOR_FORCED_HEADERS)) res.setHeader(k, v);
    if (pathname.startsWith('/v1/vendor/' + item + '/')) {
      // 只收外框自己的同源 fetch：Origin 不存在或＝外框 origin，且帶自訂標頭 X-Aiop-Frame
      // （自訂標頭使跨站請求必走 preflight，而本伺服器不回應 CORS）
      const o = req.headers.origin;
      const originOk = o === undefined || HOSTS(port).some((h) => o === 'http://' + h);
      if (!originOk || req.headers['x-aiop-frame'] !== '1') {
        return send(res, 403, { 'content-type': 'application/json' }, '{"error":"forbidden_origin"}');
      }
      return gateway.handleVendor(req, res);
    }
    if (pathname.startsWith('/_aiop/callback/')) {
      // 回呼是後端子進程打的，不會帶 Origin；瀏覽器發的一律拒絕
      if (req.headers.origin !== undefined) {
        return send(res, 403, { 'content-type': 'application/json' }, '{"error":"forbidden_origin"}');
      }
      return gateway.handleCallback(req, res);
    }
    const pre = `/vendor-pages/${item}/${version}/`;
    if (mode === 'preview' && pathname.startsWith(pre)) return serveDist(req, res, pathname.slice(pre.length), distDir);
    return send(res, 404, { 'content-type': 'text/plain; charset=utf-8' }, 'Not Found');
  };
  // 任何同步例外都只回 500，不得讓預覽進程崩潰（會孤立後端與 vite）
  return http.createServer((req, res) => {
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
