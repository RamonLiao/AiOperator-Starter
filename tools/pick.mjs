// 用法：npm run pick -- <項目代號> --with a,b,c　　（npm run pick -- --list 列出可挑的能力）
// 從 platform_demo/ 複製出 <代號>/，只留下挑選的能力：共用檔由 tools/features/*.mjs 重新產生，
// 未選能力的專屬檔、沒人需要的 backend/<needs>.py 都移除。不需要 git。
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { NAME_RE } from '../aiop/preview/manifest.mjs';
import { NEEDS, loadFeatures, renderShared, featureFiles } from './lib.mjs';

const DEMO = 'platform_demo';
const DISPLAY_NAME = '平台能力示範';
const LOCAL_ONLY = new Set(['env.local', 'cap.local.env', 'aiop.local.json']);
const SKIP_DIRS = new Set(['node_modules', 'dist', '__pycache__']);
// 整詞比對（規則同 aiop/new.mjs）：前後不得緊鄰英數或底線
const WORD_RE = /(?<![A-Za-z0-9_])platform_demo(?![A-Za-z0-9_])/g;
const PKG_NAME = 'platform-demo-frontend';
// 共用模組在前端也有對應的檔案（相對 platform_demo/）：沒人需要時一併移除，免得留下沒人用的檔案與文案
export const NEED_FRONTEND_FILES = {
  google_api: ['frontend/lib/google.tsx', 'frontend/lib/google.test.tsx'],
  // 「結果不確定」的共用處理（與 Google 無關）；Google 能力與 LINE 都會用
  uncertain_write: ['frontend/lib/uncertain.ts', 'frontend/lib/uncertain.test.ts'],
};
// 某個共用模組需要另一個：lib/google.tsx 的寫入動作用到 lib/uncertain.ts
export const NEED_DEPS = { google_api: ['uncertain_write'] };

function skip(name) {
  if (name.startsWith('.')) return true; // .venv .aiop-data .pytest_cache .DS_Store 等
  if (LOCAL_ONLY.has(name.toLowerCase())) return true; // 本機才有的檔（金鑰、本機設定）
  return SKIP_DIRS.has(name) || name.toLowerCase().endsWith('.zip');
}

// 不跟隨 symlink：連結本身（檔或資料夾）一律略過，避免把工作區外的東西帶進去
function copyTree(src, dest, code, rel = '') {
  fs.mkdirSync(dest, { recursive: true });
  const pkgNew = code.replace(/_/g, '-') + '-frontend';
  for (const ent of fs.readdirSync(src, { withFileTypes: true })) {
    if (skip(ent.name) || ent.isSymbolicLink()) continue;
    const s = path.join(src, ent.name);
    const d = path.join(dest, ent.name);
    const r = rel ? rel + '/' + ent.name : ent.name;
    if (ent.isDirectory()) copyTree(s, d, code, r);
    else if (ent.isFile()) {
      const buf = fs.readFileSync(s);
      if (buf.includes(0)) { fs.writeFileSync(d, buf); continue; } // 二進位檔不改內容
      const orig = buf.toString('utf8');
      let text = orig.replace(WORD_RE, code);
      if (r === 'frontend/package.json' || r === 'frontend/package-lock.json') text = text.split(PKG_NAME).join(pkgNew);
      fs.writeFileSync(d, text === orig ? buf : text);
    }
  }
}

// 把 dir（platform_demo 的複本）裡沒被選的能力專屬檔、沒人需要的共用模組檔移除
export function pruneUnchosen(dir, features, ids) {
  const chosen = features.filter((f) => ids.includes(f.id));
  for (const f of features.filter((x) => !ids.includes(x.id))) {
    for (const rel of featureFiles(f.id)) fs.rmSync(path.join(dir, rel), { recursive: true, force: true });
  }
  const needed = new Set(chosen.flatMap((f) => f.needs));
  for (const n of [...needed]) for (const d of NEED_DEPS[n] ?? []) needed.add(d);
  for (const n of NEEDS) {
    if (needed.has(n)) continue;
    fs.rmSync(path.join(dir, 'backend', n + '.py'), { force: true });
    fs.rmSync(path.join(dir, 'tests', 'test_' + n + '.py'), { force: true }); // 共用模組自己的測試，模組沒了測試要一起走
    for (const rel of NEED_FRONTEND_FILES[n] ?? []) fs.rmSync(path.join(dir, rel), { force: true });
  }
}

// 回傳新資料夾路徑；前置檢查失敗丟中文錯誤，且不產生東西。root = 含 tools/ 與 platform_demo/ 的資料夾
export async function pickItem(root, code, ids) {
  if (!code) throw new Error('用法：npm run pick -- <項目代號> --with <能力,能力>（例：npm run pick -- my_item --with states；npm run pick -- --list 看有哪些能力）');
  if (!NAME_RE.test(code)) {
    throw new Error('項目代號「' + code + '」不合規則：須為小寫英文開頭，只能含小寫英文、數字、底線，長度 3 到 64（例：my_item）');
  }
  if (code === DEMO) throw new Error('項目代號不能是 ' + DEMO + '（那是示範項目本身）。請換一個代號，例如 my_item');
  const src = path.join(root, DEMO);
  if (!fs.existsSync(src) || !fs.statSync(src).isDirectory()) {
    throw new Error('找不到示範資料夾 ' + src + '。請在工作區根目錄執行 npm run pick');
  }
  const dest = path.join(root, code);
  if (fs.lstatSync(dest, { throwIfNoEntry: false })) throw new Error('「' + code + '」已存在：' + dest + '。請換一個代號，或先移走該資料夾');
  const features = await loadFeatures(root);
  const avail = features.map((f) => f.id);
  if (!Array.isArray(ids) || ids.length === 0) {
    throw new Error('請用 --with 指定要保留的能力，例如 --with states。可用能力：' + avail.join('、'));
  }
  const unknown = ids.filter((i) => !avail.includes(i));
  if (unknown.length) throw new Error('沒有這些能力：' + unknown.join('、') + '。可用能力：' + avail.join('、'));
  const chosen = features.filter((f) => ids.includes(f.id));

  // 先複製到暫存夾再改名：中途失敗不留半成品
  const tmp = path.join(root, '.pick-' + code + '-' + process.pid);
  try {
    copyTree(src, tmp, code);
    pruneUnchosen(tmp, features, ids);
    const out = renderShared(chosen, { code, version: '0.1.0', display_name: DISPLAY_NAME });
    for (const [rel, text] of Object.entries(out)) {
      const file = path.join(tmp, rel);
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, text.replace(WORD_RE, code)); // 描述檔文字（SKILL.md 等）裡寫死的 platform_demo 也要換，與複製過來的程式一致
    }
    // npm run pack 在 version 不是 1.0.0 時要求 CHANGELOG.md；新項目從 0.1.0 起算
    fs.writeFileSync(path.join(tmp, 'CHANGELOG.md'), '# 版本說明（CHANGELOG）\n\n新→舊。\n\n## 0.1.0\n\n- 從平台能力示範挑選能力建立：' + chosen.map((f) => f.label).join('、') + '。\n');
    fs.renameSync(tmp, dest);
  } catch (e) {
    fs.rmSync(tmp, { recursive: true, force: true });
    throw e;
  }
  return dest;
}

function parseArgs(argv) {
  const a = { code: undefined, with: undefined, list: false };
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--list') a.list = true;
    else if (argv[i] === '--with') a.with = argv[++i] ?? '';
    else if (argv[i].startsWith('--with=')) a.with = argv[i].slice(7);
    else if (argv[i].startsWith('--')) throw new Error('不認得的參數 ' + argv[i] + '。用法：npm run pick -- <項目代號> --with a,b');
    else if (a.code === undefined) a.code = argv[i];
    else throw new Error('多給了參數「' + argv[i] + '」。能力請用逗號分隔：--with a,b');
  }
  return a;
}

async function main(argv) {
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  const a = parseArgs(argv);
  if (a.list) {
    for (const f of await loadFeatures(root)) console.log(f.id.padEnd(10) + f.tab + '／' + f.label);
    // 寫到 stderr：標準輸出只放能力清單（一行一個代號）
    console.error('平台工具（讀通訊錄、存名片、寄跟進信…）不在這裡挑：從 chat_tools 複製，見 README.md〈平台工具〉。');
    return;
  }
  const ids = a.with === undefined ? [] : [...new Set(a.with.split(',').map((s) => s.trim()).filter(Boolean))];
  const dest = await pickItem(root, a.code, ids);
  console.log('已建立 ' + dest);
  console.log('下一步：npm run preview -- ' + a.code);
  console.log('請改 ' + a.code + '/manifest.yaml 的 display_name、vendor、contact（目前是示範值）。');
  console.log('docs/screenshots/ 裡是示範項目的截圖，上架前要換成你自己項目的畫面。');
}

if (process.argv[1] && fs.realpathSync(fileURLToPath(import.meta.url)) === fs.realpathSync(process.argv[1])) {
  main(process.argv.slice(2)).catch((e) => { console.error('錯誤：' + e.message); process.exit(1); });
}
