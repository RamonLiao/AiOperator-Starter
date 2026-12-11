// 打包前提醒（只警告不擋）：直連平台能力已涵蓋的服務 → 建議改用 ${AIP_CALLBACK_URL}/cap/<能力>。
// 規則與上架平台掃描（Hub scan/cap-hint.ts）同一份：capabilities.json 的 cap_hints；兩邊由漂移測試守。
import fs from 'node:fs';
import path from 'node:path';

// 與 Hub scan/cap-hint.ts 同值：每個服務最多列 5 個名稱、單一名稱最多 64 字
const ENV_NAMES_MAX = 5;
const ENV_NAME_CHARS = 64;
const clip = (n) => (n.length > ENV_NAME_CHARS ? n.slice(0, ENV_NAME_CHARS) + '…' : n);
const TAIL = '（平台代呼叫、費用照用量從點數扣，不用自帶金鑰），說明見文件〈平台介面〉';
const capText = (caps) => caps.map((k) => '${AIP_CALLBACK_URL}/cap/' + k).join('、');

/** env.example 的變數名（同 Hub parseEnvExample：逐行 NAME=…，可帶 export；註解與其他行忽略；重複只取第一次）。 */
export function envExampleNames(text) {
  const seen = new Set();
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (line === '' || line.startsWith('#')) continue;
    const m = /^(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=(.*)$/.exec(line);
    if (m) seen.add(m[1]);
  }
  return [...seen];
}

/**
 * @param {string} itemDir 項目資料夾
 * @param {{ allow?: string[] } | undefined} network manifest 的 network（readNetwork 結果）
 * @param {object} caps loadCapabilities() 結果
 * @returns {string[]} 警告文字（每條一行；不含任何變數值）
 */
export function capHintWarnings(itemDir, network, caps) {
  const hints = caps.cap_hints;
  const tail = TAIL + ' ' + hints.docs_url + '。自帶金鑰仍可上架，這只是提醒。';
  const out = [];
  const seen = new Set();
  for (const host of network?.allow ?? []) {
    const h = String(host).trim().toLowerCase(); // 與 network.allow 驗證同樣正規化
    if (seen.has(h)) continue; // 同一主機列兩次只提醒一次
    seen.add(h);
    const hit = Object.hasOwn(hints.hosts, h) ? hints.hosts[h] : null;
    if (hit) out.push('manifest.yaml 的 network.allow 列了 ' + h + '，平台能力已涵蓋，建議改用 ' + capText(hit) + tail);
  }
  let text = null;
  try { text = fs.readFileSync(path.join(itemDir, 'env.example'), 'utf8'); } catch (e) { /* 沒有 env.example 就不提醒 */ }
  if (text !== null) {
    const rules = hints.env.map((r) => ({ re: new RegExp(r.pattern), caps: r.caps, service: r.service }));
    const skip = new RegExp(hints.env_skip);
    // 與上架掃描同：名稱轉大寫 → ENV_SKIP 命中略過 → 取第一個命中的規則；每個服務一條，列前 ENV_NAMES_MAX 個名稱，多的寫「等 N 個」
    const hits = new Map();
    for (const name of envExampleNames(text)) {
      const n = name.toUpperCase();
      if (skip.test(n)) continue;
      const hit = rules.find((r) => r.re.test(n));
      if (hit) hits.set(hit, [...(hits.get(hit) ?? []), name]);
    }
    for (const r of rules) {
      const names = hits.get(r);
      if (!names) continue;
      const shown = names.slice(0, ENV_NAMES_MAX).map(clip).join('、') + (names.length > ENV_NAMES_MAX ? ' 等 ' + names.length + ' 個' : '');
      out.push('env.example 的 ' + shown + ' 看起來是自備 ' + r.service + ' 的設定，平台能力已涵蓋，不要請使用者填平台金鑰，建議改用 ' + capText(r.caps) + tail);
    }
  }
  return out;
}
