// cap 請求 body 驗證：照 capabilities.json 的 kinds.<kind>.fields（格式見 capabilities.mjs 檔頭）。
// 語意對齊平台 pydantic：extra forbid、欄位型別／範圍、套 default。
const BAD = Object.freeze({ ok: false, status: 422, error: 'invalid_body' });

const isPlainObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

// 字串長度以字元（code point）計；先用 UTF-16 長度快速判斷，只有超過上限時才逐字計（避免對 MB 級字串全掃）
function strLen(s, max) {
  if (s.length <= max) return s.length;
  let n = 0;
  for (const _ of s) n++; // eslint-disable-line no-unused-vars
  return n;
}

// 平台用 pydantic（model_validate_json）的寬鬆模式：整數欄位收「整數值的數字」「true／false（＝1／0）」與數字字串，
// 布林欄位收 true／false、數字 0／1、以及 0 off f false n no／1 on t true y yes（大小寫不拘、前後不可有空白）。
// 以下兩個函式回傳轉型後的值，不合回 undefined。字串型欄位不轉型（pydantic 不把數字當字串）。
const WS = '\\t\\n\\v\\f\\r \\u0085\\u00a0\\u1680\\u2000-\\u200a\\u2028\\u2029\\u202f\\u205f\\u3000';
const INT_STR = new RegExp('^[' + WS + ']*([+-]?[0-9]+(?:_[0-9]+)*)(?:\\.0+)?[' + WS + ']*$');
const BOOL_TRUE = new Set(['1', 'on', 't', 'true', 'y', 'yes']);
const BOOL_FALSE = new Set(['0', 'off', 'f', 'false', 'n', 'no']);

function coerceInt(v) {
  if (typeof v === 'boolean') return v ? 1 : 0;
  if (typeof v === 'number') return Number.isFinite(v) && Number.isInteger(v) ? v + 0 : undefined;
  if (typeof v === 'string') {
    const m = INT_STR.exec(v);
    return m ? Number(m[1].replaceAll('_', '')) + 0 : undefined;
  }
  return undefined;
}

export function coerceBool(v) {
  if (typeof v === 'boolean') return v;
  if (typeof v === 'number') return v === 1 ? true : v === 0 ? false : undefined;
  if (typeof v === 'string') {
    const k = v.toLowerCase();
    return BOOL_TRUE.has(k) ? true : BOOL_FALSE.has(k) ? false : undefined;
  }
  return undefined;
}

// 回傳轉型後的值；不合回 FAIL
const FAIL = Symbol('fail');
function checkField(def, v) {
  switch (def.type) {
    case 'any': return v;
    case 'string': {
      if (typeof v !== 'string') return FAIL;
      const n = strLen(v, def.max_length ?? Infinity);
      if (def.min_length !== undefined && n < def.min_length) return FAIL;
      if (def.max_length !== undefined && n > def.max_length) return FAIL;
      return def.enum === undefined || def.enum.includes(v) ? v : FAIL;
    }
    case 'integer': {
      const n = coerceInt(v);
      if (n === undefined) return FAIL;
      return inRange(def, n) ? n : FAIL;
    }
    case 'number': {
      if (typeof v !== 'number' || !Number.isFinite(v)) return FAIL;
      return inRange(def, v) ? v : FAIL;
    }
    case 'boolean': {
      const b = coerceBool(v);
      return b === undefined ? FAIL : b;
    }
    case 'object': return isPlainObject(v) ? v : FAIL;
    case 'array': {
      if (!Array.isArray(v)) return FAIL;
      if (def.min_length !== undefined && v.length < def.min_length) return FAIL;
      if (def.max_length !== undefined && v.length > def.max_length) return FAIL;
      if (!def.items) return v;
      const out = [];
      for (const el of v) {
        const r = isPlainObject(el) ? validateFields(def.items, el) : null;
        if (r === null) return FAIL;
        out.push(r);
      }
      return out;
    }
    default: return FAIL; // 未知型別：fail closed
  }
}

function inRange(def, n) {
  if (def.min !== undefined && n < def.min) return false;
  if (def.max !== undefined && n > def.max) return false;
  return def.enum === undefined || def.enum.includes(n);
}

// 回傳套完 default 的新物件；不合法回 null
function validateFields(fields, obj) {
  for (const k of Object.keys(obj)) if (!Object.hasOwn(fields, k)) return null; // extra forbid
  const out = {};
  for (const [name, def] of Object.entries(fields)) {
    let v = Object.hasOwn(obj, name) ? obj[name] : undefined;
    if (v === null && !Object.hasOwn(def, 'default') && !def.required) v = undefined; // 選填且無預設：null 等同省略（平台 X | None）
    if (v === undefined) {
      if (def.required) return null;
      if (Object.hasOwn(def, 'default')) out[name] = def.default;
      continue;
    }
    const c = checkField(def, v);
    if (c === FAIL) return null;
    out[name] = c;
  }
  return out;
}

/** spec＝kindSpec(caps, kind)。obj 必須是 plain object（陣列、null、純量一律 422）。 */
export function validateBody(spec, obj) {
  if (!isPlainObject(obj)) return BAD;
  const value = validateFields(spec.fields, obj);
  return value === null ? BAD : { ok: true, value };
}
