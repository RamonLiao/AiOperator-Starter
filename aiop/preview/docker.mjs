// Docker 模式：後端放進與平台相同限制的容器，出站只能走 egress proxy（只通 manifest network.allow）。
//   容器 ──(--internal 網路，無對外路由)──> aiop-gw-<項目>（轉發用 sidecar）──> 宿主 egress proxy ──> 允許的網域／回呼
//   瀏覽器 ──> 預覽伺服器 ──> 127.0.0.1:<後端埠> ──> sidecar ──> 容器 :8080
// 不需要 Docker 的模式完全不載入這支裡的任何動作。
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { createEgressProxy } from './egress-proxy.mjs';
import { NAME_RE } from './manifest.mjs';
import { checkEnvRules, RESERVED_EXACT, RESERVED_PREFIX, treeFileBytes, PAGES_TOTAL_MAX } from './platform-rules.mjs';
import { copyInject } from './server.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const DOCKER_DIR = path.join(HERE, '..', 'docker');

export { RESERVED_EXACT, RESERVED_PREFIX };
const NET_RE = /^[a-z0-9][a-z0-9_.-]{0,100}$/;

function checkVendorEnv(env) {
  const err = checkEnvRules(env);
  if (err) throw new Error(err);
}

/** 廠商 env 的值走 docker CLI 的子進程環境（argv 只有名字，不會出現在 ps） */
export function dockerRunEnv(env = {}) {
  checkVendorEnv(env);
  return { ...env };
}

/** 項目容器的 `docker run` 參數；資源與權限限制同平台主機。 */
export function dockerRunArgs({ item, image, env = {}, network, callbackUrl, proxyUrl, hostPlatform = process.platform, imagePlatform }) {
  if (!NAME_RE.test(item ?? '')) throw new Error('項目代號不合法:' + item);
  if (!NET_RE.test(network ?? '')) throw new Error('網路名稱不合法:' + network);
  checkVendorEnv(env);
  const a = ['run', '-d', '--name', 'aiop-' + item, '--network', network];
  if (imagePlatform) a.push('--platform', imagePlatform);
  a.push('--memory', '256m', '--memory-swap', '256m', '--cpus', '0.5', '--pids-limit', '64',
    '--read-only', '--tmpfs', '/tmp:rw,noexec,nosuid,size=64m',
    '--cap-drop', 'ALL', '--security-opt', 'no-new-privileges',
    '--user', '10001:10001', '--restart', 'no',
    '--log-driver', 'local', '--log-opt', 'max-size=10m', '--log-opt', 'max-file=3',
    '--label', 'aiop=1', '--label', 'aiop.item=' + item);
  if (hostPlatform === 'linux') a.push('--add-host', 'host.docker.internal:host-gateway');
  for (const k of Object.keys(env).sort()) a.push('-e', k);
  a.push('-e', 'HTTP_PROXY=' + proxyUrl, '-e', 'HTTPS_PROXY=' + proxyUrl,
    '-e', 'AIP_CALLBACK_URL=' + callbackUrl, '-e', 'AIP_ITEM=' + item, '-e', 'MTSV_ITEM=' + item, image);
  return a;
}

// 轉發用 sidecar：把「宿主 127.0.0.1:<後端埠>」接進內部網路的項目容器，並把容器的 :3128 接到宿主 egress proxy。
const RELAY_PY = [
  'import asyncio,os',
  'async def pipe(r,w):',
  ' try:',
  '  while True:',
  '   d=await r.read(65536)',
  '   if not d: break',
  '   w.write(d); await w.drain()',
  ' except Exception: pass',
  ' finally:',
  '  try: w.close()',
  '  except Exception: pass',
  'def mk(h,p):',
  ' async def on(r,w):',
  '  try: ur,uw=await asyncio.open_connection(h,p)',
  '  except Exception:',
  '   w.close(); return',
  '  await asyncio.gather(pipe(r,uw),pipe(ur,w))',
  ' return on',
  'async def main():',
  " for rule in os.environ['RELAY_RULES'].split(','):",
  "  l,t=rule.split('='); h,p=t.rsplit(':',1)",
  "  await asyncio.start_server(mk(h,int(p)),'0.0.0.0',int(l))",
  ' await asyncio.Event().wait()',
  'asyncio.run(main())',
].join('\n');

export function relayRunArgs({ item, image, network, backendPort, proxyPort, hostPlatform = process.platform, imagePlatform }) {
  const a = ['run', '-d', '--rm', '--name', 'aiop-gw-' + item];
  if (imagePlatform) a.push('--platform', imagePlatform);
  a.push('--read-only', '--cap-drop', 'ALL', '--security-opt', 'no-new-privileges', '--user', '10001:10001',
    '--memory', '128m', '--pids-limit', '64', '--label', 'aiop=1', '--label', 'aiop.item=' + item,
    '-p', '127.0.0.1:' + backendPort + ':8080');
  if (hostPlatform === 'linux') a.push('--add-host', 'host.docker.internal:host-gateway');
  a.push('-e', 'RELAY_RULES=8080=aiop-' + item + ':8080,3128=host.docker.internal:' + proxyPort,
    '--entrypoint', 'python', image, '-I', '-c', RELAY_PY);
  return a;
}

function docker(args, { env, timeout = 60_000, input } = {}) {
  const r = spawnSync('docker', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout, env: { ...process.env, ...(env ?? {}) } });
  return { ok: r.status === 0, out: String(r.stdout ?? ''), err: String(r.stderr ?? r.error ?? ''), status: r.status };
}

export const DOCKER_MISSING = '需要 Docker:docker 模式把後端放進容器跑,請先安裝並啟動 Docker Desktop(或 Docker Engine)後重試。不想用 Docker 就改用 preview 模式。';

/** 回傳錯誤訊息或 null */
export function checkDocker() {
  const r = docker(['version', '--format', '{{.Server.Version}}'], { timeout: 15_000 });
  return r.ok ? null : DOCKER_MISSING;
}

const archSuffix = (p) => (p ? '-' + p.replace(/^linux\//, '') : '');

/** 基底映像 tag 帶 Dockerfile＋requirements.lock＋launcher.py 的內容 hash：這些改了就會重建，不沿用舊映像 */
export function baseImageTag({ dir = path.join(DOCKER_DIR, 'py'), imagePlatform } = {}) {
  const h = crypto.createHash('sha256');
  for (const f of ['Dockerfile', 'requirements.lock', 'launcher.py']) {
    h.update(f + '\0');
    h.update(fs.readFileSync(path.join(dir, f)));
    h.update('\0');
  }
  return 'aiop-py:3.13-' + h.digest('hex').slice(0, 12) + archSuffix(imagePlatform);
}

/** 前端建置映像 tag：帶 docker/node/Dockerfile 的內容 hash（改了就重建） */
export function nodeImageTag({ dir = path.join(DOCKER_DIR, 'node'), imagePlatform } = {}) {
  const h = crypto.createHash('sha256').update(fs.readFileSync(path.join(dir, 'Dockerfile'))).digest('hex');
  return 'aiop-node:22-' + h.slice(0, 12) + archSuffix(imagePlatform);
}

export const FRONTEND_BUILD_TIMEOUT_MS = 300_000; // 同平台每個建置步驟 300 秒

/**
 * 前端建置的 `docker run` 參數：旗標、掛載與指令照平台建置步驟。
 * 本機做不到「建置網路只通 registry」，所以不設 --network／HTTPS_PROXY，沿用 docker 預設網路。
 */
export function frontendBuildArgs({ name, version, image, inDir, workDir, outDir, assetsDir, imagePlatform }) {
  if (!NAME_RE.test(name ?? '')) throw new Error('項目代號不合法:' + name);
  const a = ['run', '--rm', '--name', 'aiop-build-' + name];
  if (imagePlatform) a.push('--platform', imagePlatform);
  a.push('--read-only', '--tmpfs', '/tmp:rw,noexec,nosuid,size=512m', '--cap-drop', 'ALL',
    '--security-opt', 'no-new-privileges', '--user', '10001:10001', '--restart', 'no',
    '--memory', '896m', '--memory-swap', '896m', '--cpus', '1', '--pids-limit', '256',
    '--log-driver', 'local', '--log-opt', 'max-size=10m', '--log-opt', 'max-file=3',
    '--label', 'aiop=1', '--label', 'aiop.item=' + name,
    '-e', 'HOME=/tmp',
    '-v', inDir + ':/in:ro', '-v', workDir + ':/w', '-v', outDir + ':/out', '-v', assetsDir + ':/mtsv:ro',
    '-e', 'MTSV_BASE=/vendor-pages/' + name + '/' + version + '/',
    '-e', 'npm_config_cache=/tmp/.npm', image,
    'sh', '-c',
    'cp -R /in/. /w && rm -rf /w/.aiop && cp -R /mtsv /w/.aiop && cd /w && ' +
    'npm ci --ignore-scripts --no-audit --no-fund && ' +
    'MTSV_OUT_DIR=/out ./node_modules/.bin/vite build --config .aiop/vite.config.mjs');
  return a;
}

function ensureNodeImage(tag, imagePlatform) {
  if (docker(['image', 'inspect', tag]).ok) return;
  console.log('建置前端建置映像 ' + tag + '(第一次要拉取 node 映像,需要一點時間)…');
  must(docker(['build', ...(imagePlatform ? ['--platform', imagePlatform] : []), '-t', tag, path.join(DOCKER_DIR, 'node')], { timeout: 900_000 }), '建置前端建置映像');
}

/**
 * docker 模式的前端建置：在 node:22 映像裡 npm ci＋vite build（同平台流程），產物放到 <frontendDir>/dist 後回傳該路徑。
 * 來源只取 frontend 原始檔（不含本機 node_modules／dist／.aiop——平台只收 zip 內的檔）。
 */
export function buildFrontendInDocker({ frontendDir, dataDir, name, version, imagePlatform }) {
  const tag = nodeImageTag({ imagePlatform });
  ensureNodeImage(tag, imagePlatform);
  for (const d of fs.readdirSync(dataDir)) if (d.startsWith('fe-build-')) fs.rmSync(path.join(dataDir, d), { recursive: true, force: true });
  const ctx = fs.mkdtempSync(path.join(dataDir, 'fe-build-'));
  try {
    const mk = (n, mode) => { const d = path.join(ctx, n); fs.mkdirSync(d, { recursive: true }); fs.chmodSync(d, mode); return d; };
    const inDir = mk('in', 0o755);
    const workDir = mk('work', 0o777);
    const outDir = mk('out', 0o777);
    fs.cpSync(frontendDir, inDir, { recursive: true, filter: (s) => !['node_modules', 'dist', '.aiop'].includes(path.basename(s)) });
    const assetsHolder = mk('assets', 0o755);
    const assetsDir = copyInject(assetsHolder); // 與平台一樣只取 inject/ 頂層一般檔
    console.log('在 Docker(node:22)裡建置前端(npm ci、vite build,上限 300 秒)…');
    const args = frontendBuildArgs({ name, version, image: tag, inDir, workDir, outDir, assetsDir, imagePlatform });
    const r = spawnSync('docker', args, { stdio: ['ignore', 'inherit', 'inherit'], timeout: FRONTEND_BUILD_TIMEOUT_MS });
    if (r.error?.code === 'ETIMEDOUT') {
      docker(['rm', '-f', 'aiop-build-' + name], { timeout: 30_000 });
      throw new Error('前端建置逾時(超過 300 秒),平台部署也會失敗');
    }
    if (r.status !== 0) throw new Error('前端建置失敗(容器內 npm ci／vite build),請看上方訊息');
    const bytes = treeFileBytes(outDir);
    if (bytes > PAGES_TOTAL_MAX) throw new Error('前端建置產物 dist 共 ' + bytes + ' 位元組,超過平台上限 ' + PAGES_TOTAL_MAX + '(20MB),平台部署會失敗。請縮小圖片／字型等資源');
    const dist = path.join(frontendDir, 'dist');
    fs.rmSync(dist, { recursive: true, force: true });
    fs.cpSync(outDir, dist, { recursive: true });
    return dist;
  } finally {
    fs.rmSync(ctx, { recursive: true, force: true });
  }
}

function must(r, what) {
  if (!r.ok) throw new Error(what + '失敗:\n' + r.err.trim().split('\n').slice(-8).join('\n'));
  return r;
}

function ensureBaseImage(tag, imagePlatform) {
  if (docker(['image', 'inspect', tag]).ok) return;
  console.log('建置基底映像 ' + tag + '(第一次要拉取映像與安裝套件,需要幾分鐘)…');
  must(docker(['build', ...(imagePlatform ? ['--platform', imagePlatform] : []), '-t', tag, path.join(DOCKER_DIR, 'py')], { timeout: 900_000 }), '建置基底映像');
}

function buildItemImage({ itemDir, name, baseTag, imagePlatform, dataDir }) {
  // 每次用新的暫存資料夾：同一路徑刪了重建，Docker Desktop／OrbStack 的檔案共享可能還指著舊 inode，bind mount 會看到空資料夾
  for (const d of fs.readdirSync(dataDir)) if (d.startsWith('docker-build-')) fs.rmSync(path.join(dataDir, d), { recursive: true, force: true });
  const ctx = fs.mkdtempSync(path.join(dataDir, 'docker-build-'));
  fs.mkdirSync(path.join(ctx, 'deps'), { recursive: true, mode: 0o777 });
  fs.chmodSync(path.join(ctx, 'deps'), 0o777); // 容器內的 uid 10001 要能寫
  fs.cpSync(path.join(itemDir, 'backend'), path.join(ctx, 'backend'), { recursive: true, filter: (s) => !s.includes('__pycache__') && !s.endsWith('.pyc') });
  const req = path.join(itemDir, 'backend', 'requirements.txt');
  if (fs.existsSync(req) && fs.readFileSync(req, 'utf8').split('\n').some((l) => l.trim() && !l.trim().startsWith('#'))) {
    const rd = path.join(ctx, 'req');
    fs.mkdirSync(rd, { recursive: true });
    fs.copyFileSync(req, path.join(rd, 'requirements.txt'));
    console.log('安裝後端套件到映像(只收有 wheel 的套件)…');
    must(docker(['run', '--rm', ...(imagePlatform ? ['--platform', imagePlatform] : []), '--user', '10001:10001', '--cap-drop', 'ALL',
      '--security-opt', 'no-new-privileges', '--read-only', '--tmpfs', '/tmp:rw,size=512m', '-e', 'HOME=/tmp', '-e', 'PIP_NO_CACHE_DIR=1',
      '-v', rd + ':/req:ro', '-v', path.join(ctx, 'deps') + ':/out', baseTag,
      'pip', 'install', '--only-binary=:all:', '--no-compile', '--target', '/out', '-r', '/req/requirements.txt'], { timeout: 600_000 }), '安裝後端套件');
  }
  fs.writeFileSync(path.join(ctx, 'Dockerfile'), 'FROM ' + baseTag + '\nCOPY deps /app/deps\nCOPY backend /app/backend\n');
  const tag = 'aiop-item-' + name + ':local' + archSuffix(imagePlatform);
  fs.rmSync(path.join(ctx, 'req'), { recursive: true, force: true }); // 不進映像
  must(docker(['build', '--network', 'none', '--pull=false', ...(imagePlatform ? ['--platform', imagePlatform] : []), '-t', tag, ctx], { timeout: 300_000 }), '建置項目映像');
  fs.rmSync(ctx, { recursive: true, force: true });
  return tag;
}

/**
 * 啟動 docker 模式的後端。回傳 { cleanup(), proxy }；cleanup 同步、可重複呼叫，只清自己建的 aiop- 容器與網路。
 * @param {{allow:string[], callbackIdleMs:number, previewPort:number, backendPort:number, imagePlatform?:string}} o
 */
export async function startDockerBackend({ itemDir, name, dataDir, allow, callbackIdleMs, previewPort, backendPort, env, imagePlatform, onExit = () => {} }) {
  const network = 'aiop-' + name;
  const names = ['aiop-' + name, 'aiop-gw-' + name];
  let proxy = null;
  let cleaned = false;
  const watchers = [];
  const cleanup = () => {
    if (cleaned) return;
    cleaned = true;
    for (const w of watchers) { try { w.kill(); } catch (e) { /* 已結束 */ } }
    for (const n of names) docker(['rm', '-f', n], { timeout: 30_000 });
    docker(['network', 'rm', network], { timeout: 30_000 });
    try { proxy?.close(); proxy?.closeAllConnections?.(); } catch (e) { /* 已關 */ }
  };
  try {
    const baseTag = baseImageTag({ imagePlatform });
    ensureBaseImage(baseTag, imagePlatform);
    const image = buildItemImage({ itemDir, name, baseTag, imagePlatform, dataDir });
    for (const n of names) docker(['rm', '-f', n]); // 上次沒收乾淨的殘留
    docker(['network', 'rm', network]);
    must(docker(['network', 'create', '--driver', 'bridge', '--internal', '--label', 'aiop=1', network]), '建立內部網路');

    // 宿主 egress proxy：非 Linux 綁 127.0.0.1（Docker Desktop 的 host.docker.internal 會接回宿主迴路）；Linux 只綁 docker bridge 閘道位址
    let bindHost = '127.0.0.1';
    if (process.platform === 'linux') {
      const g = docker(['network', 'inspect', 'bridge', '--format', '{{(index .IPAM.Config 0).Gateway}}']);
      if (g.ok && /^\d+\.\d+\.\d+\.\d+$/.test(g.out.trim())) bindHost = g.out.trim();
    }
    proxy = createEgressProxy({ allow, allowPrivate: false, callbackTarget: { host: '127.0.0.1', port: previewPort }, callbackIdleMs });
    await new Promise((resolve, reject) => { proxy.once('error', reject); proxy.listen(0, bindHost, resolve); });
    const proxyPort = proxy.address().port;

    must(docker(relayRunArgs({ item: name, image: baseTag, network, backendPort, proxyPort, imagePlatform })), '啟動轉發容器');
    must(docker(['network', 'connect', network, 'aiop-gw-' + name]), '連接轉發容器');
    const args = dockerRunArgs({
      item: name, image, env, network, imagePlatform,
      callbackUrl: 'http://host.docker.internal:' + proxyPort + '/internal/vendor', proxyUrl: 'http://aiop-gw-' + name + ':3128',
    });
    must(docker(args, { env: dockerRunEnv(env) }), '啟動項目容器');
    // 後端輸出串到終端；容器結束（含啟動期崩潰）要立刻回報，不等 /healthz 逾時。容器不加 --rm，崩潰後 logs 仍讀得到。
    const logs = spawn('docker', ['logs', '-f', 'aiop-' + name], { stdio: ['ignore', 'inherit', 'inherit'] });
    const wait = spawn('docker', ['wait', 'aiop-' + name], { stdio: ['ignore', 'pipe', 'ignore'] });
    watchers.push(logs, wait);
    let code = '';
    wait.stdout.on('data', (c) => { code += c; });
    wait.on('exit', () => {
      if (cleaned) return;
      setTimeout(() => { if (!cleaned) onExit(code.trim() || '?'); }, 300); // 讓 logs 把最後的輸出印完
    });
    return { cleanup, proxy, image };
  } catch (e) {
    cleanup();
    throw e;
  }
}
