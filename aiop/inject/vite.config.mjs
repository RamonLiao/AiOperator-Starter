// 平台固定的 vite 設定(廠商的 vite.config 一律不載入)。
// 本資料夾會被複製到 <項目 frontend>/.aiop/，以 `vite build --config .aiop/vite.config.mjs` 在項目 frontend 執行。
// react／tailwind plugin 由 <frontend>/node_modules 解析(設定檔往上一層即是)。
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

const BASE_RE = /^\/vendor-pages\/[a-z][a-z0-9_]{2,63}\/[^/]+\/$/;
if (!BASE_RE.test(process.env.MTSV_BASE ?? '')) {
  throw new Error(
    '環境變數 MTSV_BASE 未設定或格式不符(應為 /vendor-pages/<項目代號>/<版本>/),目前值:' +
      JSON.stringify(process.env.MTSV_BASE ?? null),
  );
}

const BRIDGE = '<script src="./__mtsv_bridge.js"></script>';

const mtsvBridge = {
  name: 'mtsv-bridge',
  transformIndexHtml(html) {
    if (html.includes('./__mtsv_bridge.js')) return html;
    const m = /<head(\s[^>]*)?>/i.exec(html);
    if (!m) return BRIDGE + html;
    const at = m.index + m[0].length;
    return html.slice(0, at) + BRIDGE + html.slice(at);
  },
  // dev 模式:build 才會 emit 檔案,dev 要自己提供,否則 SPA fallback 會回 index.html
  configureServer(server) {
    const base = process.env.MTSV_BASE;
    const file = base + '__mtsv_bridge.js';
    // vite 內建的 cors 中介層排在所有 plugin 之前,`/` 會被它加上 ACAO,再被 base 中介層 302 到隨機 base,
    // 別的網站就能讀到 base。所以 server.cors 關掉,由這裡自己處理:base 以外一律 404(不帶 CORS、不轉址),
    // base 以內只對白名單 Origin(沙箱 iframe 的 null 與外框頁)加 ACAO。
    server.middlewares.use((req, res, next) => {
      const p = (req.url ?? '').split('?')[0];
      if (!p.startsWith(base)) {
        res.statusCode = 404;
        res.setHeader('Content-Type', 'text/plain; charset=utf-8');
        res.end('Not Found');
        return;
      }
      const origin = req.headers.origin;
      if (origin !== undefined) {
        res.setHeader('Vary', 'Origin');
        if (DEV_ORIGINS.includes(origin)) res.setHeader('Access-Control-Allow-Origin', origin);
      }
      if (req.method === 'OPTIONS') {
        res.statusCode = 204;
        res.setHeader('Access-Control-Allow-Methods', 'GET,HEAD,OPTIONS');
        const h = req.headers['access-control-request-headers'];
        if (h) res.setHeader('Access-Control-Allow-Headers', h);
        res.end();
        return;
      }
      next();
    });
    server.middlewares.use((req, res, next) => {
      const p = (req.url ?? '').split('?')[0];
      if (p !== file) return next();
      res.setHeader('Content-Type', 'text/javascript; charset=utf-8');
      res.setHeader('Cache-Control', 'no-cache');
      res.end(readFileSync(new URL('./bridge.js', import.meta.url)));
    });
  },
  generateBundle() {
    this.emitFile({
      type: 'asset',
      fileName: '__mtsv_bridge.js',
      source: readFileSync(new URL('./bridge.js', import.meta.url)),
    });
  },
};

// 只影響 `vite serve`(本機預覽的 dev 模式),不會進 build 產物。
// CSP 同平台,但 connect-src 改成 vite 的 HMR websocket;frame-ancestors 要放行外框頁(不同埠,'self' 不夠);
// 另外 dev 的 react-refresh 前導碼是行內 script、css 以行內 style 注入,所以 dev 才多放行 'unsafe-inline'(平台不放行,build 不受影響)。
const FRAME_ORIGIN = process.env.MTSV_FRAME_ORIGIN || 'http://localhost:5170';
const DEV_ORIGINS = ['null', FRAME_ORIGIN];
const DEV_CSP =
  "sandbox allow-scripts allow-forms allow-downloads allow-popups; default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; connect-src ws://localhost:5171; frame-ancestors " +
  FRAME_ORIGIN;

export default {
  base: process.env.MTSV_BASE,
  root: fileURLToPath(new URL('.', import.meta.url)).replace(/\/$/, ''),
  build: {
    sourcemap: false,
    outDir: process.env.MTSV_OUT_DIR ?? '../dist',
    emptyOutDir: true,
  },
  server: {
    host: 'localhost',
    // 不用萬用 ACAO;CORS 改在 mtsvBridge 中介層處理(見上)
    cors: false,
    headers: { 'Content-Security-Policy': DEV_CSP },
    // root 是 .aiop,Page.tsx 與 node_modules 在上一層
    fs: { allow: [fileURLToPath(new URL('..', import.meta.url)).replace(/\/$/, '')] },
  },
  plugins: [react(), tailwindcss(), mtsvBridge],
};
