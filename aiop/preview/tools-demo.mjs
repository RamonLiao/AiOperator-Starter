// 本機預覽的假平台工具：讀通訊錄、存通訊錄、讀名片照片用固定的示範資料；其餘工具列得出來，呼叫回 demo_only。
// 定義（名稱、參數、是否要確認）讀 ../platform-tools.json，和平台同一份。
import fs from 'node:fs';

export const DEMO = '示範資料';
// demo_only 只有本機會回，平台沒有這個代碼
export const DEMO_ONLY = { ok: false, error: { code: 'demo_only', message: '本機預覽沒有這個工具的示範資料（示範資料）；要在平台的測試機上才能實際呼叫' } };

export function loadCatalog() {
  return JSON.parse(fs.readFileSync(new URL('../platform-tools.json', import.meta.url), 'utf8'));
}

const COLUMNS = ['姓名', '公司', '職稱', '電話', '電子郵件', '地址', '網站', '統編', '備註'];
export const HEADERS = [...COLUMNS, '標籤', '分類', '拜訪狀態', '登錄時間'];
const LOGGED_AT = '登錄時間';
const MAX_CARDS = 200;
const MAX_CELL = 2000;
export const MAX_FILES = 30;
export const MAX_PHOTO_BYTES = 10_000_000;
// 示範用的固定數字；實際扣點由平台依用量決定
const DEMO_POINTS_PER_PHOTO = 1;

const SEED = [
  { 姓名: '示範・王小明', 公司: '示範科技股份有限公司', 職稱: '業務經理', 電話: '02-1234-5678', 電子郵件: 'ming@example.com', 備註: DEMO, 登錄時間: '2026-01-05 10:00' },
  { 姓名: '示範・陳小美', 公司: '示範設計工作室', 職稱: '設計總監', 電話: '04-2345-6789', 電子郵件: 'mei@example.com', 備註: DEMO, 登錄時間: '2026-01-06 15:30' },
];
const PHOTO_CARD = { 姓名: '示範・林大華', 公司: '示範貿易有限公司', 職稱: '採購', 電話: '07-345-6789', 電子郵件: 'hua@example.com', 地址: '示範市示範路 1 號', 網站: 'example.com', 統編: '00000000', 備註: DEMO };

const done = (text) => ({ status: 'done', text }); // 要確認的工具執行後的摘要（同平台）

/** 開單前就被擋下（同平台：200 {ok:false}，不開單） */
export class Refuse extends Error {
  constructor(code, message) { super(message); this.code = code; }
}

const own = (o, k) => Object.prototype.hasOwnProperty.call(o, k);
const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

/** 參數定義用到的 JSON Schema 子集；不合回一句話，合回 null */
export function checkSchema(schema, v, at = 'args') {
  const type = schema.type;
  if (type === 'object') {
    if (!isObj(v)) return at + ' 要是物件';
    for (const k of schema.required ?? []) if (!own(v, k)) return at + ' 缺少 ' + k;
    for (const [k, x] of Object.entries(v)) {
      const sub = own(schema.properties ?? {}, k) ? schema.properties[k] : schema.additionalProperties;
      if (sub === false) return at + ' 不認得 ' + k.slice(0, 40);
      const bad = isObj(sub) ? checkSchema(sub, x, at + '.' + k.slice(0, 40)) : null;
      if (bad) return bad;
    }
  } else if (type === 'array') {
    if (!Array.isArray(v)) return at + ' 要是清單';
    for (let i = 0; schema.items && i < v.length; i++) {
      const bad = checkSchema(schema.items, v[i], at + '.' + i);
      if (bad) return bad;
    }
  } else if (type === 'string' && typeof v !== 'string') return at + ' 要是文字';
  else if (type === 'integer' && !Number.isInteger(v)) return at + ' 要是整數';
  else if (type === 'boolean' && typeof v !== 'boolean') return at + ' 要是 true 或 false';
  return null;
}

const clean = (v) => String(v).replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\uFFFE\uFFFF]/g, '').trim().slice(0, MAX_CELL).trimEnd();

function unknown(given, allowed) {
  const bad = Object.keys(given).filter((k) => !allowed.includes(k)).map((k) => k.slice(0, 40));
  if (bad.length) throw new Refuse('invalid_args', '不認得的欄位：' + bad.slice(0, 10).join('、'));
}

/** 每次啟動預覽一份：存進去的名片在本次預覽期間讀得到，重啟就回到初始資料 */
export function createDemo({ companyAdmin = false, now = () => new Date() } = {}) {
  const rows = SEED.map((r) => ({ ...r }));
  const stamp = () => new Date(now()).toLocaleString('sv-SE', { timeZone: 'Asia/Taipei' }).slice(0, 16);
  const book = (owner = '') => ({
    title: '名片通訊錄', storage: 'aws', owner, editable: owner === '', can_view_all: companyAdmin,
    headers: HEADERS, demo: DEMO,
    rows: rows.map((r, i) => ({ ...Object.fromEntries(HEADERS.map((h) => [h, r[h] ?? ''])), _row: i + 2 })),
  });

  return {
    aip_card_list: {
      run: (args) => book(args.owner ?? ''),
    },
    aip_card_append: {
      // 回 { view, payload }：確認框顯示的就是之後真正會寫進去的值
      plan(args) {
        const { cards } = args;
        if (cards.length > MAX_CARDS) throw new Refuse('too_many_rows', '一次最多存 200 張名片，請分批');
        const list = cards.map((card) => {
          unknown(card, ['values']);
          const values = card.values ?? {};
          unknown(values, HEADERS);
          return Object.fromEntries(HEADERS.filter((h) => h !== LOGGED_AT && own(values, h)).map((h) => [h, clean(values[h])]));
        }).filter((c) => Object.values(c).some(Boolean));
        if (!list.length) throw new Refuse('nothing_to_do', '沒有可以存的名片');
        const items = list.map((c, i) => ({
          heading: c['姓名'] || c['公司'] || `第 ${i + 1} 張`, tags: [],
          fields: HEADERS.filter((h) => c[h]).map((h) => [h, c[h]]), body: null,
        }));
        return {
          view: {
            title: '確認存進通訊錄', action: '確認存入', lead: `要把 ${list.length} 張名片存進你的通訊錄`, account: null,
            blocks: [{ type: 'records', items }, { type: 'note', text: '登錄時間會填入存入當下的時間' }], quote: null,
          },
          payload: list,
        };
      },
      // 同平台：只回新增的那幾列
      run(list) {
        const at = stamp();
        rows.push(...list.map((c) => ({ ...c, [LOGGED_AT]: at })));
        return { added: list.length, rows: book().rows.slice(-list.length), demo: DEMO };
      },
      summary: (data) => done(`已存 ${data.added} 張`),
    },
    aip_card_read_photos: {
      remember: true,
      plan(args, files) {
        if (files.length > MAX_FILES) throw new Refuse('invalid_args', `一次最多 ${MAX_FILES} 張`);
        return {
          view: {
            title: '確認讀取名片照片', action: '確認讀取', lead: `要讀 ${files.length} 張名片照片`, account: null, blocks: [],
            quote: { points: files.length * DEMO_POINTS_PER_PHOTO, approx: true },
          },
          payload: files.length,
        };
      },
      run: (count) => ({ cards: Array.from({ length: count }, () => ({ ...PHOTO_CARD })), demo: DEMO }),
      // 示範資料每張都讀得出來；部分讀到、讀不到要用假回應寫測試
      summary: (data) => done(`讀到 ${data.cards.length}／${data.cards.length} 張`),
    },
  };
}
