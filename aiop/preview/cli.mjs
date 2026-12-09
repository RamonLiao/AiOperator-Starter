#!/usr/bin/env node
// 用法：node aiop/preview/cli.mjs <dev|preview|test> <項目資料夾>
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { readManifest } from './manifest.mjs';
import { ensureVenv, startBackend, missingEnvReminder } from './backend.mjs';
import { createPreviewServer, ensureNodeModules, buildFrontend, startVite, makeDevBase } from './server.mjs';
import { createGateway } from './gateway.mjs';
import { KvStore } from './kv-store.mjs';

const USAGE = '用法:node aiop/preview/cli.mjs <dev|preview|test> <項目資料夾>';

const READY_MS = Number(process.env.AIOP_READY_TIMEOUT_MS) > 0 ? Number(process.env.AIOP_READY_TIMEOUT_MS) : 60000;

// 埠可用＝127.0.0.1 能 listen，且 localhost 沒人接（擋掉只綁 ::1 或萬用位址的占用者）
function portFree(port) {
  return new Promise((resolve) => {
    const srv = net.createServer();
    srv.once('error', () => resolve(false));
    srv.listen(port, '127.0.0.1', () => {
      srv.close(() => {
        const s = net.connect(port, 'localhost');
        s.once('connect', () => { s.destroy(); resolve(false); });
        s.once('error', () => { s.destroy(); resolve(true); });
      });
    });
  });
}

// 回傳錯誤訊息或 null；不啟動任何東西
async function checkPorts(mode, port, backendPort) {
  const list = [['AIOP_PORT', port, '外框'], ['AIOP_BACKEND_PORT', backendPort, '後端']];
  if (mode === 'dev') list.push([null, 5171, 'vite']);
  const seen = new Set();
  for (const [envName, p, label] of list) {
    if (!Number.isInteger(p) || p < 1 || p > 65535) return envName + ' 不是有效的埠號';
    if (seen.has(p)) return label + '埠 ' + p + ' 與其他服務重複,請用 AIOP_PORT、AIOP_BACKEND_PORT 設成不同的埠';
    seen.add(p);
    if (!(await portFree(p))) {
      return label + '埠 ' + p + ' 已被占用。請關掉占用的程式,' +
        (envName ? '或用環境變數換埠,例如 ' + envName + '=' + (p + 10000) + ' npm run ' + mode + ' -- <項目>' : '或結束先前沒關掉的 npm run dev');
    }
  }
  return null;
}

// 後端 /healthz 回 200 才算就緒
function waitHealthy(port, ms = READY_MS) {
  const end = Date.now() + ms;
  return new Promise((resolve, reject) => {
    const tick = async () => {
      try {
        const r = await fetch(`http://127.0.0.1:${port}/healthz`, { signal: AbortSignal.timeout(2000) });
        if (r.status === 200) return resolve();
      } catch (e) { /* 還沒起來 */ }
      if (Date.now() > end) reject(new Error('後端在時限內沒有通過 /healthz,請看上方訊息'));
      else setTimeout(tick, 300);
    };
    tick();
  });
}

function waitPort(port, host, ms = READY_MS) {
  const end = Date.now() + ms;
  return new Promise((resolve, reject) => {
    const tick = () => {
      const s = net.connect(port, host);
      s.once('connect', () => { s.destroy(); resolve(); });
      s.once('error', () => {
        s.destroy();
        if (Date.now() > end) reject(new Error('等不到埠 ' + port + ' 啟動'));
        else setTimeout(tick, 300);
      });
    };
    tick();
  });
}

function runTests(itemDir, py) {
  let failed = false;
  const fe = path.join(itemDir, 'frontend');
  ensureNodeModules(fe);
  const v = path.join(fe, 'node_modules', '.bin', 'vitest');
  if (fs.existsSync(v)) {
    console.log('== 前端測試(vitest) ==');
    if (spawnSync(v, ['run'], { cwd: fe, stdio: ['ignore', 'inherit', 'inherit'] }).status !== 0) failed = true;
  }
  console.log('== 後端測試(pytest) ==');
  if (spawnSync(py, ['-m', 'pytest', 'tests'], { cwd: itemDir, stdio: ['ignore', 'inherit', 'inherit'] }).status !== 0) failed = true;
  return failed ? 1 : 0;
}

const children = [];
const stop = () => { for (const c of children) { try { c.kill(); } catch (e) { /* 已結束 */ } } };

function fatal(msg) {
  console.error('錯誤:' + msg);
  stop();
  process.exit(1);
}

async function main(argv) {
  const [mode, dirArg] = argv;
  if (!['dev', 'preview', 'test'].includes(mode) || !dirArg) { console.error(USAGE); return 2; }
  const itemDir = path.resolve(dirArg);
  const { name, version } = readManifest(itemDir);
  const port = Number(process.env.AIOP_PORT ?? 5170);
  const backendPort = Number(process.env.AIOP_BACKEND_PORT ?? 5172);
  const fe = path.join(itemDir, 'frontend');

  if (mode !== 'test') {
    const portErr = await checkPorts(mode, port, backendPort);
    if (portErr) { console.error('錯誤:' + portErr); return 1; }
  }
  const py = ensureVenv(itemDir);
  if (mode === 'test') return runTests(itemDir, py);
  const reminder = missingEnvReminder(itemDir);
  if (reminder) console.log(reminder);

  process.on('exit', stop);
  process.on('SIGINT', () => { stop(); process.exit(0); });
  process.on('SIGTERM', () => { stop(); process.exit(0); });

  ensureNodeModules(fe);
  let distDir;
  if (mode === 'preview') distDir = buildFrontend(fe, name, version);

  const dataDir = path.join(itemDir, '.aiop-data');
  fs.mkdirSync(dataDir, { recursive: true });
  const kv = new KvStore(path.join(dataDir, 'kv.json'));
  const gateway = createGateway({ item: name, upstream: `http://127.0.0.1:${backendPort}`, kv });
  const devBase = makeDevBase(name);
  const server = createPreviewServer({ item: name, version, mode, devBase, distDir, gateway });
  await new Promise((resolve, reject) => { server.once('error', reject); server.listen(port, '127.0.0.1', resolve); });

  const backend = startBackend({
    python: py, itemDir, name, port: backendPort,
    env: { AIP_CALLBACK_URL: `http://127.0.0.1:${port}/_aiop/callback` },
  });
  children.push(backend);
  backend.on('error', (e) => fatal('無法啟動後端(' + e.message + ')'));
  backend.on('exit', (code) => { console.error('後端已結束(代碼 ' + code + ')'); stop(); process.exit(1); });
  if (mode === 'dev') {
    const vite = startVite(fe, devBase, 5171, `http://localhost:${port}`);
    children.push(vite);
    vite.on('error', (e) => fatal('無法啟動 vite(' + e.message + ')'));
    vite.on('exit', (code) => { console.error('vite 已結束(代碼 ' + code + ')'); stop(); process.exit(1); });
    await waitPort(5171, 'localhost');
  }
  await waitHealthy(backendPort);
  console.log('\nAI 營運官本機預覽(' + mode + ' 模式)已啟動:http://localhost:' + port + '/');
  console.log('本機後端可連任何網址；上平台只能連 manifest network.allow 列的網域');
  console.log('按 Ctrl+C 結束。');
  return null; // 常駐
}

main(process.argv.slice(2)).then(
  (code) => { if (code !== null) process.exit(code); },
  (e) => { console.error('錯誤:' + e.message); stop(); process.exit(1); },
);
