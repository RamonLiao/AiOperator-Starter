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
  const path = caps.callback.capabilities_path;
  out.push('廠商以 `${AIP_CALLBACK_URL}' + path + '` 呼叫（POST、JSON），帶標頭 `' + caps.callback.token_header + '`；只能在 paid 端點（免費端點除外），或宣告了 `capabilities: [' + caps.manifest.write_capabilities.join(', ') + ']` 的 write 端點（只能用清單內的能力）處理請求期間使用。舊路徑 `${AIP_CALLBACK_URL}' + caps.callback.cap_path + '` 照常可用。', '');
  out.push('| 能力 | 端點 | body 上限 | 每次請求次數 (call_limit) | 計費 |', '|---|---|---|---|---|');
  for (const k of kinds) {
    const s = caps.kinds[k];
    out.push(`| \`${k}\` | \`${path.replace('{kind}', k)}\` | ${size(s.max_body)} | ${s.call_limit} | ${price(caps, k)} |`);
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
        // 清單的長度是項數；同時收文字的（input）也只有清單套用
        const [len, unit] = f.type === 'array' ? ['', ' 項'] : f.type.includes('array') ? ['清單 ', ' 項'] : ['長度', ''];
        if (f.min_length !== undefined) lim.push(`${len}≥${f.min_length}${unit}`);
        if (f.max_length !== undefined) lim.push(`${len}≤${f.max_length}${unit}`);
        if (f.enum) lim.push(f.enum.join('｜'));
        if (f.default !== undefined) lim.push(`預設 ${JSON.stringify(f.default)}`);
        out.push(`| \`${prefix}${name}\` | ${f.type.replaceAll('|', '｜')} | ${f.required ? '是' : '否'} | ${lim.join('，') || '—'} |`);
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
  out.push(`- 一般請求總時限 ${L.timeout_sec} 秒；宣告 \`cap_est_usd\` 或 \`capabilities\` 的端點放寬為 ${L.timeout_sec_with_cap_est} 秒；請求結束後最多等 ${L.drain_sec} 秒讓進行中的呼叫收尾；回呼連線靜默上限 ${L.callback_idle_sec} 秒。`);
  out.push(`- llm 可用模型：${caps.llm.models.map((m) => `\`${m}\``).join('、')}（省略 model → \`${caps.llm.default_model}\`）；max_output_tokens 省略為 ${caps.llm.default_output_tokens}，超過 ${caps.llm.max_output_tokens} 截到上限（上限 ${caps.llm.max_output_tokens} 只適用新上架的版本，舊版本仍是 ${caps.llm.default_output_tokens}）；effort 可填 ${caps.kinds.llm.fields.effort.enum.join('｜')}（依模型），模型沒有的能力或強度回 400 \`model_unsupported\`；input 是字串且沒帶 tools 時，input＋instructions 合計 ≤ ${caps.llm.max_input_chars} 字；任何請求含 json_schema 的總字數 ≤ ${caps.llm.max_total_chars} 字（超過回 400 \`input_too_long\`）。`);
  out.push(`- llm 工具呼叫：\`input\` 可以是項目清單（1 到 ${caps.llm.max_items} 項：user／assistant 訊息、function_call、function_call_output、reasoning）；\`tools\` 最多 ${caps.llm.max_tools} 個，只收 \`function\` 型別；清單或帶 tools 時，input＋instructions＋tools＋json_schema 合計 ≤ ${caps.llm.tools_max_input_chars} 字。`);
  out.push('- 用了 tools 或項目清單時，回應多 `output`、`status`、`incomplete_reason`。平台不保存對話、也不代為執行工具：下一輪把 `output` 原樣放回 `input`（含 reasoning），再接上 `function_call_output`。');
  out.push(`- 宣告 \`capabilities\` 的 write 端點：每次呼叫前檢查餘額（\`fetch\` 不收費、不檢查），請求結束依實際用量扣一次；單次請求花費上限 US$${L.hard_usd_per_write_request}；同一使用者同時最多 ${L.write_max_per_user} 個請求（超過回 429）。宣告 \`platform_tools\` 的項目，\`kind: write\` 的端點不論有沒有宣告 \`capabilities\` 都適用這個名額，合計計算。`);
  out.push(`- llm 看圖：使用者訊息的 content 可放 \`{"type":"input_image","mime","b64"}\`，只收 ${caps.llm.image_mimes.join('／')}；整個請求（含對話歷史）最多 ${caps.llm.max_images} 張、單張解碼後 ≤ ${size(caps.llm.max_image_bytes)}，帶圖的請求 body 上限 ${size(caps.llm.image_max_body)}（扣掉圖片後仍受上表上限）。歷史裡的圖每輪都算張數與費用，只留最近的。估價以每張 ${caps.prices.llm[caps.llm.default_model].image_tokens_max} token 計。`);
  out.push(`- 可用模型清單：\`GET ${path.replace('{kind}', 'llm')}/models\`（只有這個路徑）。不扣點、不檢查餘額，每次請求 ${caps.llm.list_call_limit} 次；paid 端點或宣告 \`llm\` 的 write 端點可用。`);
  out.push('- write 端點抓網頁只能抓兩種網址，其他回 403 `url_not_allowed`：(1) 平台給過的：搜尋結果的 `url`＋`ref`、地點結果的 `website`＋`website_ref`，抓時帶 `url`＋`ref`（效期 24 小時）；(2) 使用者這次打的：工具頁送出請求時把使用者打的字放在 JSON 最上層的 `user_message`，抓取成功會回 `ref`。`user_message` 只能放使用者自己輸入的文字。'
    + `憑 \`ref\` 抓取時，同一網站每次請求最多 ${L.fetch_max_per_site} 次，超過回 429 \`call_limit\`，回應多帶 \`"scope": "site"\`。`);
  out.push('- write 端點的搜尋與地點文字含 Email、台灣手機或身分證字號 → 400 `personal_data_in_query`。paid 端點不套用這兩項限制。');
  out.push(`- write 端點每次呼叫前保留：搜尋 US$${caps.prices.search_per_call}、地點 US$${caps.prices.places_per_call}、OCR 每張 US$${caps.ocr.page_cap_usd}；抓網頁不保留、餘額用完仍可抓。`);
  out.push(`- ocr：最多 ${caps.ocr.max_images} 張、單張解碼後 ≤ ${size(caps.ocr.max_image_bytes)}、${caps.ocr.mimes.join('／')}；整批 ${caps.ocr.batch_timeout_sec} 秒。`, '');
  out.push('| 模型 | input／1M tok | cached／1M tok | 快取寫入／1M tok | output／1M tok |', '|---|---|---|---|---|');
  for (const [m, p] of Object.entries(caps.prices.llm)) {
    const write = p.cache_write_per_mtok === undefined ? '—' : `US$${p.cache_write_per_mtok}`; // — ＝不另收
    out.push(`| \`${m}\` | US$${p.input_per_mtok} | US$${p.cached_per_mtok} | ${write} | US$${p.output_per_mtok} |`);
  }
  out.push('');
  const long = Object.entries(caps.prices.llm).filter(([, p]) => p.long_over !== undefined)
    .map(([m, p]) => `\`${m}\` 超過 ${p.long_over} token 時輸入與快取 ${p.long_in_mult} 倍、輸出 ${p.long_out_mult} 倍`);
  if (long.length) out.push('長輸入整個請求加價：' + long.join('；') + '。', '');
  return out.join('\n');
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const md = renderCapDocs(loadCapabilities());
  if (process.argv[2]) fs.writeFileSync(process.argv[2], md);
  else process.stdout.write(md);
}
