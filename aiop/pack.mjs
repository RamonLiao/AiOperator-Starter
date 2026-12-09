// 打包上傳用 zip:node aiop/pack.mjs <項目資料夾> [輸出資料夾]
// zip 自寫(zlib.deflateRawSync + zlib.crc32,需 Node >= 22),UTF-8 檔名旗標(bit 11)。
// DOS 時間固定為 1980-01-01 00:00,同樣內容永遠產出同樣位元組。
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';
import { readManifest } from './preview/manifest.mjs';

const REQUIRED = [
  'manifest.yaml', 'SKILL.md', 'ops.yaml', 'schemas/request.json', 'schemas/response.json',
  'backend/router.py', 'backend/requirements.txt', 'frontend/Page.tsx', 'frontend/package.json',
  'frontend/package-lock.json', 'docs/使用者說明.md',
];
const EXCLUDED_DIRS = new Set(['node_modules', 'dist', '__pycache__']);
// 與平台建置同值（平台建置的 ZIP_MAX_RATIO；檢查式 file_size / compress_size > 100 → bad_zip）
const ZIP_MAX_RATIO = 100;
const DOS_TIME = 0;
const DOS_DATE = (0 << 9) | (1 << 5) | 1; // 1980-01-01

// 回傳 true 表示不進 zip(隱藏檔／資料夾含 .env*、.aiop、.venv、.git 等;env.local;*.zip)
function excluded(name, isDir) {
  if (name.startsWith('.')) return true;
  if (name.toLowerCase() === 'env.local') return true;
  if (isDir) return EXCLUDED_DIRS.has(name);
  return name.toLowerCase().endsWith('.zip');
}

function collect(root) {
  const files = [];
  const links = [];
  (function walk(rel) {
    const abs = path.join(root, rel);
    for (const ent of fs.readdirSync(abs, { withFileTypes: true })) {
      const isDir = ent.isDirectory();
      if (excluded(ent.name, isDir)) continue;
      const r = rel ? rel + '/' + ent.name : ent.name;
      if (ent.isSymbolicLink()) links.push(r);
      else if (isDir) walk(r);
      else if (ent.isFile()) files.push(r);
    }
  })('');
  files.sort();
  return { files, links };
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
  const { files, links } = collect(root);
  if (links.length) {
    throw new Error('項目內含符號連結(symlink),不能打包,請改成實際檔案:\n  ' + links.join('\n  '));
  }
  const secrets = files.filter((f) => /\.(pem|key)$/i.test(f));
  if (secrets.length) {
    throw new Error('項目內含金鑰類檔案(.pem／.key),不能打包,請移除後再試:\n  ' + secrets.join('\n  '));
  }
  const set = new Set(files);
  const missing = REQUIRED.filter((f) => !set.has(f));
  if (!files.some((f) => f.startsWith('tests/'))) missing.push('tests/(至少一個檔案)');
  if (missing.length) throw new Error('缺少必填檔案,未產出 zip:\n  ' + missing.join('\n  '));

  const zip = buildZip(files.map((f) => ({ name: f, data: fs.readFileSync(path.join(root, f)) })));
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
