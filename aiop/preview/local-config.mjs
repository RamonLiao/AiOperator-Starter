// 讀 <項目目錄>/aiop.local.json（可不存在）：本機預覽的身分與點數設定。
import fs from 'node:fs';
import path from 'node:path';

export const FILE_NAME = 'aiop.local.json';

const DEFAULTS = Object.freeze({
  mid: '1', staffid: '1', companyAdmin: false, balanceUsd: 10, testMid: false, allowPrivateFetch: false,
});

const bad = (name, want) => new Error(FILE_NAME + ' 的 ' + name + ' 必須是' + want);

// mid／staffid 收字串或非負整數，一律轉字串（標頭值）
function idOf(name, v) {
  if (typeof v === 'number' && Number.isSafeInteger(v) && v >= 0) return String(v);
  if (typeof v === 'string' && /^[0-9]{1,18}$/.test(v)) return v;
  throw bad(name, '數字（例：1）');
}

// conn：目前只收 google（access token，開發者自己貼）。錯誤訊息只講欄位名稱，不回顯任何值（含 token 與未知鍵的值）
const GOOGLE_TOKEN_RE = /^[\x21-\x7e]{1,4096}$/; // 可見 ASCII：無空白、CR、LF；長度上限同標頭注入防線
function connOf(v) {
  if (v === null || typeof v !== 'object' || Array.isArray(v)) throw bad('conn', 'JSON 物件（例：{"google": "<token>"}）');
  const unknown = Object.keys(v).filter((k) => k !== 'google');
  if (unknown.length) throw new Error(FILE_NAME + ' 的 conn 有不認得的鍵：' + unknown.map((k) => JSON.stringify(k.slice(0, 40))).join('、') + '（目前只收 google）');
  if (v.google === undefined) return {};
  if (typeof v.google !== 'string' || !GOOGLE_TOKEN_RE.test(v.google)) {
    throw bad('conn.google', '1 到 4096 個可見 ASCII 字元的字串（不可有空白或換行）');
  }
  return { google: v.google };
}

export function readLocalConfig(itemDir) {
  const f = path.join(itemDir, FILE_NAME);
  if (!fs.existsSync(f)) return { ...DEFAULTS };
  let cfg;
  try { cfg = JSON.parse(fs.readFileSync(f, 'utf8')); } catch (e) { throw new Error(FILE_NAME + ' 不是合法的 JSON'); }
  if (cfg === null || typeof cfg !== 'object' || Array.isArray(cfg)) throw new Error(FILE_NAME + ' 必須是 JSON 物件');
  const out = { ...DEFAULTS };
  for (const k of ['companyAdmin', 'testMid', 'allowPrivateFetch']) {
    if (cfg[k] === undefined) continue;
    if (typeof cfg[k] !== 'boolean') throw new Error(FILE_NAME + ' 的 ' + k + ' 必須是 true 或 false');
    out[k] = cfg[k];
  }
  for (const k of ['mid', 'staffid']) if (cfg[k] !== undefined) out[k] = idOf(k, cfg[k]);
  if (cfg.balanceUsd !== undefined) {
    if (typeof cfg.balanceUsd !== 'number' || !Number.isFinite(cfg.balanceUsd) || cfg.balanceUsd < 0) {
      throw bad('balanceUsd', '不小於 0 的數字');
    }
    out.balanceUsd = cfg.balanceUsd;
  }
  if (cfg.conn !== undefined) out.conn = connOf(cfg.conn);
  return out;
}
