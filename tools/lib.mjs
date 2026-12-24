// 能力描述檔 → 共用檔。所有共用檔（ops.yaml、manifest.yaml、router.py、registry.ts…）都由這裡產生，
// 不要手改 platform_demo 底下的共用檔；改 tools/features/<id>.mjs 後執行 npm run demo:generate。
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

// 目前版本的唯一來源：產生器、manifest 與 CHANGELOG 最新一節的標題都引用這裡（frontend/package.json 與 package-lock.json 要手動跟著改，維護端的版本一致性測試會比對）
export const META = { code: 'platform_demo', version: '1.3.0', display_name: '平台能力示範' };

// 分頁順序（畫面與 ops.yaml 的先後都照這個）
export const TAB_ORDER = ['資料存放', '檔案存放', '平台能力', 'Google', 'LINE', '外部服務', '下載與狀態'];

export const NEEDS = ['kv', 'cap', 'google_api', 'uncertain_write']; // 前三個各自對應 backend/<名>.py；uncertain_write 只有前端檔（見 pick.mjs）
const METHODS = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'];
const KINDS = ['read', 'write', 'paid'];
const ID_RE = /^[a-z][a-z0-9]*$/;

const fail = (id, msg) => { throw new Error('能力描述檔 ' + id + '：' + msg); };

function str(f, key) {
  if (typeof f[key] !== 'string' || f[key].trim() === '') fail(f.id, '缺少文字欄位 ' + key);
}
function list(f, key) {
  if (!Array.isArray(f[key])) fail(f.id, '欄位 ' + key + ' 須為陣列');
}

export function validateFeature(f) {
  if (!f || typeof f !== 'object') throw new Error('能力描述檔不是物件');
  if (typeof f.id !== 'string' || !ID_RE.test(f.id)) throw new Error('能力描述檔的 id 不合規則：' + f.id);
  for (const k of ['tab', 'label', 'summary', 'skill', 'guide']) str(f, k);
  if (!TAB_ORDER.includes(f.tab)) fail(f.id, 'tab「' + f.tab + '」不在 TAB_ORDER 內');
  for (const k of ['needs', 'endpoints', 'google_scopes', 'network_allow', 'env']) list(f, k);
  for (const n of f.needs) if (!NEEDS.includes(n)) fail(f.id, 'needs 只能是 ' + NEEDS.join('、') + '，收到 ' + n);
  if (f.endpoints.length === 0) fail(f.id, 'endpoints 不能是空的');
  for (const e of f.endpoints) {
    if (!METHODS.includes(e.method)) fail(f.id, 'endpoint method 不合規則：' + e.method);
    if (typeof e.path !== 'string' || !e.path.startsWith('/')) fail(f.id, 'endpoint path 須以 / 開頭：' + e.path);
    if (!KINDS.includes(e.kind)) fail(f.id, 'endpoint kind 不合規則：' + e.kind);
    const fees = [e.points, e.est_usd].filter((v) => v !== undefined);
    if (e.kind === 'paid' && (fees.length !== 1 || typeof fees[0] !== 'number')) fail(f.id, 'paid 端點 ' + e.path + ' 須有數字 points 或 est_usd（二選一）');
    if (e.kind !== 'paid' && (fees.length || e.cap_est_usd !== undefined)) fail(f.id, '只有 paid 端點可以帶 points／est_usd／cap_est_usd：' + e.path);
  }
  for (const v of f.env) if (!v || typeof v.name !== 'string' || typeof v.note !== 'string') fail(f.id, 'env 每筆須有 name 與 note');
  if (!f.local || !['full', 'fake', 'remote'].includes(f.local.kind) || typeof f.local.preview !== 'string' || !f.local.preview.trim() || typeof f.local.test !== 'string' || !f.local.test.trim()) fail(f.id, '缺少 local.kind（full、fake、remote 其一）、local.preview、local.test（本機預覽與測試機各自要驗什麼）');
  if (f.tab_note !== undefined && (typeof f.tab_note !== 'string' || f.tab_note.trim() === '')) fail(f.id, 'tab_note 要是非空文字（分頁最上方的說明）');
  if (!f.schema || typeof f.schema.request !== 'object' || typeof f.schema.response !== 'object') fail(f.id, '缺少 schema.request／schema.response');
}

// 讀 <root>/tools/features/*.mjs；依 TAB_ORDER 再依 id 排序。回傳 Promise（動態 import 是非同步的）。
export async function loadFeatures(root) {
  const dir = path.join(root, 'tools', 'features');
  const names = fs.readdirSync(dir).filter((n) => n.endsWith('.mjs')).sort();
  const out = [];
  for (const n of names) {
    const mod = await import(pathToFileURL(path.join(dir, n)).href);
    const f = mod.default;
    validateFeature(f);
    if (n !== f.id + '.mjs') fail(f.id, '檔名須是 ' + f.id + '.mjs');
    out.push(f);
  }
  const ids = new Set(out.map((f) => f.id));
  if (ids.size !== out.length) throw new Error('能力 id 重複');
  return out.sort((a, b) => TAB_ORDER.indexOf(a.tab) - TAB_ORDER.indexOf(b.tab) || (a.id < b.id ? -1 : 1));
}

// 一個能力專屬的檔案（相對 platform_demo/；資料夾以 / 結尾）
export function featureFiles(id) {
  return ['backend/f_' + id + '.py', 'frontend/features/' + id + '/', 'tests/test_' + id + '.py'];
}

const MANIFEST_TEXT = {
  domain: '辦公與行政',
  subdomain: '表單與跨系統流程',
  short_desc: '示範平台各項能力怎麼用，可挑出需要的做成自己的項目',
  pain: '不知道平台有哪些能力、各自怎麼接，上手前要翻遍文件',
};

const uniq = (arr) => [...new Set(arr)];
const connList = (c) => (c === undefined ? [] : Array.isArray(c) ? c : [c]);

function endpointLine(e) {
  const parts = ['method: ' + e.method, 'path: ' + e.path, 'kind: ' + e.kind];
  const conn = connList(e.conn);
  if (conn.length) parts.push('conn: ' + (conn.length === 1 ? conn[0] : '[' + conn.join(', ') + ']'));
  if (e.points !== undefined) parts.push('points: ' + e.points);
  if (e.est_usd !== undefined) parts.push('est_usd: ' + e.est_usd);
  if (e.cap_est_usd !== undefined) parts.push('cap_est_usd: ' + e.cap_est_usd);
  return '  - { ' + parts.join(', ') + ' }';
}

function renderOps(features, code) {
  const lines = ['prefix: /v1/vendor/' + code, 'endpoints:'];
  for (const f of features) {
    lines.push('  # ' + f.label);
    for (const e of f.endpoints) lines.push(endpointLine(e));
  }
  const scopes = uniq(features.flatMap((f) => f.google_scopes));
  if (scopes.length) {
    lines.push('# Google 權限：只列有用到的；權限是整包授權，不分端點');
    lines.push('google_scopes:');
    for (const s of scopes) lines.push('  - ' + s);
  }
  return lines.join('\n') + '\n';
}

function renderManifest(features, { code, version, display_name }) {
  const lines = [
    'name: ' + code,
    'version: ' + version,
    'display_name: ' + display_name,
    'domain: ' + MANIFEST_TEXT.domain,
    'subdomain: ' + MANIFEST_TEXT.subdomain,
    'short_desc: ' + MANIFEST_TEXT.short_desc,
    'pain: ' + MANIFEST_TEXT.pain,
    'vendor: example-studio',
    'contact: dev@example.com',
    'shell: "1"',
  ];
  const allow = uniq(features.flatMap((f) => f.network_allow));
  if (allow.length) {
    lines.push('network:', '  allow:');
    for (const h of allow) lines.push('    - ' + h);
  }
  return lines.join('\n') + '\n';
}

function renderEnv(features) {
  const vars = features.flatMap((f) => f.env);
  if (!vars.length) {
    return '# 這個項目不需要任何環境變數：平台能力與各種連線都由平台處理，不自帶金鑰。\n'
      + '# 平台會注入 AIP_ITEM 與 AIP_CALLBACK_URL，不必列在這裡。\n';
  }
  const lines = ['# 平台會注入 AIP_ITEM 與 AIP_CALLBACK_URL，不必列在這裡。', '# 複製成 env.local 後填入實際值（env.local 不會被打包）。'];
  for (const v of vars) lines.push('', '# ' + v.note, v.name + '=');
  return lines.join('\n') + '\n';
}

const q = (s) => "'" + s + "'";
const qs = (s) => "'" + s.replace(/\\/g, '\\\\').replace(/'/g, "\\'") + "'"; // 內文可能有單引號或反斜線
const ident = (id) => id[0].toUpperCase() + id.slice(1) + 'Panel';

function renderRouter(features) {
  const lines = [
    '"""共用 router：只負責匯入各能力檔。路由由各能力檔用 @router.<方法>("/字面路徑") 登記。',
    '',
    '此檔由 tools/generate.mjs 產生，請勿手改；要增減能力請改 tools/features/ 後執行 npm run demo:generate。',
    '"""',
    'from .base import router',
  ];
  for (const f of features) lines.push('from . import f_' + f.id + '  # noqa: F401');
  lines.push('', '__all__ = ["router"]');
  return lines.join('\n') + '\n';
}

function renderRegistry(features) {
  const lines = ['// 此檔由 tools/generate.mjs 產生，請勿手改；要增減能力請改 tools/features/ 後執行 npm run demo:generate。', "import type { FC } from 'react'"];
  for (const f of features) lines.push('import ' + ident(f.id) + " from './features/" + f.id + "/Panel'");
  lines.push('', 'export type PanelDef = { id: string; label: string; Panel: FC<{ locked: boolean }> }', 'export type TabDef = { tab: string; note?: string; panels: PanelDef[] }', '');
  lines.push('export const TABS: TabDef[] = [');
  const tabs = uniq(features.map((f) => f.tab));
  for (const t of tabs) {
    lines.push('  {', '    tab: ' + q(t) + ',');
    // 分頁最上方的說明：由該分頁裡挑到的能力帶來；同一分頁的說明要一致，分頁沒有任何能力就不會出現
    const notes = uniq(features.filter((x) => x.tab === t && x.tab_note).map((x) => x.tab_note));
    if (notes.length > 1) throw new Error('分頁「' + t + '」的 tab_note 在各能力描述檔不一致');
    if (notes.length === 1) lines.push('    note: ' + qs(notes[0]) + ',');
    lines.push('    panels: [');
    for (const f of features.filter((x) => x.tab === t)) {
      lines.push('      { id: ' + q(f.id) + ', label: ' + q(f.label) + ', Panel: ' + ident(f.id) + ' },');
    }
    lines.push('    ],', '  },');
  }
  lines.push(']');
  return lines.join('\n') + '\n';
}

function renderSkill(features, { code, display_name }) {
  const eps = features.flatMap((f) => f.endpoints.map((e) => ({ f, e })));
  const lines = [
    '---',
    'name: ' + code,
    'description: ' + MANIFEST_TEXT.short_desc,
    '---',
    '',
    '# ' + display_name,
    '',
    '## 做什麼',
    '',
    ...features.map((f) => '- ' + f.summary),
    '',
    '## API（共 ' + eps.length + ' 支）',
    '',
    '| 端點 | 類型 | 能力 |',
    '|---|---|---|',
    ...eps.map(({ f, e }) => '| `' + e.method + ' ' + e.path + '` | `' + e.kind + '` | ' + f.label + ' |'),
    '',
    '## 各能力的說明',
  ];
  for (const f of features) lines.push('', '### ' + f.label, '', f.skill.trim());
  return lines.join('\n') + '\n';
}

function renderGuide(features, { display_name }) {
  const lines = ['# ' + display_name, '', '這個項目把平台的能力各示範一次。每個分頁是一種能力，按步驟操作即可。'];
  for (const f of features) lines.push('', '## ' + f.label + '（' + f.tab + '）', '', f.guide.trim());
  return lines.join('\n') + '\n';
}

// features：loadFeatures 的結果（至少一個）。回傳 { 相對 platform_demo/ 的路徑: 文字 }
export function renderShared(features, meta) {
  if (!Array.isArray(features) || features.length === 0) throw new Error('至少要有一個能力才能產生共用檔');
  for (const k of ['code', 'version', 'display_name']) {
    if (typeof meta?.[k] !== 'string' || !meta[k]) throw new Error('renderShared 缺少 ' + k);
  }
  features.forEach(validateFeature);
  const out = {
    'ops.yaml': renderOps(features, meta.code),
    'manifest.yaml': renderManifest(features, meta),
    'env.example': renderEnv(features),
    'backend/router.py': renderRouter(features),
    'frontend/registry.ts': renderRegistry(features),
    'SKILL.md': renderSkill(features, meta),
    'docs/使用者說明.md': renderGuide(features, meta),
    'schemas/request.json': JSON.stringify(features[0].schema.request, null, 2) + '\n',
    'schemas/response.json': JSON.stringify(features[0].schema.response, null, 2) + '\n',
  };
  for (const [name, text] of Object.entries(out)) {
    if (/undefined/.test(text)) throw new Error('產生的 ' + name + ' 含有 undefined，描述檔欄位不完整');
  }
  return out;
}
