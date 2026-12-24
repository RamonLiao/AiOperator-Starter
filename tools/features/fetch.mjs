// 能力：網頁抓取（平台能力 fetch）。這個能力本身不收費，ops.yaml 不填 cap_est_usd。
export default {
  id: 'fetch',
  tab: '平台能力',
  label: '網頁抓取',
  summary: '示範呼叫平台的網頁抓取能力：由平台連到你給的公開網址，回傳純文字。這個能力本身不收費，只收項目費。',
  needs: ['cap'],
  endpoints: [{ method: 'POST', path: '/fetch', kind: 'paid', points: 1 }],
  google_scopes: [],
  network_allow: [],
  env: [],
  local: { kind: 'full', preview: '本機真的去抓網頁，限制與平台相同', test: '平台端的對外連線與扣點，須在測試機驗' },
  schema: {
    request: {
      $schema: 'https://json-schema.org/draft/2020-12/schema',
      title: 'POST /fetch 請求',
      type: 'object',
      required: ['url'],
      additionalProperties: false,
      properties: { url: { type: 'string', minLength: 1, maxLength: 2048, pattern: '^https?://', description: '要抓取的公開網址，以 http:// 或 https:// 開頭', examples: ['https://example.com'] } },
    },
    response: {
      $schema: 'https://json-schema.org/draft/2020-12/schema',
      title: 'POST /fetch 回應',
      type: 'object',
      required: ['final_url', 'status', 'content_type', 'text'],
      additionalProperties: false,
      properties: {
        final_url: { type: 'string', description: '轉址後的最終網址', examples: ['https://example.com/'] },
        status: { type: 'integer', description: '對方網站回的狀態碼', examples: [200] },
        content_type: { type: 'string', examples: ['text/html'] },
        text: { type: 'string', description: '網頁文字（最多 20000 字），可能含 HTML，一律當純文字顯示', examples: ['Example Domain'] },
      },
    },
  },
  skill: [
    '- `POST /fetch`（`paid`，固定點數 `points` 1，不填 `cap_est_usd`）：收 `{url}`（1 到 2048 字、以 `http://` 或 `https://` 開頭），後端呼叫平台 `/cap/fetch`，回 `{final_url, status, content_type, text}`。',
    '- `fetch` 能力本身不收費，只收項目費；因為沒填 `cap_est_usd`，平台只等 60 秒，後端呼叫逾時設 50 秒。',
    '- 這支示範「固定點數」：沒用到收費能力，直接寫 `points`；用到收費能力的端點改寫 `est_usd` 加 `cap_est_usd`。',
    '- 平台擋下內網位址、非 80／443 埠或轉到這些位址的網址（`blocked_target`），畫面顯示中文說明。',
    '- 錯誤說明：fetch 能力費為 0、項目費只在後端回 2xx 時收，所以後端回任何錯誤都說「這次不會扣點」；只有前端沒收到回應（斷線）時，說「可能已收項目費，請先確認餘額」。',
    '- 抓回的文字可能含 HTML 或惡意內容：前端一律當純文字顯示，不用 `dangerouslySetInnerHTML`。',
  ].join('\n'),
  guide: [
    '1. 輸入完整網址（以 http:// 或 https:// 開頭），按「抓取網頁（會收項目費）」。',
    '2. 平台會跳出確認框顯示這次的點數（網頁抓取是固定點數），按「確認扣點」才抓取；按「取消」不會扣點。',
    '3. 畫面顯示最終網址、狀態碼與抓回的文字（純文字，不會執行網頁內容）。',
  ].join('\n'),
};
