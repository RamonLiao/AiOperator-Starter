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
  return out;
}
