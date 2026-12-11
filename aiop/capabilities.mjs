// 平台能力清單（單一來源）：capabilities.json 的載入器。
// 本機假平台、契約測試、Docs 能力表都從這份衍生；平台側另有漂移測試守這份清單。
// prices.local_mock：本機模擬用，非平台價。
//
// 欄位格式（kinds.<kind>.fields.<name>）：
//   type: string|integer|number|boolean|object|array|any；required: bool；可選 default／min／max／enum。
//   字串與陣列都用 min_length／max_length：字串＝字元數（pydantic minLength/maxLength），
//   陣列＝元素個數（pydantic minItems/maxItems）。min／max 只用於數值。
//   array 欄位帶 items：{ <子欄位名>: <同樣的欄位物件> }（元素是物件時的子欄位表，例如 ocr.images.items.b64／mime）。
// 未標 default 的選填欄位＝省略即不帶（平台端預設 None）。
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
export const DEFAULT_PATH = path.join(HERE, 'capabilities.json');

function deepFreeze(o) {
  if (o && typeof o === 'object' && !Object.isFrozen(o)) {
    Object.freeze(o);
    for (const v of Object.values(o)) deepFreeze(v);
  }
  return o;
}

/** 讀 JSON、深層凍結（改值在 ESM strict 下丟 TypeError）。 */
export function loadCapabilities(file = DEFAULT_PATH) {
  return deepFreeze(JSON.parse(fs.readFileSync(file, 'utf8')));
}

/** 未知 kind → null（不會走到 Object.prototype）。 */
export function kindSpec(caps, kind) {
  return Object.hasOwn(caps.kinds, kind) ? caps.kinds[kind] : null;
}
