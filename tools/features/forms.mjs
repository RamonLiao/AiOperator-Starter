// 能力：Google 表單。在使用者的雲端硬碟建立一份表單、加入題目並發布。
export default {
  id: 'forms',
  tab: 'Google',
  tab_note: '在平台上，要先到「我的連線」連結你的 Google 帳號，這一頁的功能才用得了。本機預覽沒有「我的連線」這一頁，要在 aiop.local.json 填 Google access token（做法見 README〈Google 連線〉）。沒連結時表單照樣可以填，按下送出後由平台判斷並回說明。Google 權限是整包授權：同意後，這個平台能用到那一類權限涵蓋的所有資料，不只限於這個項目要處理的那一份（各功能的說明有寫細節）。',
  label: 'Google 表單',
  summary: '示範用使用者連結的 Google 帳號建立 Google 表單：1 到 10 題（簡答或單選），確認後建立並發布，回編輯網址與填答網址。',
  needs: ['google_api'],
  endpoints: [
    { method: 'POST', path: '/forms', kind: 'write', conn: 'gdrive' },
  ],
  google_scopes: ['forms.body'],
  network_allow: [],
  env: [],
  local: { kind: 'remote', preview: '本機在 `aiop.local.json` 填 Google access token 才會連到真的 Google；沒填只會看到「請先連結 Google」', test: '使用者在「我的連線」授權、權限範圍，須在測試機驗' },
  schema: {
    request: {
      $schema: 'https://json-schema.org/draft/2020-12/schema',
      title: 'POST /forms 請求',
      type: 'object',
      required: ['title', 'questions'],
      additionalProperties: false,
      properties: {
        title: { type: 'string', minLength: 1, maxLength: 200, description: '表單標題，不含換行與控制字元', examples: ['活動報名表'] },
        questions: {
          type: 'array',
          minItems: 1,
          maxItems: 10,
          description: '題目，最多 10 題；題型只有簡答（short）與單選（choice，2 到 10 個選項）',
          items: {
            type: 'object',
            required: ['title', 'type'],
            additionalProperties: false,
            properties: {
              title: { type: 'string', minLength: 1, maxLength: 200 },
              type: { enum: ['short', 'choice'] },
              options: { type: 'array', minItems: 2, maxItems: 10, items: { type: 'string', minLength: 1, maxLength: 100 }, description: '只有單選題要填，選項不可重複' },
            },
          },
          examples: [[{ title: '你的姓名', type: 'short' }, { title: '喜歡的顏色', type: 'choice', options: ['紅', '藍', '綠'] }]],
        },
      },
    },
    response: {
      $schema: 'https://json-schema.org/draft/2020-12/schema',
      title: 'POST /forms 回應',
      type: 'object',
      required: ['edit_url', 'responder_url', 'published'],
      additionalProperties: false,
      properties: {
        edit_url: { type: 'string', description: '編輯網址，以可選取的文字顯示，不做成連結', examples: ['https://docs.google.com/forms/d/abc/edit'] },
        responder_url: { type: 'string', description: '填答網址（給填表的人），以可選取的文字顯示', examples: ['https://docs.google.com/forms/d/e/abc/viewform'] },
        published: { type: 'boolean', description: '成功時一定是 true' },
      },
    },
  },
  skill: [
    '- `POST /forms`（`write`，`conn: gdrive`）：收 `{title, questions}`，在使用者的雲端硬碟建立表單並發布，回 `{edit_url, responder_url, published: true}`。標題 1 到 200 字；題目 1 到 10 題；題型只有 `short`（簡答）與 `choice`（單選，2 到 10 個選項、不可重複）。多出來的欄位（說明、必填、配分…）一律 400，不默默忽略。',
    '- 權限是 `forms.body`；表單建在使用者的雲端硬碟裡，所以端點的連線寫 `gdrive`（平台沒有表單專用的連線）。',
    '- 一次要打三次 Google（建立、加入題目、發布），每步只送一次、不自動重試；整個流程的總時限 45 秒，低於平台的 60 秒，後端才能先回帶說明的錯誤。API 建立的表單預設未發布，所以最後一步要發布。',
    '- 失敗時依走到哪一步回不同訊息：第一步失敗或結果不確定（逾時、5xx、斷線）→ 表單「沒建立」或「可能已建立」，請使用者先到雲端硬碟確認；第二、三步失敗 → 表單一定已存在，回 502 加物件 `detail`：`{message, reason: "partial", edit_url, stage, published: false}`，訊息說「已建立，但題目沒有加完」或「已建立，但尚未發布」並附編輯網址，叫使用者不要重按建立。這種回應一律用 502：前端共用層對 504 不讀內容，編輯網址會被丟掉。',
    '- 編輯網址是固定前綴加驗證過的表單 id 組成；Google 回的填答網址只在前綴是 `https://docs.google.com/forms/` 時才轉出，否則改用自己組的備援網址。網址一律以可選取的文字顯示，不做成連結：項目頁在沙箱裡，另開的分頁用不了 Google 服務。',
    '- 權杖在請求標頭 `X-Aip-Conn-google`，由 `backend/google_api.py` 的 `google_token`／`google_call` 處理：沒連結回 409（`detail` 是給使用者看的中文，前端直接顯示並補一句到「我的連線」連結，不要比對文字來分支）；Google 錯誤對應成固定中文，不轉出原文。表單標題、題目與選項不寫 log。',
    '- Google 權限是整包授權：`forms.body` 讓這個平台能建立與編輯使用者的表單。建立前前端先顯示完整標題與題目並確認。',
  ].join('\n'),
  guide: [
    '1. 先到平台的「我的連線」連結你的 Google 帳號。沒連結時畫面會直接顯示平台的說明，並提醒到哪裡連結。',
    '2. 填表單標題與題目（1 到 10 題，簡答或單選；單選的選項一行一個，2 到 10 個）。',
    '3. 按「建立並發布表單」，畫面會列出完整內容請你確認，確認後才會在你的雲端硬碟建立表單並發布。',
    '4. 成功後畫面顯示填答網址與編輯網址（文字，複製後貼到瀏覽器新分頁開啟）。建立後不能再按，要建下一份請按「重新開始」。',
    '5. 如果顯示「可能已建立」，請先到雲端硬碟確認，不要直接重按。如果顯示「已建立，但…」，請用畫面上的編輯網址到 Google 表單補完，不要重按建立。',
    '6. 建立處理中請不要重新整理或關閉頁面；切到別的分頁沒關係，畫面與結果都會留著。',
  ].join('\n'),
};
