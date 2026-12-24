// 能力：網頁搜尋（平台能力 search）。paid 端點：扣點確認由平台負責，按一下就送出、送出中不重複送。
export default {
  id: 'search',
  tab: '平台能力',
  label: '網頁搜尋',
  summary: '示範呼叫平台的網頁搜尋能力（資料送 Brave），不自帶金鑰；搜尋會扣點，扣點確認與點數由平台顯示。',
  needs: ['cap'],
  endpoints: [{ method: 'POST', path: '/search', kind: 'paid', est_usd: 0.01, cap_est_usd: 0.005 }],
  google_scopes: [],
  network_allow: [],
  env: [],
  local: { kind: 'fake', preview: '本機沒在項目資料夾的 `cap.local.env` 填 `BRAVE_API_KEY` 時回固定的假結果', test: '真實搜尋結果與扣點，須在測試機驗' },
  schema: {
    request: {
      $schema: 'https://json-schema.org/draft/2020-12/schema',
      title: 'POST /search 請求',
      type: 'object',
      required: ['q'],
      additionalProperties: false,
      properties: { q: { type: 'string', minLength: 1, maxLength: 200, description: '搜尋關鍵字，1 到 200 字', examples: ['台北 咖啡 推薦'] } },
    },
    response: {
      $schema: 'https://json-schema.org/draft/2020-12/schema',
      title: 'POST /search 回應',
      type: 'object',
      required: ['hits'],
      additionalProperties: false,
      properties: {
        hits: {
          type: 'array',
          description: '搜尋結果（最多 5 筆）',
          items: {
            type: 'object',
            required: ['title', 'url', 'snippet'],
            properties: {
              title: { type: 'string', examples: ['台北咖啡店推薦'] },
              url: { type: 'string', examples: ['https://example.com/cafe'] },
              snippet: { type: 'string', examples: ['精選十間咖啡店'] },
            },
          },
        },
      },
    },
  },
  skill: [
    '- `POST /search`（`paid`，`est_usd` 0.01、`cap_est_usd` 0.005）：收 `{q}`（1 到 200 字），後端呼叫平台 `/cap/search`（`count` 固定 5），回 `{hits: [{title, url, snippet}]}`。',
    '- 呼叫平台能力的逾時設 140 秒，比平台代理的 150 秒短，後端才能先回說明。',
    '- 前端按一下就送出，不顯示點數或金額、不自己做扣點確認（平台的確認框負責）；收到 `charge_declined` 安靜回到原畫面；送出中按鈕停用，不重複送出。結果一律當純文字顯示，網址只有 `http`／`https` 才做成連結，並帶 `rel="noreferrer"`。',
    '- 錯誤都是中文說明：確定沒呼叫上游的（點數不足、用量上限、次數用完、服務暫時無法使用）說「不會扣點」；逾時與讀取中斷只說「可能已扣少量點數」。',
  ].join('\n'),
  guide: [
    '1. 輸入關鍵字，按「搜尋（會扣點）」。',
    '2. 平台會跳出確認框顯示這次的點數，按「確認扣點」才搜尋；按「取消」不會扣點。關鍵字會送到 Brave。',
    '3. 結果出現後可點連結前往網頁（會開新分頁）。點數不足或超過用量時，畫面會說明原因與下一步。',
  ].join('\n'),
};
