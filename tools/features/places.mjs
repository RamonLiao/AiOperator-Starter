// 能力：地點搜尋（平台能力 places）。paid 端點。
export default {
  id: 'places',
  tab: '平台能力',
  label: '地點搜尋',
  summary: '示範呼叫平台的地點搜尋能力（資料送 Google），依關鍵字與地區找店家；會扣點，扣點確認與點數由平台顯示。',
  needs: ['cap'],
  endpoints: [{ method: 'POST', path: '/places', kind: 'paid', est_usd: 0.01, cap_est_usd: 0.032 }],
  google_scopes: [],
  network_allow: [],
  env: [],
  local: { kind: 'fake', preview: '本機沒在項目資料夾的 `cap.local.env` 填 `GOOGLE_PLACES_API_KEY` 時回固定的假結果', test: '真實地點資料與扣點，須在測試機驗' },
  schema: {
    request: {
      $schema: 'https://json-schema.org/draft/2020-12/schema',
      title: 'POST /places 請求',
      type: 'object',
      required: ['keyword', 'location'],
      additionalProperties: false,
      properties: {
        keyword: { type: 'string', minLength: 1, maxLength: 100, description: '要找的地點，1 到 100 字', examples: ['咖啡店'] },
        location: { type: 'string', minLength: 2, maxLength: 200, description: '地區，2 到 200 字', examples: ['台北市大安區'] },
      },
    },
    response: {
      $schema: 'https://json-schema.org/draft/2020-12/schema',
      title: 'POST /places 回應',
      type: 'object',
      required: ['places'],
      additionalProperties: false,
      properties: {
        places: {
          type: 'array',
          description: '地點（最多 5 筆）',
          items: {
            type: 'object',
            required: ['name', 'address', 'rating', 'review_count', 'google_maps_url'],
            properties: {
              name: { type: 'string', examples: ['A 咖啡'] },
              address: { type: 'string', examples: ['台北市大安區'] },
              rating: { type: ['number', 'null'], examples: [4.5] },
              review_count: { type: ['number', 'null'], examples: [120] },
              google_maps_url: { type: 'string', examples: ['https://maps.google.com/?cid=1'] },
            },
          },
        },
      },
    },
  },
  skill: [
    '- `POST /places`（`paid`，`est_usd` 0.01、`cap_est_usd` 0.032）：收 `{keyword, location}`（`keyword` 1 到 100 字、`location` 2 到 200 字），後端呼叫平台 `/cap/places`（`count` 固定 5），回 `{places: [{name, address, rating, review_count, google_maps_url}]}`；座標與 place_id 不回前端。',
    '- 前端按一下就送出，扣點確認與點數由平台負責；結果當純文字顯示，網址只有 `http`／`https` 才做成連結（`rel="noreferrer"`）。',
    '- 錯誤說明規則同網頁搜尋：只有確定沒呼叫上游才說「不會扣點」，逾時與讀取中斷說「可能已扣少量點數」。',
  ].join('\n'),
  guide: [
    '1. 輸入要找的地點（例如「咖啡店」）與地區（例如「台北市大安區」），按「搜尋地點（會扣點）」。',
    '2. 平台會跳出確認框顯示這次的點數，按「確認扣點」才搜尋；按「取消」不會扣點。地點與地區會送到 Google 地圖。',
    '3. 結果會列出名稱、地址與評分；「在地圖開啟」會開新分頁。',
  ].join('\n'),
};
