// 能力：CSV 下載與「載入、空、錯誤」三種畫面。只有讀取，不用平台儲存、平台能力或外部連線。
export default {
  id: 'states',
  tab: '下載與狀態',
  label: 'CSV 下載與三種畫面',
  summary: '示範「有資料、沒資料、讀取失敗」三種畫面，以及把資料下載成 CSV（Excel 直接開得起來）。',
  needs: [],
  endpoints: [
    { method: 'GET', path: '/samples', kind: 'read' },
    { method: 'GET', path: '/samples/export', kind: 'read' },
  ],
  google_scopes: [],
  network_allow: [],
  env: [],
  local: { kind: 'full', preview: '本機完整可試，不需要外部服務', test: '不需要另外驗' },
  schema: {
    request: {
      $schema: 'https://json-schema.org/draft/2020-12/schema',
      title: 'GET /samples 請求（查詢參數）',
      type: 'object',
      required: ['case'],
      additionalProperties: false,
      properties: {
        case: {
          type: 'string',
          enum: ['ok', 'empty', 'error'],
          description: '要示範的情境：ok 回 3 列、empty 回空清單、error 回 503',
          examples: ['ok'],
        },
      },
    },
    response: {
      $schema: 'https://json-schema.org/draft/2020-12/schema',
      title: 'GET /samples 回應',
      type: 'object',
      required: ['rows'],
      additionalProperties: false,
      properties: {
        rows: {
          type: 'array',
          description: '範例資料列；empty 情境為空陣列',
          items: {
            type: 'object',
            required: ['sku', 'name', 'qty', 'note'],
            properties: {
              sku: { type: 'string', examples: ['A-001'] },
              name: { type: 'string', examples: ['資料夾'] },
              qty: { type: 'integer', examples: [12] },
              note: { type: 'string', examples: [''] },
            },
          },
        },
      },
    },
  },
  skill: [
    '- `GET /samples?case=ok|empty|error`（`read`）：`ok` 回 3 列範例資料、`empty` 回空清單、`error` 回 503 與中文說明，其他值回 400。畫面用它示範三種狀態。',
    '- `GET /samples/export`（`read`）：回 CSV 檔，`Content-Type: text/csv; charset=utf-8`、帶 `Content-Disposition`，開頭有 UTF-8 BOM 讓 Excel 正確顯示中文。第一列表頭是中文「編號、品名、數量、備註」，與畫面表格一致；內容固定是 3 列範例，與畫面上選的情境無關。',
    '- CSV 注入防護：儲存格以 `=`、`+`、`-`、`@`、Tab、CR 開頭時，前面補一個單引號，避免被 Excel 當成公式執行。',
    '- 前端用 `fetch` 取回後 `blob()`，再用 `URL.createObjectURL` 與 `<a download>` 觸發下載；不開新分頁。',
  ].join('\n'),
  guide: [
    '1. 選一種情境：「有資料」「沒有資料」或「讀取失敗」，按「載入範例資料」。',
    '2. 「有資料」會列出 3 列範例；「沒有資料」顯示「目前沒有資料」；「讀取失敗」顯示原因與下一步，可以直接再試一次。',
    '3. 按「下載 CSV」取得檔案（內容固定是 3 列範例，與上方選的情境無關；表頭和畫面一樣是「編號、品名、數量、備註」），用 Excel 開啟即可。範例中的「=1+1」匯出後會變成文字，不會被當成公式。',
  ].join('\n'),
};
