// 平台工具確認框的顯示內容：驗證與清理。平台外框與本機預覽共用這一份（型別在 tool-view.d.mts）。
// 資料是別人寫進來的（名片、通訊錄、AI 產的信），框裡看到的必須就是實際會寫入的內容。

/** 看不見字元的記號 */
export const MARK = '⍰';
/** 要檢查的字元：換行以外的控制字元、bidi 控制與其他格式字元、單獨的 surrogate、看不見（零寬）的字元、變體選擇符，
 *  以及畫出來是一片空白的物件取代符（U+FFFC）、點字空格（U+2800）、音樂空符頭（U+1D159）。
 *  看得見的格式字元（阿拉伯文經節號等，Unicode 的 Prepended_Concatenation_Mark）不算 */
const SUSPECT = /(?![\n\u0600-\u0605\u06DD\u070F\u0890\u0891\u08E2\u{110BD}\u{110CD}])[\p{Cc}\p{Cf}\p{Cs}\p{Default_Ignorable_Code_Point}\uFFFC\u2800\u{1D159}]/u;
/** 拼寫上需要 ZWJ／ZWNJ 的文字：阿拉伯系、印度系、僧伽羅、蒙古等 */
const JOINING = new RegExp('[' + [
  'Arabic', 'Syriac', 'Nko', 'Adlam', 'Hanifi_Rohingya', 'Mandaic', 'Mongolian', 'Phags_Pa',
  'Devanagari', 'Bengali', 'Gurmukhi', 'Gujarati', 'Oriya', 'Tamil', 'Telugu', 'Kannada', 'Malayalam', 'Sinhala',
  'Myanmar', 'Khmer', 'Balinese', 'Javanese',
].map((name) => `\\p{Script_Extensions=${name}}`).join('') + ']', 'u');
const PICTO = /\p{Extended_Pictographic}/u;
/** 英格蘭、蘇格蘭、威爾斯旗：黑旗＋三個指定的 tag 字串。其他 tag 序列看不見、可藏任意文字 */
const FLAG = new RegExp('\\u{1F3F4}(?:' + ['gbeng', 'gbsct', 'gbwls']
  .map((tag) => [...tag].map((c) => String.fromCodePoint(0xe0000 + c.charCodeAt(0))).join('')).join('|') + ')\\u{E007F}', 'gu');

/** chars[i] 是看不見的字元：在這個位置是不是正常拼寫需要的 */
function needed(chars, i) {
  const c = chars[i];
  const prev = chars[i - 1] ?? '';
  const next = chars[i + 1] ?? '';
  // 變體選擇符只認「緊接在對的基底後」的那一個：前一個字若也是選擇符，就不是基底
  if (c === '\uFE0E' || c === '\uFE0F') return PICTO.test(prev) || (/[0-9#*]/.test(prev) && next === '\u20E3');
  if (/[\u{E0100}-\u{E01EF}]/u.test(c)) return /\p{Script=Han}/u.test(prev);
  if (/[\u180B-\u180D\u180F]/.test(c)) return /(?=\p{L})\p{Script=Mongolian}/u.test(prev);
  if (c !== '\u200C' && c !== '\u200D') return false;
  if (c === '\u200D' && PICTO.test(next)) {
    let j = i - 1;
    while (j >= 0 && /[\uFE0F\u{1F3FB}-\u{1F3FF}]/u.test(chars[j])) j--;
    if (PICTO.test(chars[j] ?? '')) return true;
  }
  return JOINING.test(prev) && JOINING.test(next);
}

/** 旗幟序列的字數：黑旗＋5 個 tag＋結束 tag */
const FLAG_LENGTH = 7;

/** 疊太多的組合字元換成暫時記號。夾在中間的 ZWJ／ZWNJ 不另起一個字（否則每幾個符號夾一個就能無限疊）。拉丁、希臘、西里爾（與符號、空白）最多 2 個，其他文字 5 個；
 *  只算疊上去的（Mn／Me），佔寬度的母音符號看得到、不算。以合成後的字數判斷，分解形式的正常拼寫不受影響 */
function capMarks(base, marks) {
  const cap = base === '' || /[\p{Script=Latin}\p{Script=Greek}\p{Script=Cyrillic}\p{Script=Common}]/u.test(base) ? 2 : 5;
  const stacked = /[\p{Mn}\p{Me}]/u;
  if ([...(base + marks).normalize('NFC')].filter((c) => stacked.test(c)).length <= cap) return base + marks;
  let n = 0;
  return base + [...marks].map((c) => (stacked.test(c) && ++n > cap ? '\u0000' : c)).join('');
}

/** 資料是別人寫進來的（名片、通訊錄、AI 產的信）：不可讓看不見的字元改變框裡的讀法或把版面撐爆。
 *  不默默刪掉——那樣使用者同意的就不是真正送出去的內容；看得見的字一個都不動 */
function scrub(s) {
  let marked = false;
  const lines = s.replace(/\r\n?|[\p{Zl}\p{Zp}]/gu, '\n').replace(/\t/g, ' ');
  const chars = [...lines];
  const flags = new Set(); // 合法旗幟裡的 tag 字元位置（以 code point 計）
  // 位置一路往後累加，不從頭重數：整串都是旗幟時才不會平方成長
  let at = 0; // chars 的索引
  let unit = 0; // 對應的 UTF-16 位置
  for (const m of lines.matchAll(FLAG)) {
    while (unit < m.index) unit += chars[at++].length;
    for (let k = 1; k < FLAG_LENGTH; k++) flags.add(at + k);
  }
  const text = chars
    // \u0000 本身也是看不見的字元，拿來當暫時記號不會撞到原文
    .map((c, i) => (SUSPECT.test(c) && !flags.has(i) && !needed(chars, i) ? '\u0000' : c)).join('')
    .replace(/([^\p{M}\u200C\u200D]?)((?:\p{M}|[\u200C\u200D])+)/gu, (_m, base, marks) => capMarks(base, marks))
    .replace(/\u0000+/g, () => { marked = true; return MARK; });
  return { text, marked };
}

export function cleanText(s) {
  return scrub(s).text;
}

/** view 裡任何一個字串有看不見的字元 */
function hasUnseen(v) {
  if (typeof v === 'string') return scrub(v).marked;
  return v !== null && typeof v === 'object' && Object.values(v).some(hasUnseen);
}

class BadView extends Error {}

/** 欄位要剛好是這些：多出來的欄位畫面不會顯示，使用者等於沒看到就按確認 */
function fields(v, keys) {
  if (v === null || typeof v !== 'object' || Array.isArray(v)) throw new BadView();
  const got = Object.keys(v);
  if (got.length !== keys.length || !keys.every((k) => got.includes(k))) throw new BadView();
  return v;
}
function text(v) {
  if (typeof v !== 'string') throw new BadView();
  return cleanText(v);
}
function label(v) {
  const s = text(v).trim();
  if (s.split(MARK).join('').trim() === '') throw new BadView(); // 只有看不見的字元＝沒有標籤
  return s;
}
function list(v, each) {
  if (!Array.isArray(v)) throw new BadView();
  return v.map(each);
}
function some(v) {
  if (v.length === 0) throw new BadView();
  return v;
}
function tuple(v, n) {
  const out = list(v, text);
  if (out.length !== n) throw new BadView();
  return out;
}

/** 兩個框的標題最多顯示兩行；不超過這個字數、也沒有換行的一定看得全（360 寬一行至少放得下 10 個全形字） */
const HEADING_SHOWN = 20;

function record(v) {
  const r = fields(v, ['heading', 'tags', 'fields', 'body']);
  const heading = text(r.heading);
  const rows = list(r.fields, (f) => tuple(f, 2));
  // 可能被裁掉、欄位裡又沒有完整內容（寄信的收件人姓名只在標題）→ 補一列，使用者看得到全部
  const cut = Array.from(heading).length > HEADING_SHOWN || heading.includes('\n');
  if (cut && !rows.some(([, value]) => value.includes(heading))) {
    rows.unshift([rows.some(([name]) => name === '收件人') ? '姓名' : '標題', heading]);
  }
  return { heading, tags: list(r.tags, text), fields: rows, body: r.body === null ? null : text(r.body) };
}

function block(v) {
  const type = v?.type;
  // 空清單＝沒有東西可看，不可讓人按確認
  if (type === 'records') return { type, items: some(list(fields(v, ['type', 'items']).items, record)) };
  if (type === 'diff') {
    const d = fields(v, ['type', 'heading', 'rows']);
    return { type, heading: text(d.heading), rows: some(list(d.rows, (r) => tuple(r, 3))) };
  }
  if (type === 'note') return { type, text: text(fields(v, ['type', 'text']).text) };
  throw new BadView();
}

function account(v) {
  if (v === null) return null;
  const a = fields(v, ['kind', 'email']);
  if (a.kind !== 'personal' && a.kind !== 'company') throw new BadView();
  return { kind: a.kind, email: label(a.email) };
}

function quote(v) {
  if (v === null) return null;
  const { points, approx } = fields(v, ['points', 'approx']);
  if (typeof points !== 'number' || !Number.isFinite(points) || points < 0 || typeof approx !== 'boolean') throw new BadView();
  return { points, approx };
}

/** 後端的 view → 清過的顯示內容。看不懂的 block 或形狀不合 → null（不跳框） */
export function parseView(raw) {
  try {
    const v = fields(raw, ['title', 'action', 'lead', 'account', 'blocks', 'quote']);
    const view = {
      title: label(v.title), action: label(v.action), lead: label(v.lead),
      account: account(v.account), blocks: list(v.blocks, block), quote: quote(v.quote), hidden: hasUnseen(raw),
    };
    return view.blocks.length === 0 && view.quote === null ? null : view;
  } catch (e) {
    if (e instanceof BadView) return null;
    throw e;
  }
}
