// JSON → markdown 能力表片段：node gen-cap-docs.mjs [out.md]（無參數寫 stdout）。
import fs from 'node:fs';
import { pathToFileURL } from 'node:url';
import { loadCapabilities } from './capabilities.mjs';

const KIND_ORDER = ['search', 'places', 'fetch', 'llm', 'ocr'];

function size(n) {
  if (n >= 1024 * 1024) return `${(n / 1024 / 1024).toFixed(1)} MiB`;
  return `${Math.round(n / 1024)} KiB`;
}

function price(caps, kind) {
  const p = caps.prices;
  if (kind === 'search') return `US$${p.search_per_call}／次`;
  if (kind === 'places') return `US$${p.places_per_call}／次`;
  if (kind === 'fetch') return '不計價（只計次）';
  if (kind === 'llm') return '依實際 token（見下方單價）';
  return `依實際 token；逾時單頁上限 US$${caps.ocr.page_cap_usd}`;
}

export function renderCapDocs(caps) {
  const kinds = KIND_ORDER.filter((k) => caps.kinds[k]);
  const L = caps.limits;
  const out = [];
  out.push('### 平台能力端點', '');
  out.push('廠商以 `${AIP_CALLBACK_URL}' + caps.callback.cap_path + '` 呼叫（POST、JSON），帶標頭 `' + caps.callback.token_header + '`；只能在 paid 端點處理請求期間使用。', '');
  out.push('| 能力 | 端點 | body 上限 | 每次請求次數 (call_limit) | 計費 |', '|---|---|---|---|---|');
  for (const k of kinds) {
    const s = caps.kinds[k];
    out.push(`| \`${k}\` | \`${caps.callback.cap_path.replace('{kind}', k)}\` | ${size(s.max_body)} | ${s.call_limit} | ${price(caps, k)} |`);
  }
  out.push('');
  out.push('### 欄位', '');
  for (const k of kinds) {
    out.push(`**${k}**`, '');
    out.push('| 欄位 | 型別 | 必填 | 限制 |', '|---|---|---|---|');
    const rows = (fields, prefix = '') => {
      for (const [name, f] of Object.entries(fields)) {
        const lim = [];
        if (f.min !== undefined) lim.push(`≥${f.min}`);
        if (f.max !== undefined) lim.push(`≤${f.max}`);
        if (f.min_length !== undefined) lim.push(`長度≥${f.min_length}`);
        if (f.max_length !== undefined) lim.push(`長度≤${f.max_length}`);
        if (f.enum) lim.push(f.enum.join('｜'));
        if (f.default !== undefined) lim.push(`預設 ${JSON.stringify(f.default)}`);
        out.push(`| \`${prefix}${name}\` | ${f.type} | ${f.required ? '是' : '否'} | ${lim.join('，') || '—'} |`);
        if (f.items) rows(f.items, `${prefix}${name}[].`);
      }
    };
    rows(caps.kinds[k].fields);
    out.push('');
  }
  out.push('### 錯誤碼', '');
  out.push('回應一律 `{"error": "<code>"}`。處理順序：' + caps.order.join(' → ') + '。', '');
  out.push('| 能力 | 錯誤 (HTTP code) |', '|---|---|');
  for (const k of kinds) {
    out.push(`| \`${k}\` | ${caps.kinds[k].errors.map(([s, c]) => `${s} \`${c}\``).join('、')} |`);
  }
  out.push('');
  out.push('### 限制與計費', '');
  out.push(`- 同一請求同時進行中的呼叫上限 ${L.max_inflight}；單次請求花費上限 US$${L.hard_usd_per_request}；每日（${L.daily_tz}）上限 US$${L.daily_usd}（測試帳號 US$${L.daily_usd_test}）。`);
  out.push(`- 一般請求總時限 ${L.timeout_sec} 秒；宣告 \`cap_est_usd\` 的端點放寬為 ${L.timeout_sec_with_cap_est} 秒；請求結束後最多等 ${L.drain_sec} 秒讓進行中的呼叫收尾；回呼連線靜默上限 ${L.callback_idle_sec} 秒。`);
  out.push(`- llm 可用模型：${caps.llm.models.map((m) => `\`${m}\``).join('、')}（省略 model → \`${caps.llm.default_model}\`）；max_output_tokens 超過 ${caps.llm.max_output_tokens} 截到上限；input＋instructions 合計 ≤ ${caps.llm.max_input_chars} 字。`);
  out.push(`- ocr：最多 ${caps.ocr.max_images} 張、單張解碼後 ≤ ${size(caps.ocr.max_image_bytes)}、${caps.ocr.mimes.join('／')}；整批 ${caps.ocr.batch_timeout_sec} 秒。`, '');
  out.push('| 模型 | input／1M tok | cached／1M tok | output／1M tok |', '|---|---|---|---|');
  for (const [m, p] of Object.entries(caps.prices.llm)) {
    out.push(`| \`${m}\` | US$${p.input_per_mtok} | US$${p.cached_per_mtok} | US$${p.output_per_mtok} |`);
  }
  out.push('');
  return out.join('\n');
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const md = renderCapDocs(loadCapabilities());
  if (process.argv[2]) fs.writeFileSync(process.argv[2], md);
  else process.stdout.write(md);
}
