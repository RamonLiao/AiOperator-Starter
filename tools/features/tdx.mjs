// 能力：外部服務（交通部 TDX 高鐵車站清單）。示範伺服器共用金鑰（env.example → 環境變數）與對外連線（manifest.yaml 的 network.allow）。
export default {
  id: 'tdx',
  tab: '外部服務',
  label: '外部服務（TDX 高鐵車站）',
  summary: '示範伺服器共用金鑰怎麼放（env.example 列變數、程式讀環境變數），以及後端怎麼連自己宣告的外部網域（manifest.yaml 的 network.allow），例子是交通部 TDX 的高鐵車站清單。',
  needs: [],
  endpoints: [{ method: 'GET', path: '/stations', kind: 'read' }],
  google_scopes: [],
  network_allow: ['tdx.transportdata.tw'],
  env: [
    { name: 'TDX_CLIENT_ID', note: '選填。交通部 TDX 平台申請的 Client Id（伺服器共用）；不填時示範分頁只顯示設定方式。' },
    { name: 'TDX_CLIENT_SECRET', note: '選填。交通部 TDX 平台申請的 Client Secret（伺服器共用，不要寫進程式或 log）；不填時示範分頁只顯示設定方式。' },
  ],
  local: { kind: 'remote', preview: '本機在 `env.local` 填 TDX 金鑰才會連到 TDX；沒填只顯示設定方式', test: '平台上填環境變數與放行網域，須在測試機驗' },
  schema: {
    request: {
      $schema: 'https://json-schema.org/draft/2020-12/schema',
      title: 'GET /stations 請求（沒有參數）',
      type: 'object',
      additionalProperties: false,
      properties: {},
    },
    response: {
      $schema: 'https://json-schema.org/draft/2020-12/schema',
      title: 'GET /stations 回應',
      type: 'object',
      required: ['configured', 'stations'],
      additionalProperties: false,
      properties: {
        configured: { type: 'boolean', description: '兩個環境變數是否都已設定；false 時不會發出任何對外請求', examples: [true] },
        stations: {
          type: 'array',
          maxItems: 100,
          description: '高鐵車站；沒設定時是空陣列',
          items: {
            type: 'object',
            required: ['id', 'name', 'address'],
            additionalProperties: false,
            properties: {
              id: { type: 'string', maxLength: 32, description: '車站代號', examples: ['0990'] },
              name: { type: 'string', maxLength: 50, description: '中文站名，當純文字顯示', examples: ['南港'] },
              address: { type: 'string', maxLength: 200, description: '地址，可能是空字串，當純文字顯示', examples: ['台北市南港區忠孝東路七段 301 號'] },
            },
          },
        },
      },
    },
  },
  skill: [
    '- `GET /stations`（`read`）：回 `{configured, stations: [{id, name, address}]}`。`TDX_CLIENT_ID` 與 `TDX_CLIENT_SECRET` 兩個環境變數缺任一（或去頭尾空白後為空）時回 `{configured: false, stations: []}`，不發任何對外請求；都有時才連 TDX。',
    '- 金鑰怎麼放：`env.example` 只列變數名稱與說明（值留空，說明含「選填」才是選填）；本機把值填在項目資料夾的 `env.local`（不會被打包），上架後在平台填入。後端只用 `os.environ.get` 讀這兩個名稱，不讀整份環境變數；值不寫進程式、log 與回應。',
    '- 對外連線：容器只能連 `manifest.yaml` 的 `network.allow` 所列的網域。這個項目只列 `tdx.transportdata.tw`。`network.allow` 只能列完整主機名（不收萬用字元、IP、port），只能連 https；不能列資料存放服務（資料庫、物件儲存、把試算表當資料庫用的服務），長存的資料放平台的資料存放。後端用 httpx 的預設設定，平台靠 `HTTP_PROXY`／`HTTPS_PROXY` 放行，不要關掉；不跟隨轉址，總時限低於 60 秒。',
    '- token：用 `client_credentials` 向 TDX 的 token 端點換 access token，只留在行程記憶體，到期前 60 秒內不再使用；同時多個請求只換一次，換失敗不快取。資料端點回 401 時清掉重換一次，再被拒回 502。`expires_in` 缺少、不是數字或太短時不快取，也不報錯。',
    '- 金鑰不正確（token 端點回 400 `invalid_client` 或 401）回 409，訊息請管理員檢查兩個變數，不說成服務故障；不回 401（平台約定 `/v1/*` 的 401 是登入過期）。429 回「暫時限制呼叫次數」、逾時回 504、壞 JSON 或形狀不對回 502；上游錯誤原文不轉出。',
    '- 車站清單：這是公開資料，後端在行程記憶體快取 5 分鐘，所有人共用同一份；「重新整理」在 5 分鐘內不會再打 TDX，同時多個請求只打一次，讀取失敗不快取，換了金鑰就不沿用。只有與使用者無關的公開資料才能這樣快取，個人資料與公司資料不行。',
    '- 回應大小：TDX 的回應邊讀邊計數，超過 2 MB 就中止並回 502「內容太大」。',
    '- 回應逐筆驗證：不是陣列回 502；單筆缺 `StationID` 或 `StationName.Zh_tw` 的略過；文字去掉控制字元並限制長度，最多 100 筆；前端一律當純文字顯示。',
    '- 改用別的外部服務時要改三處：`env.example` 的環境變數、`manifest.yaml` 的 `network.allow` 網域、`backend/f_tdx.py`（後端程式）的網址與解析。三處要一起改，少一處不是連不出去就是讀不到金鑰。',
  ].join('\n'),
  guide: [
    '1. 沒設定金鑰時，畫面會說明要設定 `TDX_CLIENT_ID` 與 `TDX_CLIENT_SECRET` 兩個環境變數：本機放在項目資料夾的 `env.local`，上架後在平台填入。畫面不會顯示任何值。',
    '2. 設定後打開這個分頁，會列出高鐵車站的名稱與地址；按「重新整理」重新讀取；車站清單是公開資料，後端快取 5 分鐘，這段時間內重新整理看到的是同一份。',
    '3. 顯示「金鑰不正確」是 TDX 拒絕了目前的金鑰，請管理員檢查兩個變數；顯示「暫時限制呼叫次數」或「逾時」請稍後再試。',
    '4. `manifest.yaml` 的 `network.allow` 決定後端能連哪些網域：只能列完整主機名、只能連 https，不能列資料庫、物件儲存這類資料存放服務。',
    '5. 想改接別的外部服務，要改三處：環境變數（`env.example`）、網域（`manifest.yaml` 的 `network.allow`）、後端程式（`backend/f_tdx.py`）。',
  ].join('\n'),
};
