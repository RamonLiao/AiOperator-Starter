// 讀項目的 manifest.yaml:只解析頂層 name:、version: 兩行(不引入 YAML 套件)。
import fs from 'node:fs';
import path from 'node:path';

export const NAME_RE = /^[a-z][a-z0-9_]{2,63}$/;
// 同平台 aip/mts/payload.py 的 SEMVER_RE（fullmatch）：只收 x.y.z，數字不得有前導 0
export const VERSION_RE = /^(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)$/;

function topLevel(text, key) {
  const m = new RegExp('^' + key + ':[ \\t]*(.*)$', 'm').exec(text);
  if (!m) return null;
  let v = m[1].replace(/[ \t]+#.*$/, '').trim();
  if (/^(["']).*\1$/.test(v) && v.length >= 2) v = v.slice(1, -1);
  return v;
}

// 資料夾名與 name 不同 → 直接丟錯（preview／dev／test／pack 共用）
export function readManifest(dir) {
  const file = path.join(dir, 'manifest.yaml');
  let text;
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch (e) {
    throw new Error('找不到 manifest.yaml:' + file);
  }
  const name = topLevel(text, 'name');
  const version = topLevel(text, 'version');
  if (!name || !NAME_RE.test(name)) {
    throw new Error('manifest.yaml 的 name 不合規則(須為小寫英文開頭、只含小寫英數與底線、3 到 64 字),目前值:' + JSON.stringify(name));
  }
  if (!version || !VERSION_RE.test(version)) {
    throw new Error('manifest.yaml 的 version 缺漏或格式不符(平台只收 x.y.z 三段數字,例:1.0.0;不可有前導 0 或 -beta 之類後綴),目前值:' + JSON.stringify(version));
  }
  const folder = path.basename(path.resolve(dir));
  if (folder !== name) {
    throw new Error('資料夾名稱「' + folder + '」與 manifest.yaml 的 name「' + name + '」不同。把資料夾改名或改 manifest.yaml 的 name,兩者要相同。');
  }
  return { name, version };
}
