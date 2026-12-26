#!/usr/bin/env node
// 用法：node aiop/preview/cli.mjs <dev|preview|docker|test> <項目資料夾>
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { readManifest, readOps, readNetwork, validateManifest, effectiveAllow, readManifestFields, checkManifestFields, checkOpsLikeUpload, readPlatformTools } from './manifest.mjs';
import { loadCatalog } from './tools-demo.mjs';
import { checkEnvRules, checkItemRequirements, treeFileBytes, PAGES_TOTAL_MAX } from './platform-rules.mjs';
import { ensureVenv, startBackend, missingEnvReminder, readEnvLocal } from './backend.mjs';
import { checkDocker, startDockerBackend, buildFrontendInDocker } from './docker.mjs';
import { createPreviewServer, ensureNodeModules, buildFrontend, startVite, makeDevBase } from './server.mjs';
import { createGateway, pathRegex } from './gateway.mjs';
import { KvStore } from './kv-store.mjs';
import { FileStore, FileStoreCorrupt } from './file-store.mjs';
import { readLocalConfig } from './local-config.mjs';
import { loadCapabilities } from '../capabilities.mjs';
import { createLedger } from './ledger.mjs';
import { readCapEnv } from './cap-env.mjs';
import { createProviders, capModes } from './providers/index.mjs';

const USAGE = '用法:node aiop/preview/cli.mjs <dev|preview|docker|test> <項目資料夾>';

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
const cleanups = []; // docker 模式的容器／網路清理（同步）
const stop = () => {
  for (const c of children) { try { c.kill(); } catch (e) { /* 已結束 */ } }
  for (const f of cleanups) { try { f(); } catch (e) { /* 盡力而為 */ } }
};

function fatal(msg) {
  console.error('錯誤:' + msg);
  stop();
  process.exit(1);
}

async function main(argv) {
  const [mode, dirArg] = argv;
  if (!['dev', 'preview', 'docker', 'test'].includes(mode) || !dirArg) { console.error(USAGE); return 2; }
  const itemDir = path.resolve(dirArg);
  const { name, version } = readManifest(itemDir);
  const local = readLocalConfig(itemDir); // 壞檔丟中文錯誤，在啟動任何東西之前中止
  const caps = loadCapabilities();
  // ops.yaml、manifest.yaml 的 network 照平台上架規則驗證；不過就印中文（含 field）並退出，不啟動任何東西。
  // 有 ops.yaml 就原樣驗（缺 prefix／endpoints 照樣擋，不補預設）；完全沒有 ops.yaml 才當沒宣告端點。
  const fields = readManifestFields(itemDir);
  const fieldsOk = checkManifestFields(fields, caps);
  if (!fieldsOk.ok) {
    console.error('錯誤:manifest.yaml 不符平台上架規則(' + fieldsOk.field + '):' + fieldsOk.message);
    return 1;
  }
  const platformTools = readPlatformTools(itemDir, loadCatalog());
  if (!platformTools.ok) {
    console.error('錯誤:manifest.yaml 不符平台上架規則(' + platformTools.field + '):' + platformTools.message);
    return 1;
  }
  const rawOps = readOps(itemDir);
  const upload = rawOps === null ? { ok: true, ops: null } : checkOpsLikeUpload(rawOps);
  if (!upload.ok) {
    console.error('錯誤:ops.yaml 不符平台上架規則(' + upload.field + '):' + upload.message);
    return 1;
  }
  const ops = upload.ops;
  const network = readNetwork(itemDir);
  const checked = validateManifest({
    name, version, ...(network === undefined ? {} : { network }),
    ops: ops ?? { prefix: '/v1/vendor/' + name, endpoints: [] },
  }, caps);
  if (!checked.ok) {
    const src = checked.field.startsWith('network') ? 'manifest.yaml' : 'ops.yaml';
    console.error('錯誤:' + src + ' 不符平台上架規則(' + checked.field + '):' + checked.message);
    return 1;
  }
  // 平台上架一定要有 ops.yaml（沒有就整個項目不收）；沒登記的路由平台一律回 404，本機照辦
  if (ops === null && mode !== 'test') console.log('警告:項目資料夾沒有 ops.yaml。平台上架一定要有它,沒有的話整個項目不會被收;沒登記的 API 平台一律回 404,所以本機預覽現在所有 /v1/vendor 請求都會回 404。請先寫 ops.yaml 登記你的 API。');
  for (const e of checked.endpoints) {
    if (mode !== 'test' && pathRegex(e.path) === null) console.log('警告:ops.yaml 的 ' + e.method + ' ' + e.path + ' 用了平台不認得的路徑型別或重複的參數名稱(型別只有 str、path、int、float、uuid);平台會略過這條,請求一律 404,本機同。');
  }
  // 平台把 endpoints 的 path 接在 /v1/vendor/<name> 之後；閘道比對的是完整路徑
  const endpoints = checked.endpoints.map((e) => ({ ...e, path: '/v1/vendor/' + name + e.path }));
  // env.local、requirements.txt 照平台部署的規則：違規就在啟動任何東西之前停下（平台部署會直接失敗）
  // test 模式不讀 env.local、平台也不跑測試，所以不用 env.local 的規則擋它
  const envErr = mode === 'test' ? null : checkEnvRules(readEnvLocal(itemDir));
  if (envErr) { console.error('錯誤:env.local 不符平台規則(平台部署會失敗):' + envErr); return 1; }
  const reqErr = checkItemRequirements(itemDir);
  if (reqErr) { console.error('錯誤:' + reqErr); return 1; }
  const dataDir = path.join(itemDir, '.aiop-data');
  let ledger = null;
  let files = null;
  if (mode !== 'test') { // 帳本檔、檔案索引壞了也要在啟動任何東西之前中止（檔案索引壞了不會自動清空，見 FileStoreCorrupt 的訊息）
    fs.mkdirSync(dataDir, { recursive: true });
    ledger = createLedger({ file: path.join(dataDir, 'ledger.json'), caps, balanceUsd: local.balanceUsd });
    try { files = new FileStore(path.join(dataDir, 'files')); } catch (e) {
      if (e instanceof FileStoreCorrupt) { console.error('錯誤:' + e.message); return 1; }
      throw e;
    }
  }
  const port = Number(process.env.AIOP_PORT ?? 5170);
  const backendPort = Number(process.env.AIOP_BACKEND_PORT ?? 5172);
  const fe = path.join(itemDir, 'frontend');

  if (mode !== 'test') {
    const portErr = await checkPorts(mode, port, backendPort);
    if (portErr) { console.error('錯誤:' + portErr); return 1; }
  }
  // docker 模式後端在容器裡跑，不需要本機 python／.venv；其他模式完全不碰 docker
  if (mode === 'docker') {
    const dErr = checkDocker();
    if (dErr) { console.error('錯誤:' + dErr); return 1; }
  }
  const py = mode === 'docker' ? null : ensureVenv(itemDir);
  if (mode === 'test') return runTests(itemDir, py);
  const reminder = missingEnvReminder(itemDir);
  if (reminder) console.log(reminder);

  process.on('exit', stop);
  process.on('SIGINT', () => { stop(); process.exit(0); });
  process.on('SIGTERM', () => { stop(); process.exit(0); });

  const imagePlatform = process.env.AIOP_DOCKER_PLATFORM || undefined; // 例：linux/amd64（驗 x86 用）
  if (mode === 'docker' && imagePlatform && !/^linux\/(amd64|arm64)$/.test(imagePlatform)) fatal('AIOP_DOCKER_PLATFORM 只能是 linux/amd64 或 linux/arm64');
  if (mode !== 'docker') ensureNodeModules(fe); // docker 模式的 npm ci 在建置容器裡做
  let distDir;
  if (mode === 'preview' || mode === 'docker') {
    try {
      distDir = mode === 'docker' ? buildFrontendInDocker({ frontendDir: fe, dataDir, name, version, imagePlatform }) : buildFrontend(fe, name, version);
    } catch (e) { fatal(e.message); }
    const bytes = treeFileBytes(distDir);
    if (bytes > PAGES_TOTAL_MAX) fatal('前端建置產物 dist 共 ' + bytes + ' 位元組,超過平台上限 ' + PAGES_TOTAL_MAX + '(20MB),平台部署會失敗。請縮小圖片／字型等資源');
  }

  const kv = new KvStore(path.join(dataDir, 'kv.json'));
  const capEnv = readCapEnv(itemDir); // cap.local.env：只給平台能力 provider，不進後端子進程
  const providers = createProviders({ caps, env: capEnv, config: local, log: (m) => console.log('[cap] ' + m) });
  const gateway = createGateway({
    item: name, upstream: `http://127.0.0.1:${backendPort}`, kv, files, ledger, caps, providers, endpoints,
    mid: local.mid, staffid: local.staffid, companyAdmin: local.companyAdmin, testMid: local.testMid,
    platformTools: platformTools.items, version,
    log: (m) => console.log('[點數] ' + m),
    googleToken: local.conn?.google, googleScopes: ops?.google_scopes ?? [], notice: (m) => console.log('提示:' + m),
  });
  const devBase = makeDevBase(name);
  const server = createPreviewServer({ item: name, version, mode: mode === 'docker' ? 'preview' : mode, devBase, distDir, gateway, displayName: fields.display_name });
  await new Promise((resolve, reject) => { server.once('error', reject); server.listen(port, '127.0.0.1', resolve); });

  if (mode === 'docker') {
    // 出站規則與平台相同：manifest network.allow（已驗證、完全相符）＋Google 類 conn 自動放行的 Google 主機；回呼走 AIP_CALLBACK_URL
    const allow = effectiveAllow(checked.allow, checked.endpoints, caps);
    let cleanupDocker = null;
    cleanups.push(() => cleanupDocker?.());
    try {
      const started = await startDockerBackend({
        itemDir, name, dataDir, allow, callbackIdleMs: caps.limits.callback_idle_sec * 1000,
        previewPort: port, backendPort, env: readEnvLocal(itemDir), imagePlatform,
        onExit: (code) => fatal('項目容器已結束(代碼 ' + code + '),後端輸出見上方'),
      });
      cleanupDocker = started.cleanup;
    } catch (e) { fatal(e.message); }
    console.log('後端在 Docker 容器裡跑(' + (imagePlatform ?? '本機架構') + '),對外只通 manifest network.allow(Google 類 conn 另加平台自動放行的 Google 主機):' + (allow.length ? allow.join('、') : '(沒有宣告,所有對外連線都會被擋)'));
  } else {
    const backend = startBackend({
      python: py, itemDir, name, port: backendPort,
      env: { AIP_CALLBACK_URL: `http://127.0.0.1:${port}/_aiop/callback` },
    });
    children.push(backend);
    backend.on('error', (e) => fatal('無法啟動後端(' + e.message + ')'));
    backend.on('exit', (code) => { console.error('後端已結束(代碼 ' + code + ')'); stop(); process.exit(1); });
  }
  if (mode === 'dev') {
    const vite = startVite(fe, devBase, 5171, `http://localhost:${port}`);
    children.push(vite);
    vite.on('error', (e) => fatal('無法啟動 vite(' + e.message + ')'));
    vite.on('exit', (code) => { console.error('vite 已結束(代碼 ' + code + ')'); stop(); process.exit(1); });
    await waitPort(5171, 'localhost');
  }
  await waitHealthy(backendPort);
  console.log('\nAI 營運官本機預覽(' + mode + ' 模式)已啟動:http://localhost:' + port + '/');
  const MODE = { real: '真金鑰', mock: '假資料', off: '未設金鑰(回 503)', live: '真抓(守衛同平台)' };
  const modes = capModes(capEnv);
  console.log('平台能力(/v1/capabilities/*;舊路徑 /cap/* 照常可用):' + Object.entries(modes).map(([k, v]) => k + '＝' + MODE[v]).join('、'));
  if (modes.llm === 'off') console.log('  要用 llm:把 OPENAI_API_KEY 填進 cap.local.env(ocr 也會改用真辨識)');
  if (platformTools.items.length) console.log('平台工具(本機是示範資料):' + platformTools.items.join('、') + ';讀通訊錄、存通訊錄、讀名片照片可用,其餘回 demo_only');
  if (mode !== 'docker') console.log('本機後端可連任何網址；上平台只能連 manifest network.allow 列的網域(要驗證限制請用 docker 模式)');
  console.log('按 Ctrl+C 結束。');
  return null; // 常駐
}

main(process.argv.slice(2)).then(
  (code) => { if (code !== null) process.exit(code); },
  (e) => { console.error('錯誤:' + e.message); stop(); process.exit(1); },
);
