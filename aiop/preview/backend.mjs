// 本機預覽的後端：建 .venv、裝套件、以 launcher.py 啟動 uvicorn。
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { checkEnvRules, checkRequirements } from './platform-rules.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const PY_MISSING = '需要 Python 3.13:請安裝後重試(macOS:brew install python@3.13)';

export function findPython(pathEnv = process.env.PATH) {
  for (const dir of String(pathEnv ?? '').split(path.delimiter)) {
    if (!dir) continue;
    const p = path.join(dir, 'python3.13');
    try {
      fs.accessSync(p, fs.constants.X_OK);
      if (fs.statSync(p).isFile()) return p;
    } catch (e) { /* 下一個 */ }
  }
  return null;
}

function pipFailure(stderr) {
  const lines = String(stderr).split('\n').map((s) => s.trim()).filter(Boolean);
  const m = /(?:No matching distribution found for|satisfies the requirement|Failed to build|Could not find a version.*?requirement)\s+([^\s,;]+)/.exec(stderr);
  const pkg = m ? m[1] : '(未能判斷,請看下方訊息)';
  return new Error(
    '安裝後端套件失敗:' + pkg + '。平台只接受有 wheel 的套件(--only-binary=:all:),請改用有 wheel 的版本。\n' +
      lines.slice(-6).join('\n'),
  );
}

// venv 的 python 還在不在：realpath 綁到 python3.13 版本目錄，brew 升級後舊目錄消失，
// bin/python 變懸空 symlink、或 pyvenv.cfg 的 home 指到不存在的資料夾（找不到標準函式庫）。
// 只檢查檔案，不執行 python（不可執行但存在的檔案照舊走原本的 spawn 錯誤路徑）。
function venvHealthy(venv) {
  if (!fs.existsSync(path.join(venv, 'bin', 'python'))) return false; // existsSync 跟隨 symlink，懸空＝false
  try {
    const cfg = fs.readFileSync(path.join(venv, 'pyvenv.cfg'), 'utf8');
    const m = /^home\s*=\s*(.+?)\s*$/m.exec(cfg);
    if (m && !fs.existsSync(m[1])) return false;
  } catch (e) { /* 沒有 pyvenv.cfg（非 venv 模組建的）就只看 python 在不在 */ }
  return true;
}

function createVenv(venv, pathEnv) {
  const sys313 = findPython(pathEnv);
  if (!sys313) throw new Error(PY_MISSING);
  // 用實際路徑建 venv：python3.13 是 symlink（uv 等）時，venv 的 home 指到 symlink 所在資料夾會找不到標準函式庫
  const r = spawnSync(fs.realpathSync(sys313), ['-m', 'venv', venv], { stdio: ['ignore', 'pipe', 'pipe'], encoding: 'utf8', timeout: 300000 });
  if (r.status !== 0) throw new Error('建立 .venv 失敗:\n' + (r.stderr || r.error || ''));
}

// 回傳 <itemDir>/.venv 內的 python 路徑。venv 不存在才建；venv 壞掉（python 不可執行）自動砍掉重建一次；requirements 內容變了才重裝。
export function ensureVenv(itemDir, { pathEnv = process.env.PATH, log = console.log } = {}) {
  const reqErr = fs.existsSync(path.join(itemDir, 'backend', 'requirements.txt'))
    ? checkRequirements(fs.readFileSync(path.join(itemDir, 'backend', 'requirements.txt'))) : null;
  if (reqErr) throw new Error(reqErr);
  const venv = path.join(itemDir, '.venv');
  const py = path.join(venv, 'bin', 'python');
  let present = false;
  try { fs.lstatSync(venv); present = true; } catch (e) { /* 不存在 */ }
  if (present && !venvHealthy(venv)) {
    log('偵測到 .venv 的 Python 已失效(可能是 Python 升級過),重建 .venv…');
    fs.rmSync(venv, { recursive: true, force: true });
    present = false;
  }
  if (!present) {
    createVenv(venv, pathEnv);
    if (!venvHealthy(venv)) throw new Error('重建 .venv 後 Python 仍無法執行:' + py + '。請刪除 .venv 資料夾並確認 python3.13 可正常使用。');
  }
  const lock = path.join(HERE, 'requirements.lock');
  const itemReq = path.join(itemDir, 'backend', 'requirements.txt');
  const h = crypto.createHash('sha256');
  h.update(fs.readFileSync(lock));
  if (fs.existsSync(itemReq)) h.update(fs.readFileSync(itemReq));
  const stamp = h.digest('hex');
  const stampFile = path.join(venv, '.aiop-installed');
  if (fs.existsSync(stampFile) && fs.readFileSync(stampFile, 'utf8') === stamp) return py;

  const files = [lock];
  if (fs.existsSync(itemReq)) files.push(itemReq);
  for (const f of files) {
    const r = spawnSync(py, ['-m', 'pip', 'install', '--only-binary=:all:', '--disable-pip-version-check', '-r', f], {
      stdio: ['ignore', 'pipe', 'pipe'], encoding: 'utf8', timeout: 600000,
    });
    if (r.status !== 0) throw pipFailure(r.stderr || String(r.error || ''));
  }
  fs.writeFileSync(stampFile, stamp);
  return py;
}

// env.local：KEY=VALUE 行；不印值、不覆蓋平台保留鍵
export function readEnvLocal(itemDir) {
  const out = {};
  let text;
  try { text = fs.readFileSync(path.join(itemDir, 'env.local'), 'utf8'); } catch (e) { return out; }
  for (const line of text.split(/\r?\n/)) {
    const m = /^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=(.*)$/.exec(line);
    if (!m) continue;
    let v = m[2].trim();
    if (v.length >= 2 && /^(["']).*\1$/.test(v)) v = v.slice(1, -1);
    out[m[1]] = v;
  }
  return out;
}

// env.example 列了、但 env.local 沒有或值為空的變數；回傳提醒文字（只含變數名，不含值），沒有則 null
export function missingEnvReminder(itemDir) {
  let text;
  try { text = fs.readFileSync(path.join(itemDir, 'env.example'), 'utf8'); } catch (e) { return null; }
  const local = readEnvLocal(itemDir);
  const missing = [];
  for (const line of text.split(/\r?\n/)) {
    const m = /^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=/.exec(line);
    if (m && !local[m[1]] && !missing.includes(m[1])) missing.push(m[1]);
  }
  if (!missing.length) return null;
  return '提醒：env.example 列了 ' + missing.join('、') + '，但 env.local 沒有填；用到它的功能在本機會失敗。';
}

// env.AIP_CALLBACK_URL 必給；子進程 env 只有 AIP_ITEM、AIP_CALLBACK_URL、PATH、env.local 的鍵
export function startBackend({ python, itemDir, name, port, env = {} }) {
  const local = readEnvLocal(itemDir);
  const envErr = checkEnvRules(local); // 與平台部署、docker 模式同一組規則；違規就不啟動
  if (envErr) throw new Error('env.local 不符平台規則:' + envErr);
  const childEnv = { ...local };
  childEnv.PATH = env.PATH ?? process.env.PATH ?? '';
  childEnv.AIP_ITEM = name;
  childEnv.AIP_CALLBACK_URL = env.AIP_CALLBACK_URL ?? '';
  return spawn(python, ['-I', path.join(HERE, 'launcher.py'), itemDir, name, String(port)], {
    cwd: itemDir, env: childEnv, stdio: ['ignore', 'inherit', 'inherit'],
  });
}
