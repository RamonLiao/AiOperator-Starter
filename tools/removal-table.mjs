// 說明文件的產生器：能力對照與移除.md、README〈先看這裡〉。內容全部從 tools/features/*.mjs 來，
// 不手寫能力清單；移除某個描述檔後重新產生（npm run demo:generate），文件就不再提到那個能力。
import { META, NEEDS, featureFiles } from './lib.mjs';
import { NEED_FRONTEND_FILES, NEED_DEPS } from './pick.mjs';

export const README_START = '<!-- demo:start -->';
export const README_END = '<!-- demo:end -->';
const FLOW_URL = 'https://testaierp.tw66.com.tw/documents/platform-flow.html';
const LINE_NOTE = '這份沒有附 LINE 範例。';
const DOMAIN_NAMES = { 'tdx.transportdata.tw': 'TDX' };
const NUM = ['零', '一', '兩', '三', '四', '五', '六', '七', '八', '九'];

const uniq = (arr) => [...new Set(arr)];
const c = (s) => '`' + s + '`';
const cell = (s) => String(s).replace(/\|/g, '\\|').replace(/\n/g, ' ');
const list = (arr) => (arr.length ? arr.map(c).join('、') : '無');
const count = (n) => (n < 10 ? NUM[n] : String(n));

// 每個共用模組各自帶的檔案（相對 platform_demo/）
function needFiles(n) {
  const base = n === 'uncertain_write' ? [] : ['backend/' + n + '.py', 'tests/test_' + n + '.py'];
  return [...base, ...(NEED_FRONTEND_FILES[n] ?? [])];
}


// 殘留檢查：用被移除能力的代號、API 路徑、權限、網域、環境變數、名稱找殘留。-F（固定字串）免跳脫、-e 可接多條、不含 | 所以能放進表格
export function residueCommand(f) {
  const toks = uniq([f.id, ...f.endpoints.map((e) => e.path), ...f.google_scopes, ...f.network_allow, ...f.env.map((v) => v.name), f.label]);
  for (const t of toks) if (t.includes("'")) throw new Error('能力 ' + f.id + ' 的殘留關鍵字含單引號，指令無法安全引用：' + t);
  return 'grep -rniIF --exclude-dir=node_modules --exclude-dir=.venv ' + toks.map((t) => "-e '" + t + "'").join(' ') + ' .';
}

// 共用模組檔案仍被其他能力使用時會保留，但裡面有逐能力列出的項目（相對 platform_demo/）
const NEED_RESIDUE = {
  cap: {
    files: ['backend/cap.py', 'tests/test_cap.py'],
    text: '`backend/cap.py`（開頭說明裡的能力代號、`LABELS` 的該列、`_fail` 裡針對該能力的判斷）與 `tests/test_cap.py`（搜尋該能力代號：參數清單裡的項目刪掉；拿它當預設範例的呼叫換成留下的其他能力）',
  },
};

function removalSteps(features) {
  const steps = [
    ['刪專屬檔', '刪下表「檔案」列的三項（後端、前端資料夾、測試）'],
    ['改 `backend/router.py`', '刪 `from . import f_<能力>` 那一行'],
    ['改 `frontend/registry.ts`', '刪該能力的 `import` 與 `panels` 裡的那一列；分頁沒有任何能力時，連分頁一起刪'],
    ['改 `ops.yaml`', '刪「API」列的端點，與它們上一行的 `# <能力名稱>` 註解；Google 權限只在沒有其他能力用到時才從 `google_scopes` 刪'],
    ['改 `manifest.yaml`', '「對外網域」列的網域只在沒有其他能力用到時才從 `network.allow` 刪；清單空了就整段 `network:` 刪掉'],
    ['改 `env.example`', '刪「環境變數」列的變數與它上一行的說明'],
    ['改 `SKILL.md`（三處）', '「## 做什麼」刪該能力的那一條；「## API（共 N 支）」刪「API」列的端點那幾列，並把 N 改成剩下的支數；「## 各能力的說明」刪 `### <能力名稱>` 整段'],
    ['改 `docs/使用者說明.md`', '刪 `## <能力名稱>（<分頁>）` 整段'],
    ['改 `CHANGELOG.md`', '1.1.0 的「首版：把平台能力各示範一次（……）」括號裡，刪該能力的名稱（連同一個頓號）'],
  ];
  const first = features[0];
  const title = String(first.schema.request.title ?? '').replace(/ 請求$/, '');
  steps.push(['改 `schemas/request.json`、`schemas/response.json`', '這兩個檔是打包必要檔，目前描述 `' + title + '`（' + c(first.id) + ' 的端點）；只有移除 ' + c(first.id) + ' 時才需要動，換成你留下的某個端點的請求與回應格式']);
  const need = features.some((f) => f.needs.includes('cap')) ? NEED_RESIDUE.cap : null;
  if (need) steps.push(['清共用模組裡的該能力項目', '共用模組還有其他能力在用時，檔案保留，但裡面屬於被移除能力的項目要刪：' + need.text]);
  steps.push(['清共用模組', '沒有任何能力用到某個共用模組時，刪它的檔案（見最後一節）']);
  steps.push(['檢查殘留', '在項目資料夾執行該能力段落「殘留檢查」那一列的指令（一次移除多個能力時，把各條指令的 `-e` 接在同一條 grep 後面）。命中處回頭照上面的步驟改；這些是通用範例字樣，可以留：其他能力的段落與測試裡順帶提到的名稱、註解舉例用的「寄信」「傳訊息」、`fetch(` 這類 JavaScript 呼叫、字裡剛好含代號的詞（例如 `places` 命中 `replaces`）、Google 官方網址、共用層的錯誤訊息與權限說明（`drive.file`、「雲端硬碟空間不足」、`google_scopes` 等）。指令只用 `grep -F`，macOS 與 Linux 都能跑，已排除 `node_modules` 與 `.venv`']);
  return steps;
}

export function renderRemovalDoc(features) {
  const lines = [
    '# 能力對照與移除',
    '',
    '<!-- 此檔由 tools/generate.mjs 產生，請勿手改；改 tools/features/ 後執行 npm run demo:generate。 -->',
    '',
    '這份文件有兩個用途：一是列出每種能力用到的檔案、API、Google 權限、對外網域與環境變數，想手動移除某個能力時照表刪檔、改設定；二是說明每種能力哪些在本機預覽驗、哪些須在測試機驗。',
    '',
    '多數情況用 `npm run pick -- <代號> --with <能力,能力>` 比較快：它依你挑的能力重新產生設定，也會移除不需要的共用模組。這份表給已經挑出項目、想再拿掉一個能力的人。',
    '',
    '## 哪些在本機預覽驗，哪些須在測試機驗',
    '',
    '平台能力的金鑰（`OPENAI_API_KEY`、`BRAVE_API_KEY`、`GOOGLE_PLACES_API_KEY`）填在項目資料夾的 `cap.local.env`，不是 `env.local`。',
    '',
    '| 能力 | 本機預覽 | 須在測試機驗 |',
    '|---|---|---|',
    ...features.map((f) => '| ' + cell(f.label) + ' | ' + cell(f.local.preview) + ' | ' + cell(f.local.test) + ' |'),
    '',
    '## 移除一個能力的步驟',
    '',
    '路徑相對項目資料夾。',
    '',
    '| 步驟 | 做法 |',
    '|---|---|',
    ...removalSteps(features).map(([t, d], i) => '| ' + (i + 1) + ' ' + t + ' | ' + d + ' |'),
    '',
    '改完執行 `npm run test -- <代號>`，再執行 `npm run pack -- <代號>`。',
    '',
    '## 各能力',
  ];
  for (const f of features) {
    lines.push(
      '',
      '### ' + c(f.id) + '　' + f.label + '（分頁：' + f.tab + '）',
      '',
      '| 項目 | 內容 |',
      '|---|---|',
      '| 檔案 | ' + cell(featureFiles(f.id).map(c).join('、')) + ' |',
      '| API | ' + cell(f.endpoints.map((e) => c(e.method + ' ' + e.path) + '（' + e.kind + '）').join('、')) + ' |',
      '| Google 權限 | ' + cell(list(f.google_scopes)) + ' |',
      '| 對外網域 | ' + cell(list(f.network_allow)) + ' |',
      '| 環境變數 | ' + cell(list(f.env.map((v) => v.name))) + ' |',
      '| 共用模組 | ' + cell(list(f.needs)) + ' |',
      '| 殘留檢查 | ' + cell(c(residueCommand(f))) + ' |',
    );
  }
  lines.push('', '## 共用模組', '', '沒有任何能力列出該模組時，可以刪它的檔案。', '', '| 模組 | 檔案 | 目前用到的能力 |', '|---|---|---|');
  for (const n of NEEDS) {
    const files = needFiles(n);
    if (!files.length) continue;
    const users = features.filter((f) => f.needs.includes(n) || f.needs.some((m) => (NEED_DEPS[m] ?? []).includes(n)));
    lines.push('| ' + c(n) + ' | ' + cell(files.map(c).join('、')) + ' | ' + cell(users.length ? users.map((f) => c(f.id)).join('、') : '無') + ' |');
  }
  return lines.join('\n') + '\n';
}

export function renderReadmeBlock(features, { code, display_name }) {
  const scopes = uniq(features.flatMap((f) => f.google_scopes));
  const hosts = uniq(features.flatMap((f) => f.network_allow));
  const domains = [...(scopes.length ? ['Google'] : []), ...hosts.map((h) => DOMAIN_NAMES[h] ?? h)];
  const hasLine = features.some((f) => f.id === 'line');
  const names = (kind) => features.filter((f) => f.local.kind === kind).map((f) => f.label).join('、');
  const getEp = features.flatMap((f) => f.endpoints).find((e) => e.method === 'GET');
  const L = [
    '## 先看這裡',
    '',
    '### 這包是什麼',
    '',
    c(code) + '（' + display_name + '）把平台的 ' + features.length + ' 種能力各做一個例子。它是示範，整包不能直接上傳，代號 ' + c(code) + ' 也不能拿去上架。',
    '',
    '### 兩種開工方式',
    '',
    '- 用到平台能力、Google、LINE、外部服務：`npm run pick -- <代號> --with <能力,能力>`，從 ' + c(code) + ' 挑出需要的能力。',
    '- 從最小範例開始：`npm run new -- <代號>`，複製 `daily_note`（每日筆記，只用到資料存放與文字生成（LLM））。',
    '',
    '做好後用 `npm run pack -- <代號>` 打成 zip，上傳的是這個 zip。',
    '',
    '### 安裝與預覽',
    '',
    '```bash',
    'npm install',
    'npm run preview -- ' + code,
    '```',
    '',
    '打開 <http://localhost:5170>。第一次會安裝前端套件並建立 Python 環境，要等一下。',
    '',
    '本機預覽時想用 curl 直接試 API，要帶標頭 `X-Aiop-Frame: 1`，否則回 403「請從工具頁操作」（也不要帶其他網站的 `Origin`）' + (getEp ? '；例：`curl -H \'X-Aiop-Frame: 1\' http://localhost:5170/v1/vendor/' + code + getEp.path + '`。' : '。'),
    '',
    '### 挑能力做自己的項目',
    '',
    '```bash',
    'npm run pick -- --list',
    'npm run pick -- my_item --with ' + (features.slice(0, 2).map((f) => f.id).join(',') || 'states'),
    'npm run preview -- my_item',
    '```',
    '',
    '- `npm run pick` 只留你挑的能力，權限、網域、環境變數也只留對應的部分。',
    '- 挑出的項目附的是示範截圖（`docs/screenshots/`），上架前須換成自己項目的畫面。',
    '- 想手動移除某個能力，照 [能力對照與移除.md](能力對照與移除.md)。',
    '',
    '### 測試與打包',
    '',
    '```bash',
    'npm run test -- my_item',
    'npm run pack -- my_item',
    '```',
    '',
    '`npm run pack` 產出的 zip（`<代號>-<版本>.zip`）放在你執行指令的資料夾，也就是工作區根目錄，不在項目資料夾裡。',
    '',
    '### 上傳 AiHub',
    '',
    '步驟見文件站〈上架流程（部署在平台）〉：' + FLOW_URL,
    '',
    '上傳前：',
    '',
    '- 項目代號全平台唯一，不能用 ' + c(code) + '。',
    '- `manifest.yaml` 的 `display_name`、`short_desc`、`domain`、`subdomain`、`pain`、`vendor`、`contact` 是示範值，須改成自己的。',
    '- 環境變數須在部署前填好（`env.example` 列出有哪些）。上架後要改環境變數，就得加版號（`manifest.yaml` 的 `version`），重新走一次上架。',
  ];
  if (scopes.length) L.push('- ' + count(scopes.length) + '種 Google 權限是整包授權，你的項目只留用得到的。');
  if (scopes.includes('drive.file')) L.push('- `drive.file` 以整個平台為單位，程式加的標記只用來篩選，不是安全隔離。');
  if (domains.length) L.push('- 上傳 AiHub 後的掃描會出現「程式中出現外部網域」警告（' + domains.join('、') + '），不影響結果；本機打包不會出現，沒用到這些服務的項目也不會有。');
  if (!hasLine) L.push('- ' + LINE_NOTE);
  const parts = [];
  if (names('full')) parts.push('本機完整可試：' + names('full'));
  if (names('fake')) parts.push('沒填金鑰時用假資料（金鑰填在項目資料夾的 `cap.local.env`，不是 `env.local`）：' + names('fake'));
  if (names('remote')) parts.push('須在測試機驗：' + names('remote') + '（本機沒填自己的金鑰或 token 時連不到真服務）');
  L.push('', '本機與測試機各驗什麼，逐項見 [能力對照與移除.md](能力對照與移除.md)：', '', ...parts.map((x) => '- ' + x));
  return L.join('\n') + '\n';
}

// 把 inner 寫進 text 的 README_START／README_END 之間；標記以外的原文不動。name 只用在錯誤訊息
export function applyBlock(text, inner, name) {
  const s = text.indexOf(README_START);
  const e = text.indexOf(README_END);
  if (s < 0 || e < 0 || e < s || text.indexOf(README_START, s + 1) >= 0 || text.indexOf(README_END, e + 1) >= 0) {
    throw new Error(name + ' 要有且只有一組 ' + README_START + '／' + README_END + ' 標記（開始在前、結束在後）');
  }
  return text.slice(0, s + README_START.length) + '\n' + inner.replace(/\n*$/, '\n') + text.slice(e);
}

export const applyReadmeBlock = (readme, inner) => applyBlock(readme, inner, 'README.md');

// 取出標記之間的內容（沒有標記回 null）
export function blockOf(text) {
  const s = text.indexOf(README_START);
  const e = text.indexOf(README_END);
  return s >= 0 && e > s ? text.slice(s + README_START.length, e) : null;
}

// platform_demo/CHANGELOG.md 「首版」那一節（1.1.0）的能力清單：從描述檔來，拿掉某個能力後重新產生就一致
export function renderChangelogBlock(features) {
  return '- 首版：把平台能力各示範一次（' + features.map((f) => f.label).join('、') + '），可用 `npm run pick` 挑出需要的能力做成自己的項目。\n';
}
