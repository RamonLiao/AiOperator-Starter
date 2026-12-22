// 能力：Google 雲端硬碟。列出與建立「本項目標記過的」資料夾。
export default {
  id: 'drive',
  tab: 'Google',
  tab_note: '在平台上，要先到「我的連線」連結你的 Google 帳號，這一頁的功能才用得了。本機預覽沒有「我的連線」這一頁，要在 aiop.local.json 填 Google access token（做法見 README〈Google 連線〉）。沒連結時表單照樣可以填，按下送出後由平台判斷並回說明。Google 權限是整包授權：同意後，這個平台能用到那一類權限涵蓋的所有資料，不只限於這個項目要處理的那一份（各功能的說明有寫細節）。',
  label: 'Google 雲端硬碟',
  summary: '示範用使用者連結的 Google 帳號在雲端硬碟建立資料夾，並只列出本項目標記過的資料夾。',
  needs: ['google_api'],
  endpoints: [
    { method: 'GET', path: '/folders', kind: 'read', conn: 'gdrive' },
    { method: 'POST', path: '/folders', kind: 'write', conn: 'gdrive' },
  ],
  google_scopes: ['drive.file'],
  network_allow: [],
  env: [],
  local: { kind: 'remote', preview: '本機在 `aiop.local.json` 填 Google access token 才會連到真的 Google；沒填只會看到「請先連結 Google」', test: '使用者在「我的連線」授權、權限範圍，須在測試機驗' },
  schema: {
    request: {
      $schema: 'https://json-schema.org/draft/2020-12/schema',
      title: 'POST /folders 請求',
      type: 'object',
      required: ['name'],
      additionalProperties: false,
      properties: { name: { type: 'string', minLength: 1, maxLength: 100, description: '資料夾名稱，不含換行與控制字元', examples: ['2026 報表'] } },
    },
    response: {
      $schema: 'https://json-schema.org/draft/2020-12/schema',
      title: 'POST /folders 回應',
      type: 'object',
      required: ['name', 'url', 'created_at'],
      additionalProperties: false,
      properties: {
        name: { type: 'string', description: '資料夾名稱', examples: ['2026 報表'] },
        url: { type: 'string', description: '資料夾網址，以可選取的文字顯示，不做成連結', examples: ['https://drive.google.com/drive/folders/abc'] },
        created_at: { type: 'string', description: '建立時間（Google 回的 ISO 時間）', examples: ['2026-12-16T01:00:00.000Z'] },
      },
    },
  },
  skill: [
    '- `GET /folders`（`read`，`conn: gdrive`）：列出本項目標記過、未丟垃圾桶的資料夾（最新的 20 個），回 `{folders: [{name, url, created_at}]}`。查詢字串是常數，只認 `appProperties` 的 `aip_item=platform_demo` 標記，不拼任何使用者輸入。',
    '- `POST /folders`（`write`，`conn: gdrive`）：收 `{name}`（1 到 100 字、不含控制字元），在使用者的雲端硬碟建立資料夾並加上同一個標記，回 `{name, url, created_at}`。建立沒有去重：只送一次、不自動重試；逾時或 Google 5xx 時訊息說「可能已經建立」，請使用者先重新整理清單確認。',
    '- 權杖在請求標頭 `X-Aip-Conn-google`，由 `backend/google_api.py` 的 `google_token`／`google_call` 處理：沒連結回 409（`detail` 是給使用者看的中文，前端直接顯示並補一句到「我的連線」連結，不要比對文字來分支）；Google 錯誤對應成固定中文，不轉出原文，log 不含權杖。',
    '- Google 權限是整包授權；`drive.file` 以整個平台為單位：其他項目經平台建立的檔案、使用者選給平台的檔案，這個項目也碰得到。標記只用來過濾清單，不是安全隔離，不要拿它當權限邊界。',
    '- 資料夾網址以可選取的文字顯示，不做成連結：項目頁在沙箱裡，另開的分頁用不了 Google 服務。',
  ].join('\n'),
  guide: [
    '1. 先到平台的「我的連線」連結你的 Google 帳號。沒連結時畫面會直接顯示平台的說明，並提醒到哪裡連結。',
    '2. 畫面會列出本項目建立過的資料夾。輸入名稱按「建立資料夾」，確認內容後才會建立。',
    '3. 資料夾網址以文字顯示，複製後貼到瀏覽器新分頁開啟。',
    '4. 如果顯示「可能已經建立」，請先按「重新整理清單」確認，不要直接重按。',
    '5. 授權是整包的，而且以整個平台為單位：其他項目建立的檔案這裡也碰得到。清單只列有本項目標記的資料夾，標記只是過濾，不是隔離。',
    '6. 建立處理中請不要重新整理或關閉頁面；切到別的分頁沒關係，畫面與結果都會留著。',
  ].join('\n'),
};
