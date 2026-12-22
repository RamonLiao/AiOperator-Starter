// 打包前提醒（只警告不擋）：項目的名稱、簡介、聯絡方式、截圖等還是示範項目的內容。
// 拿上一層資料夾裡的 platform_demo、daily_note 來比；找不到、讀不到、是符號連結都當作沒得比，不丟例外。
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { readManifestFields } from './preview/manifest.mjs';

const DEMOS = ['platform_demo', 'daily_note'];
const LABELS = [['display_name', '名稱'], ['short_desc', '簡介'], ['pain', '痛點'], ['vendor', '廠商'], ['contact', '聯絡方式']];
const SHOT_MAX_BYTES = 20 * 1024 * 1024;

const lst = (p) => { try { return fs.lstatSync(p); } catch { return null; } };
const isLink = (p) => { const s = lst(p); return s !== null && s.isSymbolicLink(); };
const text = (v) => (typeof v === 'string' && v.trim() !== '' ? v.trim() : null);

// 截圖檔名 → 內容雜湊；符號連結、非一般檔案、空檔、過大的略過。null 表示該層是符號連結（整個不比）
function shotHashes(dir) {
  const shots = path.join(dir, 'docs', 'screenshots');
  if (isLink(dir) || isLink(path.join(dir, 'docs')) || isLink(shots)) return null;
  const out = new Map();
  let names;
  try { names = fs.readdirSync(shots); } catch { return out; }
  for (const n of names.sort()) {
    const p = path.join(shots, n);
    const s = lst(p);
    if (!s) continue;
    if (s.isSymbolicLink()) { out.symlink = true; continue; }
    if (!s.isFile() || s.size === 0 || s.size > SHOT_MAX_BYTES) continue;
    try { out.set(n, crypto.createHash('sha256').update(fs.readFileSync(p)).digest('hex')); } catch { /* 讀不到就不比 */ }
  }
  return out;
}

/** @param {string} root 項目資料夾 @returns {string[]} 中文警告（0–2 條以上，不含 `警告:` 前綴） */
export function sampleResidueWarnings(root) {
  try {
    root = path.resolve(root);
    if (DEMOS.includes(path.basename(root))) return []; // 自己就是示範，不跟自己比
    const parent = path.dirname(root);
    let mine = {};
    try { mine = readManifestFields(root); } catch { /* 自己的 manifest 有錯由 pack 報，這裡不比欄位 */ }
    const mineShots = shotHashes(root);
    const out = [];
    const claimed = new Set();
    const shotHits = new Set();
    for (const demo of DEMOS) {
      const dir = path.join(parent, demo);
      const mf = path.join(dir, 'manifest.yaml');
      if (!lst(dir) || isLink(dir) || isLink(mf)) continue;
      const demoShots = shotHashes(dir);
      if (demoShots === null || demoShots.symlink) continue; // 任一層是符號連結 → 這個示範不比
      let theirs = {};
      try { theirs = readManifestFields(dir); } catch { theirs = {}; }
      const hit = [];
      for (const [key, label] of LABELS) {
        if (claimed.has(key)) continue;
        const a = text(mine[key]);
        if (a !== null && a === text(theirs[key])) { hit.push(label); claimed.add(key); }
      }
      if (hit.length) out.push(hit.join('、') + ' 還是示範項目 ' + demo + ' 的內容，上架前請改成自己的（manifest.yaml）');
      if (mineShots) {
        const set = new Set(demoShots.values());
        for (const [n, h] of mineShots) if (set.has(h)) shotHits.add(n);
      }
    }
    if (shotHits.size) out.push('docs/screenshots/ 裡的 ' + [...shotHits].sort().join('、') + ' 還是示範項目的畫面，上架前請換成自己的');
    return out;
  } catch { return []; }
}
