// 本機點數帳本：餘額（USD）、預扣、結算、每日平台能力累計（依 caps.limits.daily_tz 換日）。
// 介面沿用 cap 路由的 ledger（available／dailyUsd／addDaily），再加 prehold／release／settle／last。
// 只給本機預覽；僅用 node 內建模組。
import fs from 'node:fs';
import path from 'node:path';
import { imagesOf } from './llm-validate.mjs';

const DEFAULT_BALANCE_USD = 10;
const DEFAULT_TZ = 'Asia/Taipei';

// ---- 估價輔助（cap 路由取消／逾時照扣「上限估價」用；T5 的 provider 也沿用）----

const ESC = { '"': '\\"', '\\': '\\\\', '\n': '\\n', '\r': '\\r', '\t': '\\t', '\b': '\\b', '\f': '\\f' };

function pyStr(s) {
  // Python json.dumps(ensure_ascii=True)：空白到 ~ 以外的字元都跳脫；JS 字串本來就是 UTF-16，
  // 所以 astral 字元的兩個 code unit 剛好各輸出一個 \uXXXX（surrogate pair）
  let out = '"';
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    const code = s.charCodeAt(i);
    if (ESC[ch] !== undefined) out += ESC[ch];
    else if (code >= 0x20 && code <= 0x7e) out += ch;
    else out += '\\u' + code.toString(16).padStart(4, '0');
  }
  return out + '"';
}

// Python float repr：非整數（或 ≥1e16）用最短來回字串；指數 < -4 或 ≥ 16 用科學記號且指數至少兩位（1e-07、1e+16）。
// JSON.parse 分不出 1 與 1.0，所以整數值（< 1e16）一律當 int 輸出（"1"）。
function pyNum(x) {
  if (Number.isInteger(x) && Math.abs(x) < 1e16) return String(x);
  const [m, ex] = x.toExponential().split('e');
  const e = Number(ex);
  const sign = x < 0 ? '-' : '';
  const digits = m.replace('-', '').replace('.', '');
  if (e < -4 || e >= 16) {
    const mant = digits[0] + (digits.length > 1 ? '.' + digits.slice(1) : '');
    return sign + mant + 'e' + (e < 0 ? '-' : '+') + String(Math.abs(e)).padStart(2, '0');
  }
  if (e >= 0) return sign + digits.padEnd(e + 1, '0').slice(0, e + 1) + '.' + (digits.slice(e + 1) || '0');
  return sign + '0.' + '0'.repeat(-e - 1) + digits;
}

function pyDumps(v) {
  if (v === null || v === undefined) return 'null';
  if (v === true) return 'true';
  if (v === false) return 'false';
  if (typeof v === 'number') return pyNum(v);
  if (typeof v === 'string') return pyStr(v);
  if (Array.isArray(v)) return '[' + v.map(pyDumps).join(', ') + ']';
  return '{' + Object.keys(v).map((k) => pyStr(k) + ': ' + pyDumps(v[k])).join(', ') + '}';
}

/** 平台 Python json.dumps 預設語意（分隔符 ', ' 與 ': '、ensure_ascii）的輸出長度；不是 JSON.stringify 的長度。 */
export function pyJsonDumpsLength(value) {
  return pyDumps(value).length;
}

// Python len() 數 code point，JS .length 數 UTF-16 code unit；astral 字元要照 Python 算 1
const cpLen = (s) => (typeof s === 'string' ? [...s].length : 0);

// Python json.dumps(ensure_ascii=False, separators=(",", ":")) 的輸出長度（code point）。
// 對話清單與工具定義用這個算法；整數值的浮點數（1.0）JS 分不出來，照整數算。
function pyCompactLength(v) {
  if (typeof v === 'number') return pyNum(v).length;
  if (typeof v === 'string') {
    let n = 2;
    for (const ch of v) {
      const c = ch.codePointAt(0);
      if (ch === '"' || ch === '\\' || (c < 0x20 && ESC[ch] !== undefined)) n += 2;
      else n += c < 0x20 ? 6 : 1;
    }
    return n;
  }
  if (v === null || v === undefined || v === true) return 4;
  if (v === false) return 5;
  if (Array.isArray(v)) return 2 + Math.max(v.length - 1, 0) + v.reduce((n, x) => n + pyCompactLength(x), 0);
  const keys = Object.keys(v);
  return 2 + Math.max(keys.length - 1, 0) + keys.reduce((n, k) => n + pyCompactLength(k) + 1 + pyCompactLength(v[k]), 0);
}

// 算字數用：圖片另按張數估，不算字數
const withoutImages = (items) => items.map((i) => (i.type === 'message' && Array.isArray(i.content)
  ? { ...i, content: i.content.filter((p) => p.type !== 'input_image') } : i));

/** llm 請求整個送上游的字數（保守當 token 數，不含圖片）；長度上限、加押、逾時照扣共用。value＝validateLlmBody 整理後的值。 */
export function llmInputChars(value) {
  const schema = value.json_schema;
  return cpLen(value.instructions) + (schema === undefined || schema === null ? 0 : pyJsonDumpsLength(schema))
    + (typeof value.input === 'string' ? cpLen(value.input) : pyCompactLength(withoutImages(value.input)))
    + (value.tools === undefined ? 0 : pyCompactLength(value.tools));
}

/** 一次模型呼叫的費用（USD），算法同平台。u＝{ inp, out, cached, written }（inp 含 cached 與 written）。 */
export function llmCostUsd(price, u) {
  // 快取寫入價取代輸入價（沒列寫入價＝照輸入價）；寫入量夾在「未命中的輸入」之內
  const write = Math.min(Math.max(u.written, 0), Math.max(u.inp - u.cached, 0));
  const fresh = Math.max(u.inp - u.cached - write, 0);
  const long = price.long_over !== undefined && u.inp > price.long_over; // 長輸入：整個請求加價
  const [kIn, kOut] = long ? [price.long_in_mult, price.long_out_mult] : [1, 1];
  return ((fresh * price.input_per_mtok + u.cached * price.cached_per_mtok + write * (price.cache_write_per_mtok ?? price.input_per_mtok)) * kIn
    + u.out * price.output_per_mtok * kOut) / 1e6;
}

/** 送上游的輸出上限。 */
export function llmMaxOutput(caps, value) {
  const info = caps.llm.model_info[value.model ?? caps.llm.default_model];
  const fallback = info?.default_output_tokens ?? caps.llm.default_output_tokens;
  return Math.min(value.max_output_tokens ?? fallback, info?.max_output_tokens ?? caps.llm.max_output_tokens);
}

/** 單次上限估價（USD）：加押、被取消或逾時照扣共用。輸入＝字數＋圖片張數 × 每張上限，整段以快取寫入價計。 */
export function estimateLlmUsd(caps, value) {
  const price = caps.prices.llm[value.model ?? caps.llm.default_model];
  if (!price) return 0;
  const n = llmInputChars(value) + imagesOf(value).length * (price.image_tokens_max ?? 0);
  return llmCostUsd(price, { inp: n, cached: 0, written: n, out: llmMaxOutput(caps, value) });
}

/** 對話類 write 每次呼叫前要押的估價；抓網頁 0（不看餘額）。 */
export function estimateCallUsd(caps, kind, value) {
  if (kind === 'llm') return estimateLlmUsd(caps, value);
  if (kind === 'search') return caps.prices.search_per_call;
  if (kind === 'places') return caps.prices.places_per_call;
  if (kind === 'ocr') return value.images.length * caps.ocr.page_cap_usd;
  return 0;
}

/** 能力呼叫被取消時照扣的上限估價：llm 照公式、ocr 單頁上限，其餘 0。 */
export function estimateCancelUsd(caps, kind, value) {
  if (kind === 'llm') return estimateLlmUsd(caps, value);
  if (kind === 'ocr') return caps.ocr.page_cap_usd;
  return 0;
}

/** US$ 金額字串：最多 6 位小數、去尾零（終端機與外框的「本次扣點」同格式）。 */
export const fmtUsd = (n) => 'US$' + String(Number(n.toFixed(6)));

/** 固定點數與美元是兩種單位，分開列：「5 點」「5 點＋US$0.005」「US$0.5」。 */
export const fmtCharge = (points, usd) => (points > 0 ? String(points) + ' 點' + (usd > 0 ? '＋' + fmtUsd(usd) : '') : fmtUsd(usd));

// ---- 帳本 ----

function dayOf(ms, tz) {
  return new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(ms));
}

export function createLedger({ file, caps, now = Date.now, tz, balanceUsd = DEFAULT_BALANCE_USD } = {}) {
  const zone = tz ?? caps?.limits?.daily_tz ?? DEFAULT_TZ;
  const state = { baseUsd: balanceUsd, balanceUsd, daily: { date: null, usd: 0 }, last: null };
  let holds = 0;
  const capHolds = new Map(); // 對話類 write 請求的平台能力押額：requestId → USD（不是鎖；所有餘額判斷都要扣掉它）
  const heldByCaps = (except) => [...capHolds].reduce((n, [id, usd]) => (id === except ? n : n + usd), 0);

  if (file && fs.existsSync(file)) {
    let saved;
    try { saved = JSON.parse(fs.readFileSync(file, 'utf8')); } catch (e) { saved = null; }
    if (saved === null || typeof saved !== 'object' || typeof saved.balanceUsd !== 'number' || !Number.isFinite(saved.balanceUsd)) {
      throw new Error('點數帳本檔 ' + file + ' 壞了，刪掉它再重啟（餘額會回到 aiop.local.json 的 balanceUsd）');
    }
    // 當日累計與最近一次結算和餘額分開存：改 balanceUsd 只影響餘額
    if (saved.daily && typeof saved.daily.usd === 'number') state.daily = { date: saved.daily.date ?? null, usd: saved.daily.usd };
    state.last = saved.last ?? null;
    // aiop.local.json 的 balanceUsd 改過 → 視為重新充值，以新值為準
    if (saved.baseUsd === balanceUsd) state.balanceUsd = saved.balanceUsd;
  }

  function persist() {
    if (!file) return;
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const tmp = file + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(state));
    fs.renameSync(tmp, file);
  }

  function rollDaily() {
    const today = dayOf(now(), zone);
    if (state.daily.date !== today) state.daily = { date: today, usd: 0 };
  }

  return {
    /** 可用餘額（USD）＝餘額 − 進行中請求的預扣與押額。 */
    available() { return Math.max(0, state.balanceUsd - holds - heldByCaps()); },
    /** 帳本餘額原值（USD），不扣進行中的預扣（標題列顯示用；預扣只給保險絲／預檢用）。 */
    balanceUsd() { return state.balanceUsd; },
    /** 預扣 usd；餘額不夠回 false（不預扣）。 */
    prehold(usd) {
      if (state.balanceUsd - holds - heldByCaps() < usd - 1e-12) return false;
      holds += usd;
      return true;
    },
    /** 把這筆押額設成 usd；餘額扣掉其他預扣與押額後不夠 → false、原押額不動。讀取與比較之間沒有 await。 */
    tryCapHold(id, usd) {
      if (state.balanceUsd - holds - heldByCaps(id) < usd - 1e-12) return false;
      capHolds.set(id, usd);
      return true;
    },
    /** 呼叫結束，押額改成實際已花。已放掉的不寫回。 */
    shrinkCapHold(id, usd) { if (capHolds.has(id)) capHolds.set(id, usd); },
    releaseCapHold(id) { capHolds.delete(id); },
    release(usd) { holds = Math.max(0, holds - usd); },
    /** 結算：放掉預扣；廠商成功才收 est，平台能力成本（capUsd）一律收。餘額不為負（封頂）。 */
    // points＝固定點數：只記錄、不從美元餘額扣；和 est 一樣廠商成功才收
    // 寫檔失敗 → 記憶體的扣款與 last 回滾、預扣不放（呼叫端以「沒扣」處理並自己 release）
    settle({ points = 0, holdUsd = 0, estUsd = 0, capUsd = 0, vendorOk = false, capEstimated = false } = {}) {
      const est = vendorOk ? estUsd : 0;
      const wanted = est + capUsd;
      const chargedUsd = Math.min(wanted, state.balanceUsd); // 餘額封頂：記實際扣掉的
      const before = { balanceUsd: state.balanceUsd, last: state.last };
      state.balanceUsd = state.balanceUsd - chargedUsd;
      state.last = {
        at: new Date(now()).toISOString(), estUsd: est, capUsd, chargedUsd,
        estCharged: vendorOk, capEstimated, balanceUsd: state.balanceUsd,
        ...(points > 0 ? { points: vendorOk ? points : 0 } : {}),
      };
      try { persist(); } catch (e) { state.balanceUsd = before.balanceUsd; state.last = before.last; throw e; }
      holds = Math.max(0, holds - holdUsd);
      return { chargedUsd, estCharged: vendorOk, capEstimated };
    },
    dailyUsd() { rollDaily(); return state.daily.usd; },
    addDaily(usd) {
      rollDaily();
      const before = { ...state.daily };
      state.daily.usd += usd;
      try { persist(); } catch (e) { state.daily = before; throw e; }
    },
    last() { return state.last; },
  };
}
