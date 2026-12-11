// 用法:node aiop/new.mjs <項目代號>
// 從 daily_note/ 複製出 <代號>/,並把 daily_note 換成新代號、version 重設為 0.1.0。
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { NAME_RE } from './preview/manifest.mjs';

const TEMPLATE = 'daily_note';
const LOCAL_ONLY = new Set(['env.local', 'cap.local.env', 'aiop.local.json']);
const SKIP_DIRS = new Set(['node_modules', 'dist', '__pycache__']);
// 精確比對整個詞:前後不得緊鄰英數或底線(daily_notes、my_daily_note 不動)
const WORD_RE = /(?<![A-Za-z0-9_])daily_note(?![A-Za-z0-9_])/g;

function skip(name) {
  if (name.startsWith('.')) return true; // .venv .aiop .aiop-data .pytest_cache .DS_Store .env* 等
  if (LOCAL_ONLY.has(name.toLowerCase())) return true; // 使用者本機才有的檔（金鑰、本機設定），不帶進新項目
  return SKIP_DIRS.has(name) || name.toLowerCase().endsWith('.zip');
}

function copyTree(src, dest, code, rel = '') {
  fs.mkdirSync(dest, { recursive: true });
  for (const ent of fs.readdirSync(src, { withFileTypes: true })) {
    if (skip(ent.name)) continue;
    const s = path.join(src, ent.name);
    const d = path.join(dest, ent.name);
    const r = rel ? rel + '/' + ent.name : ent.name;
    if (ent.isDirectory()) copyTree(s, d, code, r);
    else if (ent.isFile()) {
      const buf = fs.readFileSync(s);
      if (buf.includes(0)) { fs.writeFileSync(d, buf); continue; } // 二進位檔不改內容
      const orig = buf.toString('utf8');
      let text = orig.replace(WORD_RE, code);
      if (r === 'manifest.yaml') text = text.replace(/^version:[ \t]*.*$/m, 'version: 0.1.0');
      fs.writeFileSync(d, text === orig ? buf : text); // 沒改動就原樣寫(非 UTF-8 檔不被轉碼)
    }
  }
}

// 回傳新資料夾路徑;任何前置檢查失敗都丟中文錯誤,且不產生東西
export function createItem(code, baseDir = process.cwd()) {
  if (!code) throw new Error('用法:npm run new -- <項目代號>(例:npm run new -- my_first_tool)');
  if (!NAME_RE.test(code)) {
    throw new Error('項目代號「' + code + '」不合規則:須為小寫英文開頭,只能含小寫英文、數字、底線,長度 3 到 64(例:my_first_tool)');
  }
  const src = path.join(baseDir, TEMPLATE);
  if (!fs.existsSync(src) || !fs.statSync(src).isDirectory()) {
    throw new Error('找不到範例資料夾 ' + src + '(new 會以 ' + TEMPLATE + '/ 為模板,請在新手包根目錄執行)');
  }
  const dest = path.join(baseDir, code);
  if (fs.existsSync(dest)) throw new Error('「' + code + '」已存在:' + dest + '。請換一個代號,或先移走該資料夾');
  // 先複製到暫存夾再改名:中途失敗不留半成品
  const tmp = path.join(baseDir, '.new-' + code + '-' + process.pid);
  try {
    copyTree(src, tmp, code);
    fs.renameSync(tmp, dest);
  } catch (e) {
    fs.rmSync(tmp, { recursive: true, force: true });
    throw e;
  }
  return dest;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  try {
    const code = process.argv[2];
    const dest = createItem(code);
    console.log('已建立 ' + dest);
    console.log('下一步:npm run preview -- ' + code);
  } catch (e) {
    console.error('錯誤:' + e.message);
    process.exit(1);
  }
}
