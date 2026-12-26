// llm 請求的驗證與整理：工具與對話項目一律白名單（內建工具、檔案、網址輸入、未知型別與欄位 → 422），
// 圖片只收使用者訊息裡的 b64。語意與平台相同。其他欄位交給 cap-validate；這裡只處理 input、tools、tool_choice、parallel_tool_calls。
// 回傳的 value.input（清單時）與 value.tools 是「實際送上游」的樣子：null 欄位已去掉、strict 一律明寫。
import { validateBody, coerceBool } from './cap-validate.mjs';

const BAD = Object.freeze({ ok: false, status: 422, error: 'invalid_body' });
const FAIL = Symbol('fail');

const isPlainObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const absent = (v) => v === undefined || v === null;

// ---- 欄位檢查器：回整理後的值，不合回 FAIL。optional 的欄位缺席或 null 一律不帶 ----
const str = (v) => (typeof v === 'string' ? v : FAIL);
const obj = (v) => (isPlainObject(v) ? v : FAIL);
const opt = (check) => Object.assign((v) => check(v), { optional: true });
const nullOnly = () => FAIL; // 只能缺席或 null
const oneOf = (...xs) => (v) => (xs.includes(v) ? v : FAIL);
const list = (check) => (v) => {
  if (!Array.isArray(v)) return FAIL;
  const out = v.map(check);
  return out.includes(FAIL) ? FAIL : out;
};
// call_id：1 到 64 個字元（以 code point 計）
const callId = (v) => (typeof v === 'string' && v !== '' && [...v.slice(0, 130)].length <= 64 && v.length <= 128 ? v : FAIL);

function shape(fields, v) {
  if (!isPlainObject(v)) return FAIL;
  for (const k of Object.keys(v)) if (!Object.hasOwn(fields, k)) return FAIL;
  const out = {};
  for (const [name, check] of Object.entries(fields)) {
    const x = Object.hasOwn(v, name) ? v[name] : undefined;
    if (absent(x)) {
      if (!check.optional) return FAIL;
      continue;
    }
    const c = check(x);
    if (c === FAIL) return FAIL;
    out[name] = c;
  }
  return out;
}

// 依 type 分派；type 缺漏或不認得 → FAIL
const tagged = (shapes) => (v) => (isPlainObject(v) && typeof v.type === 'string' && Object.hasOwn(shapes, v.type)
  ? shape(shapes[v.type], v) : FAIL);

export const PART_SHAPES = {
  input_text: { type: str, text: str },
  output_text: { type: str, text: str, annotations: opt(list(obj)) },
  refusal: { type: str, refusal: str },
  input_image: { type: str, mime: str, b64: str },
};
const content = (v) => (typeof v === 'string' ? v : list(tagged(PART_SHAPES))(v));

export const ITEM_SHAPES = {
  message: { type: str, role: oneOf('user', 'assistant'), content, id: opt(str), status: opt(str), phase: opt(str) },
  function_call: { type: str, call_id: callId, name: null, arguments: str, id: opt(str), status: opt(str) }, // name 依 caps 補上
  function_call_output: { type: str, call_id: callId, output: str, id: opt(str), status: opt(str) },
  reasoning: {
    type: str, id: str, summary: list(tagged({ summary_text: { type: str, text: str } })),
    encrypted_content: str, content: opt(nullOnly), status: opt(str),
  },
};
export const TOOL_SHAPE = { type: oneOf('function'), name: null, description: opt(str), parameters: obj, strict: opt((v) => coerceBool(v) ?? FAIL) };

/** 整個請求（含歷史）的圖片。 */
export function imagesOf(value) {
  if (!Array.isArray(value.input)) return [];
  return value.input.flatMap((i) => (i.type === 'message' && Array.isArray(i.content) ? i.content.filter((p) => p.type === 'input_image') : []));
}

// 張數、角色、格式與單張 b64 長度（內容是否為圖片由 provider 檢查）
function imagesAllowed(caps, value) {
  const images = imagesOf(value);
  if (images.length > caps.llm.max_images) return false;
  if (value.input.some((i) => i.role === 'assistant' && Array.isArray(i.content) && i.content.some((p) => p.type === 'input_image'))) return false;
  const limit = Math.floor((caps.llm.max_image_bytes + 2) / 3) * 4;
  return images.every((p) => caps.llm.image_mimes.includes(p.mime) && p.b64.length >= 1 && p.b64.length <= limit);
}

/** spec＝kindSpec(caps, 'llm')。回 { ok: true, value } 或 422。 */
export function validateLlmBody(caps, spec, body) {
  if (!isPlainObject(body)) return BAD;
  const { input, tools, tool_choice: choice, parallel_tool_calls: parallel, ...rest } = body;
  const fields = Object.fromEntries(Object.entries(spec.fields)
    .filter(([k]) => !['input', 'tools', 'tool_choice', 'parallel_tool_calls'].includes(k)));
  const base = validateBody({ fields }, rest);
  if (!base.ok) return base;
  const value = base.value;
  // 沒填強度用模型的預設；明確填的照填
  const info = caps.llm.model_info[value.model ?? caps.llm.default_model];
  if (info && !Object.hasOwn(rest, 'effort')) value.effort = info.default_effort;

  const nameRe = new RegExp('^(?:' + caps.llm.tool_name_re + ')$');
  const name = (v) => (typeof v === 'string' && nameRe.test(v) ? v : FAIL);

  if (typeof input === 'string') value.input = input;
  else {
    const d = spec.fields.input;
    if (!Array.isArray(input) || input.length < d.min_length || input.length > d.max_length) return BAD;
    const item = tagged({ ...ITEM_SHAPES, function_call: { ...ITEM_SHAPES.function_call, name } });
    // {"role","content"} 可省略 type（官方寫法）
    const items = input.map((i) => item(isPlainObject(i) && !Object.hasOwn(i, 'type') && Object.hasOwn(i, 'role') ? { type: 'message', ...i } : i));
    if (items.includes(FAIL)) return BAD;
    value.input = items;
    if (!imagesAllowed(caps, value)) return BAD;
  }

  if (!absent(tools)) {
    const d = spec.fields.tools;
    if (!Array.isArray(tools) || tools.length < d.min_length || tools.length > d.max_length) return BAD;
    const out = tools.map((t) => shape({ ...TOOL_SHAPE, name }, t));
    if (out.includes(FAIL)) return BAD;
    value.tools = out.map((t) => ({ ...t, strict: t.strict === true }));
  }

  let tc;
  if (!absent(choice)) {
    tc = ['auto', 'none', 'required'].includes(choice) ? choice : shape({ type: oneOf('function'), name }, choice);
    if (tc === FAIL) return BAD;
  }
  let ptc;
  if (!absent(parallel)) {
    ptc = coerceBool(parallel);
    if (ptc === undefined) return BAD;
  }

  if (value.tools === undefined) {
    if (tc !== undefined || ptc !== undefined) return BAD;
    return { ok: true, value };
  }
  const names = value.tools.map((t) => t.name);
  if (new Set(names).size !== names.length) return BAD;
  if (isPlainObject(tc) && !names.includes(tc.name)) return BAD;
  if (tc !== undefined) value.tool_choice = tc;
  if (ptc !== undefined) value.parallel_tool_calls = ptc;
  return { ok: true, value };
}

/** 用了工具或對話清單：只有這種請求的上游 body、回應欄位與字數上限和舊版不同。 */
export const isExtendedLlm = (value) => value.tools !== undefined || typeof value.input !== 'string';
