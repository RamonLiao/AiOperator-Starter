// 讀 <項目目錄>/cap.local.env（可不存在）：本機預覽的平台能力金鑰（廠商自己的）。
// 只認 4 個鍵；空值＝未設；不印值、不進後端子進程（backend.mjs 只讀 env.local）。
import fs from 'node:fs';
import path from 'node:path';

export const CAP_ENV_FILE = 'cap.local.env';
export const CAP_ENV_KEYS = Object.freeze(['OPENAI_API_KEY', 'OPENAI_BASE_URL', 'BRAVE_API_KEY', 'GOOGLE_PLACES_API_KEY']);

export function parseCapEnv(text) {
  const out = {};
  for (const line of String(text).split(/\r?\n/)) {
    const m = /^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=(.*)$/.exec(line);
    if (!m || !CAP_ENV_KEYS.includes(m[1])) continue;
    let v = m[2].trim();
    if (v.length >= 2 && /^(["']).*\1$/.test(v)) v = v.slice(1, -1);
    v = v.trim();
    if (v) out[m[1]] = v;
    else delete out[m[1]];
  }
  return out;
}

export function readCapEnv(itemDir) {
  let text;
  try { text = fs.readFileSync(path.join(itemDir, CAP_ENV_FILE), 'utf8'); } catch (e) { return {}; }
  return parseCapEnv(text);
}
