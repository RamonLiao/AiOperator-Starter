// 本機點數帳本：餘額（USD）、預扣、結算、每日平台能力累計（依 caps.limits.daily_tz 換日）。
// 介面沿用 cap 路由的 ledger（available／dailyUsd／addDaily），再加 prehold／release／settle／last。
// 只給本機預覽；僅用 node 內建模組。
import fs from 'node:fs';
import path from 'node:path';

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

/** llm 呼叫被取消或逾時時照扣的上限估價（USD）：字元數當 input tokens、max_output_tokens 當 output tokens。 */
export function estimateLlmUsd(caps, value) {
  const model = value.model ?? caps.llm.default_model;
  const price = caps.prices.llm[model];
  if (!price) return 0;
  const inChars = cpLen(value.input) + cpLen(value.instructions)
    + (value.json_schema === undefined || value.json_schema === null ? 0 : pyJsonDumpsLength(value.json_schema));
  const cap = caps.llm.max_output_tokens;
  const outTok = Math.min(value.max_output_tokens ?? cap, cap);
  return (inChars * price.input_per_mtok) / 1e6 + (outTok * price.output_per_mtok) / 1e6;
}

/** 能力呼叫被取消時照扣的上限估價：llm 照公式、ocr 單頁上限，其餘 0。 */
export function estimateCancelUsd(caps, kind, value) {
  if (kind === 'llm') return estimateLlmUsd(caps, value);
  if (kind === 'ocr') return caps.ocr.page_cap_usd;
  return 0;
}

// 美元 → 點數（1 點＝1 台幣）：美元 × 32（台幣匯率）× 2（加成）＝ 1 美元 64 點；平台實扣無條件進位到小數 1 位。
export const POINTS_PER_USD = 32 * 2;
/** 餘額換成點數顯示：小數 1 位、無條件捨去（餘額不高報；扣款才是進位）。 */
export function usdToPoints(usd) {
  return Math.floor(Math.round(usd * POINTS_PER_USD * 1e6) / 1e5) / 10;
}

/** US$ 金額字串：最多 6 位小數、去尾零（終端機與外框的「本次扣點」同格式）。 */
export const fmtUsd = (n) => 'US$' + String(Number(n.toFixed(6)));

// ---- 帳本 ----

function dayOf(ms, tz) {
  return new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(ms));
}

export function createLedger({ file, caps, now = Date.now, tz, balanceUsd = DEFAULT_BALANCE_USD } = {}) {
  const zone = tz ?? caps?.limits?.daily_tz ?? DEFAULT_TZ;
  const state = { baseUsd: balanceUsd, balanceUsd, daily: { date: null, usd: 0 }, last: null };
  let holds = 0;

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
    /** 可用餘額（USD）＝餘額 − 進行中請求的預扣。 */
    available() { return Math.max(0, state.balanceUsd - holds); },
    /** 帳本餘額原值（USD），不扣進行中的預扣（標題列顯示用；預扣只給保險絲／預檢用）。 */
    balanceUsd() { return state.balanceUsd; },
    /** 預扣 usd；餘額不夠回 false（不預扣）。 */
    prehold(usd) {
      if (state.balanceUsd - holds < usd - 1e-12) return false;
      holds += usd;
      return true;
    },
    release(usd) { holds = Math.max(0, holds - usd); },
    /** 結算：放掉預扣；廠商成功才收 est，平台能力成本（capUsd）一律收。餘額不為負（封頂）。 */
    // 寫檔失敗 → 記憶體的扣款與 last 回滾、預扣不放（呼叫端以「沒扣」處理並自己 release）
    settle({ holdUsd = 0, estUsd = 0, capUsd = 0, vendorOk = false, capEstimated = false } = {}) {
      const est = vendorOk ? estUsd : 0;
      const wanted = est + capUsd;
      const chargedUsd = Math.min(wanted, state.balanceUsd); // 餘額封頂：記實際扣掉的
      const before = { balanceUsd: state.balanceUsd, last: state.last };
      state.balanceUsd = state.balanceUsd - chargedUsd;
      state.last = {
        at: new Date(now()).toISOString(), estUsd: est, capUsd, chargedUsd,
        estCharged: vendorOk, capEstimated, balanceUsd: state.balanceUsd,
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
